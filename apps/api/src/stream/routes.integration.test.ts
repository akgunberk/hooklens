import { sourcesTable, usersTable } from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import { encryptSecret, type RealtimeMessage } from '@hooklens/shared';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { SESSION_COOKIE_NAME } from '../auth/cookies.js';
import { UNAUTHENTICATED_BODY } from '../auth/middleware.js';
import { createSession, revokeSession } from '../auth/service.js';
import { parseEnv } from '../env.js';
import { closeTestRedis, createTestRedis, getTestRedisUrl } from '../testing/redis.js';
import { createRealTimeHub, type RealtimeHub } from './service.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const READ_TIMEOUT_MS = 3000;

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
});

/** A real hub that also counts live subscriptions, so tests can see leaks. */
function createCountingHub() {
  const inner = createRealTimeHub();
  const active = new Set<symbol>();

  const hub: RealtimeHub = {
    subscribe(sourceIds, listener) {
      const id = Symbol('subscription');
      const unsubscribe = inner.subscribe(sourceIds, listener);
      active.add(id);
      return () => {
        active.delete(id);
        unsubscribe();
      };
    },
    publish(message) {
      inner.publish(message);
    },
  };

  return { hub, activeCount: () => active.size };
}

function setup(envOverrides: Partial<typeof env> = {}) {
  const { hub, activeCount } = createCountingHub();
  const deliveryQueue = { add: () => Promise.resolve(undefined) };
  const app = createApp({
    db,
    redis,
    realtimeHub: hub,
    deliveryQueue,
    env: { ...env, ...envOverrides },
  });
  return { app, hub, activeCount };
}

