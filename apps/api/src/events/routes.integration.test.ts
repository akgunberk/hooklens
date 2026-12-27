import {
  deliveriesTable,
  deliveryAttemptsTable,
  eventsTable,
  sourcesTable,
  usersTable,
} from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import {
  DELIVERY_JOB_NAME,
  encryptSecret,
  eventDetailResponseSchema,
  eventListResponseSchema,
  overviewSchema,
  replayResponseSchema,
  type DeliveryStatus,
} from '@hooklens/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createRealTimeHub } from '../stream/service.js';
import { SESSION_COOKIE_NAME } from '../auth/cookies.js';
import { createSession } from '../auth/service.js';
import { UNAUTHENTICATED_BODY } from '../auth/middleware.js';
import { parseEnv } from '../env.js';
import { createDeliveryQueue, type DeliveryQueue } from '../queue.js';
import { FORBIDDEN_ORIGIN_BODY, INTERNAL_ERROR_BODY } from '../security.js';
import {
  closeTestRedis,
  createTestRedis,
  flushTestRedis,
  getTestRedisUrl,
} from '../testing/redis.js';
import { EVENT_NOT_FOUND_BODY, INVALID_EVENT_ID_BODY, INVALID_QUERY_BODY } from './routes.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const WEB_ORIGIN = 'http://localhost:3000';
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const SIGNING_SECRET = 'S'.repeat(43);
const DESTINATION_URL = 'http://localhost:4000/mock/destination?fail=2';
const NEW_DESTINATION_URL = 'http://localhost:4000/mock/destination?fail=0';
const UNKNOWN_EVENT_ID = '00000000-0000-4000-8000-000000000000';
const MAX_ATTEMPTS = 3;

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  WEB_ORIGIN,
  SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
  DELIVERY_MAX_ATTEMPTS: String(MAX_ATTEMPTS),
});
const deliveryQueue = createDeliveryQueue(getTestRedisUrl(), {
  maxAttempts: MAX_ATTEMPTS,
  backoffMs: env.DELIVERY_BACKOFF_MS,
});
const app = createApp({ realtimeHub: createRealTimeHub(), db, redis, deliveryQueue, env });

function at(minute: number, second = 0): Date {
  return new Date(Date.UTC(2026, 11, 17, 10, minute, second));
}

async function createUserWithCookie(
  email: string,
  name = 'User',
): Promise<{ userId: string; cookie: string }> {
  const [user] = await db
    .insert(usersTable)
    .values({ email, name, passwordHash: 'not-a-real-password-hash' })
    .returning({ id: usersTable.id });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }

  const { token } = await createSession(db, user.id);
  return { userId: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

interface SourceOverrides {
  name?: string;
  destinationUrl?: string;
}

async function insertSource(userId: string, overrides: SourceOverrides = {}) {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      userId,
      name: overrides.name ?? 'Payments',
      destinationUrl: overrides.destinationUrl ?? DESTINATION_URL,
      ingestToken: randomBytes(24).toString('base64url'),
      signingSecretCiphertext: encryptSecret(SIGNING_SECRET, ENCRYPTION_KEY),
    })
    .returning();

  if (source === undefined) {
    throw new Error('expected source insert to return a row');
  }
  return source;
}