async function createUserWithSource(email: string) {
  const [user] = await db
    .insert(usersTable)
    .values({ email, name: 'User', passwordHash: 'not-a-real-password-hash' })
    .returning({ id: usersTable.id });
  if (user === undefined) throw new Error('expected user insert to return a row');

  const [source] = await db
    .insert(sourcesTable)
    .values({
      userId: user.id,
      name: 'Payments',
      destinationUrl: 'http://localhost:4000/mock/destination',
      ingestToken: randomBytes(24).toString('base64url'),
      signingSecretCiphertext: encryptSecret('S'.repeat(43), ENCRYPTION_KEY),
    })
    .returning({ id: sourcesTable.id });
  if (source === undefined) throw new Error('expected source insert to return a row');

  const { token } = await createSession(db, user.id);
  return { sourceId: source.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

function eventCreated(sourceId: string): RealtimeMessage {
  return {
    type: 'event.created',
    sourceId,
    eventId: randomUUID(),
    deliveryId: randomUUID(),
    eventType: 'invoice.paid',
    status: 'pending',
    receivedAt: '2026-12-17T10:00:00.000Z',
    sizeBytes: 28,
  };
}

function responseBody(response: Response): ReadableStream<Uint8Array> {
  if (response.body === null) throw new Error('expected a streaming body');
  return response.body;
}

/** Reads the stream until `needle` appears, then disconnects. Returns all text read. */
async function readUntil(response: Response, needle: string | RegExp): Promise<string> {
  const reader = responseBody(response).getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + READ_TIMEOUT_MS;
  let text = '';

  try {
    while (text.search(needle) === -1) {
      const remaining = deadline - Date.now();
      const chunk = await Promise.race([
        reader.read(),
        delay(Math.max(remaining, 0)).then(() => null),
      ]);
      if (chunk === null)
        throw new Error(`timed out waiting for "${String(needle)}", got:\n${text}`);
      if (chunk.done) throw new Error(`stream ended before "${String(needle)}", got:\n${text}`);
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text;
  } finally {
    await reader.cancel();
  }
}

beforeEach(async () => {
  await truncateAllTables(db);
});

afterAll(async () => {
  await closeTestRedis(redis);
  await client.end();
});

describe('GET /api/v1/stream', () => {
  it('rejects a request without a session', async () => {
    const { app, activeCount } = setup();

    const response = await app.request('/api/v1/stream');

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
    expect(activeCount()).toBe(0);
  });

  it("sends the user's own events and never another user's", async () => {
    const { app, hub, activeCount } = setup();
    const owner = await createUserWithSource('owner@example.test');
    const other = await createUserWithSource('other@example.test');
    const foreignMessage = eventCreated(other.sourceId);
    const ownMessage = eventCreated(owner.sourceId);

    const response = await app.request('/api/v1/stream', { headers: { cookie: owner.cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    await vi.waitFor(() => {
      expect(activeCount()).toBe(1);
    });

    // Foreign first: once our own message arrives, a leaked one would already be there.
    hub.publish(foreignMessage);
    hub.publish(ownMessage);
    const text = await readUntil(response, `data: ${JSON.stringify(ownMessage)}\n`);

    expect(text).toContain('event: event.created\n');
    expect(text).not.toContain(foreignMessage.eventId);
  });

  it('still delivers events after the connection has been open for a while', async () => {
    const { app, hub, activeCount } = setup();
    const owner = await createUserWithSource('owner@example.test');
    const message = eventCreated(owner.sourceId);

    const response = await app.request('/api/v1/stream', { headers: { cookie: owner.cookie } });
    await vi.waitFor(() => {
      expect(activeCount()).toBe(1);
    });
    await delay(1500);

    hub.publish(message);
    const text = await readUntil(response, `data: ${JSON.stringify(message)}\n`);

    expect(text).toContain('event: event.created\n');
  });

  it('leaves no subscription behind when the client disconnects right after connecting', async () => {
    const { app, activeCount } = setup();
    const owner = await createUserWithSource('owner@example.test');

    const response = await app.request('/api/v1/stream', { headers: { cookie: owner.cookie } });
    await responseBody(response).cancel();
    await delay(200);

    expect(activeCount()).toBe(0);
  });

  it('keeps a quiet stream alive with repeated comment lines', async () => {
    const heartbeat = parseEnv({
      DATABASE_URL: getTestDatabaseUrl(),
      REDIS_URL: getTestRedisUrl(),
      SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
      SSE_HEARTBEAT_MS: '50',
    });
    const { app } = setup(heartbeat);
    const owner = await createUserWithSource('owner@example.test');

    const response = await app.request('/api/v1/stream', { headers: { cookie: owner.cookie } });
    // Two comment blocks: one heartbeat is not enough, it has to repeat.
    const text = await readUntil(response, /^(:[^\n]*\n\n){2}/);

    expect(text).not.toContain('data:');
    expect(text).not.toContain('event:');
  });

  it('does not send another heartbeat before the interval has passed', async () => {
    const { app } = setup(); // default interval: 30s
    const owner = await createUserWithSource('owner@example.test');

    const response = await app.request('/api/v1/stream', { headers: { cookie: owner.cookie } });
    const reader = responseBody(response).getReader();
    // One comment right on connect is fine; a second one within 2.5s is not.
    void reader.read();
    const second = await Promise.race([reader.read(), delay(2500).then(() => 'silent')]);
    await reader.cancel();

    expect(second).toBe('silent');
  });

  it('honours an interval shorter than a second', async () => {
    const { app } = setup({ SSE_HEARTBEAT_MS: 50 });
    const owner = await createUserWithSource('owner@example.test');

    const response = await app.request('/api/v1/stream', { headers: { cookie: owner.cookie } });
    const startedAt = Date.now();
    await readUntil(response, /^(:[^\n]*\n\n){4}/);

    expect(Date.now() - startedAt).toBeLessThan(800);
  });

  it('ends the stream once the session is revoked', async () => {
    const { app, activeCount } = setup({ SSE_HEARTBEAT_MS: 50 });
    const owner = await createUserWithSource('owner@example.test');

    const response = await app.request('/api/v1/stream', { headers: { cookie: owner.cookie } });
    await vi.waitFor(() => {
      expect(activeCount()).toBe(1);
    });
    // Nobody reads the response: a stalled client must not postpone the session check.
    await delay(300);
    await revokeSession(db, owner.cookie.slice(`${SESSION_COOKIE_NAME}=`.length));

    await vi.waitFor(() => {
      expect(activeCount()).toBe(0);
    });
    await responseBody(response).cancel();
  });
});