interface DeliverySeed {
  status?: DeliveryStatus;
  attemptCount?: number;
  maxAttempts?: number;
  destinationUrl?: string;
  lastError?: string | null;
  nextAttemptAt?: Date | null;
  replayOfDeliveryId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

interface EventSeed {
  eventType?: string;
  idempotencyKey?: string | null;
  headers?: Record<string, string>;
  payload?: unknown;
  rawBody?: string;
  sizeBytes?: number;
  receivedAt?: Date;
  deliveries?: DeliverySeed[];
}

async function insertEvent(sourceId: string, seed: EventSeed = {}) {
  const receivedAt = seed.receivedAt ?? at(0);
  const rawBody = seed.rawBody ?? '{"id":"evt_1","type":"invoice.paid"}';
  const [event] = await db
    .insert(eventsTable)
    .values({
      sourceId,
      eventType: seed.eventType ?? 'invoice.paid',
      idempotencyKey: seed.idempotencyKey ?? null,
      headers: seed.headers ?? { 'content-type': 'application/json' },
      payload: seed.payload === undefined ? { id: 'evt_1', type: 'invoice.paid' } : seed.payload,
      rawBody,
      sizeBytes: seed.sizeBytes ?? Buffer.byteLength(rawBody, 'utf8'),
      receivedAt,
    })
    .returning();

  if (event === undefined) {
    throw new Error('expected event insert to return a row');
  }

  const deliveries = [];
  for (const deliverySeed of seed.deliveries ?? [{}]) {
    const createdAt = deliverySeed.createdAt ?? receivedAt;
    const [delivery] = await db
      .insert(deliveriesTable)
      .values({
        eventId: event.id,
        destinationUrl: deliverySeed.destinationUrl ?? DESTINATION_URL,
        status: deliverySeed.status ?? 'pending',
        attemptCount: deliverySeed.attemptCount ?? 0,
        maxAttempts: deliverySeed.maxAttempts ?? 4,
        nextAttemptAt: deliverySeed.nextAttemptAt ?? null,
        lastError: deliverySeed.lastError ?? null,
        replayOfDeliveryId: deliverySeed.replayOfDeliveryId ?? null,
        createdAt,
        updatedAt: deliverySeed.updatedAt ?? createdAt,
      })
      .returning();

    if (delivery === undefined) {
      throw new Error('expected delivery insert to return a row');
    }
    deliveries.push(delivery);
  }

  return { event, deliveries };
}

interface AttemptSeed {
  attemptNumber: number;
  statusCode?: number | null;
  error?: string | null;
  durationMs?: number | null;
  responseSnippet?: string | null;
  requestedAt?: Date;
  completedAt?: Date | null;
}

async function insertAttempt(deliveryId: string, seed: AttemptSeed) {
  const requestedAt = seed.requestedAt ?? at(0);
  const [attempt] = await db
    .insert(deliveryAttemptsTable)
    .values({
      deliveryId,
      attemptNumber: seed.attemptNumber,
      statusCode: seed.statusCode ?? null,
      error: seed.error ?? null,
      durationMs: seed.durationMs ?? null,
      responseSnippet: seed.responseSnippet ?? null,
      requestedAt,
      completedAt:
        seed.completedAt === undefined ? new Date(requestedAt.getTime() + 25) : seed.completedAt,
    })
    .returning();

  if (attempt === undefined) {
    throw new Error('expected attempt insert to return a row');
  }
  return attempt;
}

async function replayRequest(
  eventId: string,
  cookie: string,
  options: { origin?: string | null; target?: typeof app } = {},
): Promise<Response> {
  const headers = new Headers({ Cookie: cookie });
  const origin = options.origin === undefined ? WEB_ORIGIN : options.origin;
  if (origin !== null) {
    headers.set('Origin', origin);
  }

  return (options.target ?? app).request(`/api/v1/events/${eventId}/replay`, {
    method: 'POST',
    headers,
  });
}

beforeEach(async () => {
  await truncateAllTables(db);
  await flushTestRedis(redis);
});

afterAll(async () => {
  await deliveryQueue.close();
  await closeTestRedis(redis);
  await client.end();
});

describe('events authentication and origin guard', () => {
  it('requires authentication for list, detail, replay, and overview', async () => {
    const responses = await Promise.all([
      app.request('/api/v1/events'),
      app.request(`/api/v1/events/${UNKNOWN_EVENT_ID}`),
      app.request(`/api/v1/events/${UNKNOWN_EVENT_ID}/replay`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN },
      }),
      app.request('/api/v1/overview'),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
    }
  });

  it('rejects replay without the trusted Origin and creates no delivery or job', async () => {
    const { userId, cookie } = await createUserWithCookie('owner@example.test');
    const source = await insertSource(userId);
    const { event } = await insertEvent(source.id);

    for (const origin of [null, 'http://evil.example']) {
      const response = await replayRequest(event.id, cookie, { origin });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(FORBIDDEN_ORIGIN_BODY);
    }

    expect(await db.select().from(deliveriesTable)).toHaveLength(1);
    expect(await deliveryQueue.getJobs(['waiting'])).toHaveLength(0);
  });
});

describe('GET /api/v1/events', () => {
  it('lists owner-scoped events newest first with each latest delivery and no payload', async () => {
    const owner = await createUserWithCookie('owner@example.test', 'Owner');
    const other = await createUserWithCookie('other@example.test', 'Other');
    const payments = await insertSource(owner.userId, { name: 'Payments' });
    const github = await insertSource(owner.userId, { name: 'GitHub' });
    const otherSource = await insertSource(other.userId, { name: 'Other' });

    const e1 = await insertEvent(payments.id, {
      eventType: 'invoice.paid',
      receivedAt: at(0),
      rawBody: '{"id":"evt_1","secretNote":"not-in-list"}',
      deliveries: [{ status: 'delivered', attemptCount: 1, createdAt: at(0) }],
    });
    const e2 = await insertEvent(payments.id, {
      eventType: 'payment.failed',
      receivedAt: at(1),
      deliveries: [
        { status: 'delivered', attemptCount: 1, createdAt: at(1, 5) },
        {
          status: 'retrying',
          attemptCount: 2,
          lastError: 'HTTP 500',
          nextAttemptAt: at(2),
          createdAt: at(1, 20),
        },
      ],
    });
    const e3 = await insertEvent(payments.id, {
      eventType: 'payment.captured',
      receivedAt: at(2),
      deliveries: [{ status: 'failed', attemptCount: 4, lastError: 'HTTP 500', createdAt: at(2) }],
    });
    const e4 = await insertEvent(github.id, {
      eventType: 'push',
      receivedAt: at(3),
      deliveries: [{ status: 'pending', attemptCount: 0, createdAt: at(3) }],
    });
    await insertEvent(otherSource.id, {
      eventType: 'other.event',
      receivedAt: at(4),
      deliveries: [{ status: 'delivered', attemptCount: 1, createdAt: at(4) }],
    });

    const response = await app.request('/api/v1/events', {
      headers: { Cookie: owner.cookie },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = eventListResponseSchema.parse(await response.json());
    expect(body.nextCursor).toBeNull();
    expect(body.events.map((event) => event.id)).toEqual([
      e4.event.id,
      e3.event.id,
      e2.event.id,
      e1.event.id,
    ]);

    const byId = new Map(body.events.map((event) => [event.id, event]));
    expect(byId.get(e1.event.id)).toMatchObject({
      sourceName: 'Payments',
      eventType: 'invoice.paid',
      status: 'delivered',
      attemptCount: 1,
      deliveryId: e1.deliveries[0]?.id,
      receivedAt: at(0).toISOString(),
    });
    expect(byId.get(e2.event.id)).toMatchObject({
      status: 'retrying',
      attemptCount: 2,
      deliveryId: e2.deliveries[1]?.id,
    });
    expect(byId.get(e3.event.id)).toMatchObject({
      status: 'failed',
      attemptCount: 4,
      deliveryId: e3.deliveries[0]?.id,
    });
    expect(byId.get(e4.event.id)).toMatchObject({
      sourceName: 'GitHub',
      eventType: 'push',
      status: 'pending',
      attemptCount: 0,
      deliveryId: e4.deliveries[0]?.id,
    });

    for (const item of body.events) {
      expect(Object.keys(item).sort()).toEqual([
        'attemptCount',
        'deliveryId',
        'eventType',
        'id',
        'receivedAt',
        'sizeBytes',
        'sourceId',
        'sourceName',
        'status',
      ]);
    }
    const rawBody = JSON.stringify(body);
    expect(rawBody).not.toContain('secretNote');
    expect(rawBody).not.toContain('rawBody');
    expect(rawBody).not.toContain('payload');
    expect(rawBody).not.toContain('headers');
    expect(rawBody).not.toContain('other.event');

    const otherList = await app.request('/api/v1/events', {
      headers: { Cookie: other.cookie },
    });
    expect(otherList.status).toBe(200);
    const otherBody = eventListResponseSchema.parse(await otherList.json());
    expect(otherBody.events.map((event) => event.eventType)).toEqual(['other.event']);
  });

  it('filters by sourceId and latest-delivery status without crossing owners', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const other = await createUserWithCookie('other@example.test');
    const payments = await insertSource(owner.userId, { name: 'Payments' });
    const github = await insertSource(owner.userId, { name: 'GitHub' });
    const otherSource = await insertSource(other.userId, { name: 'Other' });

    const delivered = await insertEvent(payments.id, {
      eventType: 'invoice.paid',
      receivedAt: at(0),
      deliveries: [{ status: 'delivered', attemptCount: 1 }],
    });
    const retrying = await insertEvent(payments.id, {
      eventType: 'payment.failed',
      receivedAt: at(1),
      deliveries: [
        { status: 'delivered', attemptCount: 1, createdAt: at(1, 1) },
        { status: 'retrying', attemptCount: 2, createdAt: at(1, 2) },
      ],
    });
    const pending = await insertEvent(github.id, {
      eventType: 'push',
      receivedAt: at(2),
      deliveries: [{ status: 'pending', attemptCount: 0 }],
    });
    await insertEvent(otherSource.id, {
      eventType: 'other.delivered',
      receivedAt: at(3),
      deliveries: [{ status: 'delivered', attemptCount: 1 }],
    });

    async function idsFor(query: string): Promise<string[]> {
      const response = await app.request(`/api/v1/events${query}`, {
        headers: { Cookie: owner.cookie },
      });
      expect(response.status).toBe(200);
      return eventListResponseSchema.parse(await response.json()).events.map((event) => event.id);
    }

    expect(await idsFor(`?sourceId=${payments.id}`)).toEqual([
      retrying.event.id,
      delivered.event.id,
    ]);
    expect(await idsFor(`?sourceId=${github.id}`)).toEqual([pending.event.id]);
    expect(await idsFor('?status=retrying')).toEqual([retrying.event.id]);
    expect(await idsFor('?status=delivered')).toEqual([delivered.event.id]);
    expect(await idsFor(`?sourceId=${payments.id}&status=delivered`)).toEqual([delivered.event.id]);
    expect(await idsFor(`?sourceId=${otherSource.id}`)).toEqual([]);
    expect(await idsFor('?status=failed')).toEqual([]);
  });

  it('walks pages with a keyset cursor without duplicates or gaps', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const source = await insertSource(owner.userId);
    const e1 = await insertEvent(source.id, { eventType: 'e1', receivedAt: at(0) });
    const e2 = await insertEvent(source.id, { eventType: 'e2', receivedAt: at(1) });
    const e3 = await insertEvent(source.id, { eventType: 'e3', receivedAt: at(2) });
    const e4 = await insertEvent(source.id, { eventType: 'e4', receivedAt: at(3) });

    const first = await app.request('/api/v1/events?limit=2', {
      headers: { Cookie: owner.cookie },
    });
    expect(first.status).toBe(200);
    const firstBody = eventListResponseSchema.parse(await first.json());
    expect(firstBody.events.map((event) => event.id)).toEqual([e4.event.id, e3.event.id]);
    expect(firstBody.nextCursor).toEqual(expect.any(String));

    const second = await app.request(
      `/api/v1/events?limit=2&cursor=${firstBody.nextCursor ?? ''}`,
      { headers: { Cookie: owner.cookie } },
    );
    expect(second.status).toBe(200);
    const secondBody = eventListResponseSchema.parse(await second.json());
    expect(secondBody.events.map((event) => event.id)).toEqual([e2.event.id, e1.event.id]);
    expect(secondBody.nextCursor).toBeNull();
  });

  it('uses id desc as the tie-breaker for events with the same receivedAt', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const source = await insertSource(owner.userId);
    const seeded = [
      await insertEvent(source.id, { eventType: 'a', receivedAt: at(5) }),
      await insertEvent(source.id, { eventType: 'b', receivedAt: at(5) }),
      await insertEvent(source.id, { eventType: 'c', receivedAt: at(5) }),
    ];
    const expectedIds = seeded
      .map(({ event }) => event.id)
      .sort()
      .reverse();

    const collected: string[] = [];
    let cursor: string | null = null;
    for (let pageNumber = 0; pageNumber < 3; pageNumber += 1) {
      const query: string = cursor === null ? '?limit=1' : `?limit=1&cursor=${cursor}`;
      const response = await app.request(`/api/v1/events${query}`, {
        headers: { Cookie: owner.cookie },
      });
      expect(response.status).toBe(200);
      const body = eventListResponseSchema.parse(await response.json());
      collected.push(...body.events.map((event) => event.id));
      cursor = body.nextCursor;
    }

    expect(collected).toEqual(expectedIds);
    expect(cursor).toBeNull();
  });

  it('preserves Postgres microsecond precision in cursor pagination', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const source = await insertSource(owner.userId);
    const older = await insertEvent(source.id, { eventType: 'older', receivedAt: at(5) });
    const newer = await insertEvent(source.id, { eventType: 'newer', receivedAt: at(5) });
    await db.execute(
      sql`update events set received_at = '2026-12-17T10:00:00.123100Z'::timestamptz where id = ${older.event.id}`,
    );
    await db.execute(
      sql`update events set received_at = '2026-12-17T10:00:00.123456Z'::timestamptz where id = ${newer.event.id}`,
    );

    const first = await app.request('/api/v1/events?limit=1', {
      headers: { Cookie: owner.cookie },
    });
    expect(first.status).toBe(200);
    const firstBody = eventListResponseSchema.parse(await first.json());
    expect(firstBody.events.map((event) => event.id)).toEqual([newer.event.id]);
    expect(firstBody.nextCursor).toEqual(expect.any(String));

    const second = await app.request(
      `/api/v1/events?limit=1&cursor=${firstBody.nextCursor ?? ''}`,
      { headers: { Cookie: owner.cookie } },
    );
    expect(second.status).toBe(200);
    const secondBody = eventListResponseSchema.parse(await second.json());
    expect(secondBody.events.map((event) => event.id)).toEqual([older.event.id]);
    expect(secondBody.nextCursor).toBeNull();
  });

  it('rejects invalid query parameters and cursors with 400', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const badPayloadCursor = Buffer.from(
      JSON.stringify({ receivedAt: '2026-12-17', id: UNKNOWN_EVENT_ID }),
      'utf8',
    ).toString('base64url');
    const invalidPaths = [
      '/api/v1/events?limit=0',
      '/api/v1/events?limit=101',
      '/api/v1/events?limit=1.5',
      '/api/v1/events?limit=abc',
      '/api/v1/events?status=sent',
      '/api/v1/events?sourceId=not-a-uuid',
      '/api/v1/events?cursor=',
      '/api/v1/events?cursor=not-a-cursor',
      `/api/v1/events?cursor=${badPayloadCursor}`,
      `/api/v1/events?cursor=${'A'.repeat(513)}`,
    ];

    for (const path of invalidPaths) {
      const response = await app.request(path, { headers: { Cookie: owner.cookie } });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(INVALID_QUERY_BODY);
    }
  });
});

describe('GET /api/v1/events/:id', () => {
  it('returns event detail with deliveries newest first and attempts ascending', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const other = await createUserWithCookie('other@example.test');
    const source = await insertSource(owner.userId);
    const rawBody = '{"id":"evt_1","note":"Zoë","amount":4200}';
    const { event, deliveries } = await insertEvent(source.id, {
      eventType: 'payment.captured',
      idempotencyKey: 'idem-1',
      headers: { 'content-type': 'application/json', 'x-custom-header': 'kept' },
      payload: { id: 'evt_1', note: 'Zoë', amount: 4200, nested: { items: [1, 2] } },
      rawBody,
      receivedAt: at(0),
      deliveries: [
        {
          status: 'delivered',
          attemptCount: 1,
          createdAt: at(0, 5),
          updatedAt: at(0, 6),
        },
        {
          status: 'failed',
          attemptCount: 2,
          lastError: 'HTTP 503',
          createdAt: at(0, 20),
          updatedAt: at(0, 30),
        },
      ],
    });
    const [olderDelivery, newerDelivery] = deliveries;
    if (olderDelivery === undefined || newerDelivery === undefined) {
      throw new Error('expected two seeded deliveries');
    }

    await insertAttempt(olderDelivery.id, {
      attemptNumber: 1,
      statusCode: 200,
      durationMs: 15,
      responseSnippet: '{"received":true}',
      requestedAt: at(0, 5),
      completedAt: at(0, 6),
    });
    await insertAttempt(newerDelivery.id, {
      attemptNumber: 1,
      statusCode: 500,
      error: 'HTTP 500',
      durationMs: 20,
      responseSnippet: '{"error":"boom"}',
      requestedAt: at(0, 20),
      completedAt: at(0, 21),
    });
    await insertAttempt(newerDelivery.id, {
      attemptNumber: 2,
      statusCode: 503,
      error: 'HTTP 503',
      durationMs: 30,
      responseSnippet: '{"error":"still down"}',
      requestedAt: at(0, 25),
      completedAt: at(0, 30),
    });

    const response = await app.request(`/api/v1/events/${event.id}`, {
      headers: { Cookie: owner.cookie },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const detail = eventDetailResponseSchema.parse(await response.json()).event;
    expect(detail).toMatchObject({
      id: event.id,
      sourceId: source.id,
      sourceName: 'Payments',
      eventType: 'payment.captured',
      status: 'failed',
      attemptCount: 2,
      deliveryId: newerDelivery.id,
      receivedAt: at(0).toISOString(),
      sizeBytes: Buffer.byteLength(rawBody, 'utf8'),
      idempotencyKey: 'idem-1',
      headers: { 'content-type': 'application/json', 'x-custom-header': 'kept' },
      payload: { id: 'evt_1', note: 'Zoë', amount: 4200, nested: { items: [1, 2] } },
      rawBody,
    });
    expect(detail.deliveries.map((delivery) => delivery.id)).toEqual([
      newerDelivery.id,
      olderDelivery.id,
    ]);
    expect(detail.deliveries.map((delivery) => delivery.status)).toEqual(['failed', 'delivered']);
    expect(detail.deliveries[0]?.attempts.map((attempt) => attempt.attemptNumber)).toEqual([1, 2]);
    expect(detail.deliveries[1]?.attempts).toHaveLength(1);
    expect(detail.deliveries[0]?.attempts[1]).toMatchObject({
      attemptNumber: 2,
      statusCode: 503,
      error: 'HTTP 503',
      durationMs: 30,
      responseSnippet: '{"error":"still down"}',
      requestedAt: at(0, 25).toISOString(),
      completedAt: at(0, 30).toISOString(),
    });

    const otherDetail = await app.request(`/api/v1/events/${event.id}`, {
      headers: { Cookie: other.cookie },
    });
    expect(otherDetail.status).toBe(404);
    expect(await otherDetail.json()).toEqual(EVENT_NOT_FOUND_BODY);

    const unknownDetail = await app.request(`/api/v1/events/${UNKNOWN_EVENT_ID}`, {
      headers: { Cookie: owner.cookie },
    });
    expect(unknownDetail.status).toBe(404);
    expect(await unknownDetail.json()).toEqual(EVENT_NOT_FOUND_BODY);

    const invalidId = await app.request('/api/v1/events/not-a-uuid', {
      headers: { Cookie: owner.cookie },
    });
    expect(invalidId.status).toBe(400);
    expect(await invalidId.json()).toEqual(INVALID_EVENT_ID_BODY);
  });
});

describe('POST /api/v1/events/:id/replay', () => {
  it('appends a pending delivery to the event and enqueues a job with jobId = deliveryId', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const other = await createUserWithCookie('other@example.test');
    const source = await insertSource(owner.userId, { destinationUrl: NEW_DESTINATION_URL });
    const { event, deliveries } = await insertEvent(source.id, {
      receivedAt: at(0),
      deliveries: [
        {
          status: 'delivered',
          attemptCount: 1,
          destinationUrl: DESTINATION_URL,
          createdAt: at(0, 5),
          updatedAt: at(0, 6),
        },
      ],
    });
    const original = deliveries[0];
    if (original === undefined) {
      throw new Error('expected one seeded delivery');
    }
    await insertAttempt(original.id, {
      attemptNumber: 1,
      statusCode: 200,
      requestedAt: at(0, 5),
      completedAt: at(0, 6),
    });

    const response = await replayRequest(event.id, owner.cookie);

    expect(response.status).toBe(202);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = replayResponseSchema.parse(await response.json());
    expect(body.eventId).toBe(event.id);
    expect(body.deliveryId).not.toBe(original.id);
    expect(Object.keys(body).sort()).toEqual(['deliveryId', 'eventId']);

    const rows = await db
      .select()
      .from(deliveriesTable)
      .where(eq(deliveriesTable.eventId, event.id))
      .orderBy(asc(deliveriesTable.createdAt));
    expect(rows).toHaveLength(2);
    const [storedOriginal, storedReplay] = rows;
    expect(storedOriginal).toMatchObject({
      id: original.id,
      status: 'delivered',
      attemptCount: 1,
      destinationUrl: DESTINATION_URL,
      replayOfDeliveryId: null,
    });
    expect(storedReplay).toMatchObject({
      id: body.deliveryId,
      eventId: event.id,
      destinationUrl: NEW_DESTINATION_URL,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: MAX_ATTEMPTS,
      nextAttemptAt: null,
      lastError: null,
      replayOfDeliveryId: original.id,
    });
    expect(storedReplay?.createdAt.getTime()).toBeGreaterThan(at(0).getTime());

    const attempts = await db
      .select()
      .from(deliveryAttemptsTable)
      .where(eq(deliveryAttemptsTable.deliveryId, original.id));
    expect(attempts).toHaveLength(1);
    expect(
      await db
        .select()
        .from(deliveryAttemptsTable)
        .where(eq(deliveryAttemptsTable.deliveryId, body.deliveryId)),
    ).toHaveLength(0);

    const job = await deliveryQueue.getJob(body.deliveryId);
    expect(job).toBeDefined();
    expect(job?.id).toBe(body.deliveryId);
    expect(job?.name).toBe(DELIVERY_JOB_NAME);
    expect(job?.data).toEqual({ deliveryId: body.deliveryId });
    expect(job?.opts.attempts).toBe(MAX_ATTEMPTS);
    const waiting = await deliveryQueue.getJobs(['waiting']);
    expect(waiting.map((queuedJob) => queuedJob.id)).toEqual([body.deliveryId]);

    const detailResponse = await app.request(`/api/v1/events/${event.id}`, {
      headers: { Cookie: owner.cookie },
    });
    expect(detailResponse.status).toBe(200);
    const detail = eventDetailResponseSchema.parse(await detailResponse.json()).event;
    expect(detail.deliveries.map((delivery) => delivery.id)).toEqual([
      body.deliveryId,
      original.id,
    ]);
    expect(detail.deliveries[0]).toMatchObject({
      status: 'pending',
      replayOfDeliveryId: original.id,
      attempts: [],
    });
    expect(detail.deliveries[1]).toMatchObject({
      id: original.id,
      status: 'delivered',
      attemptCount: 1,
    });

    for (const [cookie, eventId, status, errorBody] of [
      [other.cookie, event.id, 404, EVENT_NOT_FOUND_BODY],
      [owner.cookie, UNKNOWN_EVENT_ID, 404, EVENT_NOT_FOUND_BODY],
      [owner.cookie, 'not-a-uuid', 400, INVALID_EVENT_ID_BODY],
    ] as const) {
      const rejected = await replayRequest(eventId, cookie);
      expect(rejected.status).toBe(status);
      expect(await rejected.json()).toEqual(errorBody);
    }

    expect(await db.select().from(deliveriesTable)).toHaveLength(2);
    expect(await deliveryQueue.getJobs(['waiting'])).toHaveLength(1);
  });

  it('returns generic 500 when enqueue fails after the replay delivery commits', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const source = await insertSource(owner.userId);
    const { event } = await insertEvent(source.id, {
      deliveries: [{ status: 'delivered', attemptCount: 1 }],
    });
    const failingQueue: DeliveryQueue = {
      add: () => Promise.reject(new Error('queue unavailable')),
    };
    const failingApp = createApp({
      realtimeHub: createRealTimeHub(),
      db,
      redis,
      deliveryQueue: failingQueue,
      env,
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await replayRequest(event.id, owner.cookie, { target: failingApp });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_ERROR_BODY);
      const rows = await db
        .select()
        .from(deliveriesTable)
        .where(and(eq(deliveriesTable.eventId, event.id), eq(deliveriesTable.status, 'pending')));
      expect(rows).toHaveLength(1);
      expect(await deliveryQueue.getJobs(['waiting'])).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('GET /api/v1/overview', () => {
  it('returns latest-delivery status counts and the five most recent owner events', async () => {
    const owner = await createUserWithCookie('owner@example.test');
    const other = await createUserWithCookie('other@example.test');
    const source = await insertSource(owner.userId);
    const otherSource = await insertSource(other.userId);

    const seed = [
      await insertEvent(source.id, {
        eventType: 'e1',
        receivedAt: at(0),
        deliveries: [{ status: 'delivered', attemptCount: 1 }],
      }),
      await insertEvent(source.id, {
        eventType: 'e2',
        receivedAt: at(1),
        deliveries: [{ status: 'failed', attemptCount: 4 }],
      }),
      await insertEvent(source.id, {
        eventType: 'e3',
        receivedAt: at(2),
        deliveries: [
          { status: 'delivered', attemptCount: 1, createdAt: at(2, 1) },
          { status: 'retrying', attemptCount: 2, createdAt: at(2, 2) },
        ],
      }),
      await insertEvent(source.id, {
        eventType: 'e4',
        receivedAt: at(3),
        deliveries: [{ status: 'pending', attemptCount: 0 }],
      }),
      await insertEvent(source.id, {
        eventType: 'e5',
        receivedAt: at(4),
        deliveries: [{ status: 'delivered', attemptCount: 1 }],
      }),
      await insertEvent(source.id, {
        eventType: 'e6',
        receivedAt: at(5),
        deliveries: [{ status: 'delivering', attemptCount: 1 }],
      }),
    ];
    await insertEvent(otherSource.id, {
      eventType: 'other.failed',
      receivedAt: at(6),
      deliveries: [{ status: 'failed', attemptCount: 4 }],
    });

    const response = await app.request('/api/v1/overview', {
      headers: { Cookie: owner.cookie },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = overviewSchema.parse(await response.json());
    expect(body.totalEvents).toBe(6);
    expect(body.counts).toEqual({
      pending: 1,
      delivering: 1,
      retrying: 1,
      delivered: 2,
      failed: 1,
    });
    expect(body.recentEvents.map((event) => event.id)).toEqual([
      seed[5]?.event.id,
      seed[4]?.event.id,
      seed[3]?.event.id,
      seed[2]?.event.id,
      seed[1]?.event.id,
    ]);
    expect(body.recentEvents.map((event) => event.eventType)).toEqual([
      'e6',
      'e5',
      'e4',
      'e3',
      'e2',
    ]);
    expect(JSON.stringify(body)).not.toContain('other.failed');
  });

  it('returns zero counts and no recent events for an empty workspace', async () => {
    const owner = await createUserWithCookie('owner@example.test');

    const response = await app.request('/api/v1/overview', {
      headers: { Cookie: owner.cookie },
    });

    expect(response.status).toBe(200);
    expect(overviewSchema.parse(await response.json())).toEqual({
      totalEvents: 0,
      counts: { pending: 0, delivering: 0, retrying: 0, delivered: 0, failed: 0 },
      recentEvents: [],
    });
  });
});
