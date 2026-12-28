import { sourcesTable, usersTable } from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import { decryptSecret, sourceDetailSchema, sourceSummarySchema } from '@hooklens/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../app.js';
import { createRealTimeHub } from '../stream/service.js';
import { SESSION_COOKIE_NAME } from '../auth/cookies.js';
import { UNAUTHENTICATED_BODY } from '../auth/middleware.js';
import { hashPassword } from '../auth/password.js';
import { parseEnv } from '../env.js';
import { createDeliveryQueue } from '../queue.js';
import { FORBIDDEN_ORIGIN_BODY } from '../security.js';
import {
  closeTestRedis,
  createTestRedis,
  flushTestRedis,
  getTestRedisUrl,
} from '../testing/redis.js';
import {
  INVALID_REQUEST_BODY,
  INVALID_SOURCE_ID_BODY,
  PAYLOAD_TOO_LARGE_BODY,
  SOURCE_NOT_FOUND_BODY,
} from './routes.js';
import { fromIp } from '../testing/socket.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const deliveryQueue = createDeliveryQueue(getTestRedisUrl());
const WEB_ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery staple';
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const UNKNOWN_SOURCE_ID = '00000000-0000-4000-8000-000000000000';
const SOURCE_INPUT = {
  name: 'Payments',
  destinationUrl: 'http://localhost:4000/mock/destination?fail=2',
};

const sourceResponseSchema = z.object({ source: sourceDetailSchema });
const sourcesResponseSchema = z.object({ sources: z.array(sourceSummarySchema) });
const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  WEB_ORIGIN,
  SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
});
const app = createApp({ realtimeHub: createRealTimeHub(), db, redis, deliveryQueue, env });

async function insertUser(email: string, name: string) {
  const passwordHash = await hashPassword(PASSWORD);
  const [user] = await db
    .insert(usersTable)
    .values({ email, name, passwordHash })
    .returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }
  return user;
}

function mutationHeaders(cookie: string, origin: string | null = WEB_ORIGIN): Headers {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (origin !== null) headers.set('Origin', origin);
  headers.set('Cookie', cookie);
  return headers;
}

async function loginCookie(email: string): Promise<string> {
  const response = await app.request(
    '/api/v1/auth/login',
    {
      method: 'POST',
      headers: mutationHeaders(''),
      body: JSON.stringify({ email, password: PASSWORD }),
    },
    fromIp(),
  );
  if (response.status !== 200) {
    throw new Error(`login failed with status ${response.status}`);
  }

  const setCookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (setCookie === undefined) {
    throw new Error('expected session cookie');
  }
  const [pair] = setCookie.split(';');
  if (pair === undefined) {
    throw new Error('expected cookie name=value pair');
  }
  return pair;
}

async function createSourceViaApi(
  cookie: string,
  input: Record<string, unknown> = SOURCE_INPUT,
  origin: string | null = WEB_ORIGIN,
): Promise<Response> {
  return app.request('/api/v1/sources', {
    method: 'POST',
    headers: mutationHeaders(cookie, origin),
    body: JSON.stringify(input),
  });
}

async function createSourceForTest(cookie: string): Promise<z.infer<typeof sourceDetailSchema>> {
  const response = await createSourceViaApi(cookie);
  expect(response.status).toBe(201);
  return sourceResponseSchema.parse(await response.json()).source;
}

async function patchSourceViaApi(
  cookie: string,
  sourceId: string,
  input: Record<string, unknown>,
  origin: string | null = WEB_ORIGIN,
): Promise<Response> {
  return app.request(`/api/v1/sources/${sourceId}`, {
    method: 'PATCH',
    headers: mutationHeaders(cookie, origin),
    body: JSON.stringify(input),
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

describe('sources authentication and origin guard', () => {
  it('requires authentication for every sources endpoint', async () => {
    const anonymousHeaders = new Headers({
      Origin: WEB_ORIGIN,
      'Content-Type': 'application/json',
    });

    const responses = await Promise.all([
      app.request('/api/v1/sources'),
      app.request('/api/v1/sources', {
        method: 'POST',
        headers: anonymousHeaders,
        body: JSON.stringify(SOURCE_INPUT),
      }),
      app.request(`/api/v1/sources/${UNKNOWN_SOURCE_ID}`),
      app.request(`/api/v1/sources/${UNKNOWN_SOURCE_ID}`, {
        method: 'PATCH',
        headers: anonymousHeaders,
        body: JSON.stringify({ name: 'Nope' }),
      }),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
    }
  });

  it('rejects source mutations without the trusted Origin header', async () => {
    await insertUser('owner@example.test', 'Owner');
    const cookie = await loginCookie('owner@example.test');

    for (const origin of [null, 'http://evil.example']) {
      const create = await createSourceViaApi(cookie, SOURCE_INPUT, origin);
      expect(create.status).toBe(403);
      expect(await create.json()).toEqual(FORBIDDEN_ORIGIN_BODY);
    }
    expect(await db.select().from(sourcesTable)).toHaveLength(0);

    const source = await createSourceForTest(cookie);
    const patch = await patchSourceViaApi(cookie, source.id, { name: 'Hacked' }, null);
    expect(patch.status).toBe(403);
    expect(await patch.json()).toEqual(FORBIDDEN_ORIGIN_BODY);
    const [row] = await db.select().from(sourcesTable).where(eq(sourcesTable.id, source.id));
    expect(row?.name).toBe('Payments');
  });
});

describe('POST /api/v1/sources', () => {
  it('creates an owner-scoped source, encrypts the secret, and returns detail once', async () => {
    const user = await insertUser('owner@example.test', 'Owner');
    const cookie = await loginCookie('owner@example.test');

    const response = await createSourceViaApi(cookie, { ...SOURCE_INPUT, name: '  Payments  ' });

    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');

    const { source } = sourceResponseSchema.parse(await response.json());
    expect(source.name).toBe('Payments');
    expect(source.destinationUrl).toBe(SOURCE_INPUT.destinationUrl);
    expect(source.ingestToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(source.signingSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(response.headers.get('location')).toBe(`/api/v1/sources/${source.id}`);

    const rawBody = JSON.stringify({ source });
    expect(rawBody).not.toContain('signingSecretCiphertext');
    expect(rawBody).not.toContain(user.id);

    const rows = await db.select().from(sourcesTable).where(eq(sourcesTable.id, source.id));
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.userId).toBe(user.id);
    expect(row?.ingestToken).toBe(source.ingestToken);
    expect(row?.destinationUrl).toBe(source.destinationUrl);
    expect(row?.signingSecretCiphertext).not.toBe(source.signingSecret);
    expect(row?.signingSecretCiphertext).not.toContain(source.signingSecret);
    expect(decryptSecret(row?.signingSecretCiphertext ?? '', ENCRYPTION_KEY)).toBe(
      source.signingSecret,
    );
  });

  it('rejects malformed, invalid, and oversized create bodies without writing rows', async () => {
    await insertUser('owner@example.test', 'Owner');
    const cookie = await loginCookie('owner@example.test');

    const malformed = await app.request('/api/v1/sources', {
      method: 'POST',
      headers: mutationHeaders(cookie),
      body: '{"name":',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual(INVALID_REQUEST_BODY);

    for (const invalidBody of [
      {},
      { name: '   ', destinationUrl: SOURCE_INPUT.destinationUrl },
      { name: 'a'.repeat(81), destinationUrl: SOURCE_INPUT.destinationUrl },
      { name: 'Payments', destinationUrl: 'ftp://example.test/hook' },
      { name: 'Payments', destinationUrl: 'javascript:alert(1)' },
    ]) {
      const response = await createSourceViaApi(cookie, invalidBody);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(INVALID_REQUEST_BODY);
    }

    const oversized = await createSourceViaApi(cookie, {
      ...SOURCE_INPUT,
      padding: 'x'.repeat(16 * 1024),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual(PAYLOAD_TOO_LARGE_BODY);

    expect(await db.select().from(sourcesTable)).toHaveLength(0);
  });
});

describe('GET /api/v1/sources and GET /api/v1/sources/:id', () => {
  it('lists only the current user’s sources, ordered, without tokens or secrets', async () => {
    await insertUser('owner@example.test', 'Owner');
    await insertUser('other@example.test', 'Other');
    const ownerCookie = await loginCookie('owner@example.test');
    const otherCookie = await loginCookie('other@example.test');

    const first = await createSourceForTest(ownerCookie);
    const secondResponse = await createSourceViaApi(ownerCookie, {
      name: 'GitHub',
      destinationUrl: 'http://localhost:4000/mock/destination',
    });
    expect(secondResponse.status).toBe(201);
    const second = sourceResponseSchema.parse(await secondResponse.json()).source;
    const other = await createSourceForTest(otherCookie);

    const ownerList = await app.request('/api/v1/sources', {
      headers: { Cookie: ownerCookie },
    });
    expect(ownerList.status).toBe(200);
    expect(ownerList.headers.get('cache-control')).toBe('no-store');
    const ownerBody = sourcesResponseSchema.parse(await ownerList.json());
    expect(ownerBody.sources.map((source) => source.name)).toEqual(['Payments', 'GitHub']);
    expect(ownerBody.sources.map((source) => source.id)).toEqual([first.id, second.id]);
    for (const summary of ownerBody.sources) {
      expect(Object.keys(summary).sort()).toEqual([
        'createdAt',
        'destinationUrl',
        'id',
        'name',
        'updatedAt',
      ]);
    }

    const rawList = JSON.stringify(ownerBody);
    for (const secretValue of [
      first.signingSecret,
      first.ingestToken,
      second.signingSecret,
      other.signingSecret,
      other.ingestToken,
    ]) {
      expect(rawList).not.toContain(secretValue);
    }

    const otherList = await app.request('/api/v1/sources', {
      headers: { Cookie: otherCookie },
    });
    expect(otherList.status).toBe(200);
    expect(sourcesResponseSchema.parse(await otherList.json()).sources.map((s) => s.name)).toEqual([
      'Payments',
    ]);
  });

  it('returns detail to the owner and hides another user’s source behind 404', async () => {
    await insertUser('owner@example.test', 'Owner');
    await insertUser('other@example.test', 'Other');
    const ownerCookie = await loginCookie('owner@example.test');
    const otherCookie = await loginCookie('other@example.test');
    const created = await createSourceForTest(ownerCookie);

    const ownerDetail = await app.request(`/api/v1/sources/${created.id}`, {
      headers: { Cookie: ownerCookie },
    });
    expect(ownerDetail.status).toBe(200);
    expect(ownerDetail.headers.get('cache-control')).toBe('no-store');
    expect(sourceResponseSchema.parse(await ownerDetail.json()).source).toEqual(created);

    const otherDetail = await app.request(`/api/v1/sources/${created.id}`, {
      headers: { Cookie: otherCookie },
    });
    expect(otherDetail.status).toBe(404);
    expect(await otherDetail.json()).toEqual(SOURCE_NOT_FOUND_BODY);

    const unknownDetail = await app.request(`/api/v1/sources/${UNKNOWN_SOURCE_ID}`, {
      headers: { Cookie: ownerCookie },
    });
    expect(unknownDetail.status).toBe(404);
    expect(await unknownDetail.json()).toEqual(SOURCE_NOT_FOUND_BODY);

    const invalidId = await app.request('/api/v1/sources/not-a-uuid', {
      headers: { Cookie: ownerCookie },
    });
    expect(invalidId.status).toBe(400);
    expect(await invalidId.json()).toEqual(INVALID_SOURCE_ID_BODY);
  });
});

describe('PATCH /api/v1/sources/:id', () => {
  it('updates only editable fields and preserves token, secret, owner, and createdAt', async () => {
    await insertUser('owner@example.test', 'Owner');
    const cookie = await loginCookie('owner@example.test');
    const created = await createSourceForTest(cookie);
    const [before] = await db.select().from(sourcesTable).where(eq(sourcesTable.id, created.id));

    const response = await patchSourceViaApi(cookie, created.id, {
      name: '  Billing  ',
      destinationUrl: 'https://hooks.example.test/new',
      ingestToken: 'attacker-controlled',
      signingSecretCiphertext: 'attacker-controlled',
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const updated = sourceResponseSchema.parse(await response.json()).source;

    expect(updated).toEqual({
      ...created,
      name: 'Billing',
      destinationUrl: 'https://hooks.example.test/new',
      updatedAt: updated.updatedAt,
    });
    expect(updated.ingestToken).toBe(created.ingestToken);
    expect(updated.signingSecret).toBe(created.signingSecret);
    expect(updated.createdAt).toBe(created.createdAt);

    const [after] = await db.select().from(sourcesTable).where(eq(sourcesTable.id, created.id));
    expect(after?.userId).toBe(before?.userId);
    expect(after?.ingestToken).toBe(before?.ingestToken);
    expect(after?.signingSecretCiphertext).toBe(before?.signingSecretCiphertext);
    expect(after?.createdAt.toISOString()).toBe(created.createdAt);
    expect(after?.name).toBe('Billing');
    expect(after?.destinationUrl).toBe('https://hooks.example.test/new');

    const destinationOnly = await patchSourceViaApi(cookie, created.id, {
      destinationUrl: 'http://localhost:4000/mock/destination',
    });
    expect(destinationOnly.status).toBe(200);
    const destinationUpdated = sourceResponseSchema.parse(await destinationOnly.json()).source;
    expect(destinationUpdated.name).toBe('Billing');
    expect(destinationUpdated.ingestToken).toBe(created.ingestToken);
  });

  it('blocks cross-user updates and rejects invalid patch payloads without writes', async () => {
    await insertUser('owner@example.test', 'Owner');
    await insertUser('other@example.test', 'Other');
    const ownerCookie = await loginCookie('owner@example.test');
    const otherCookie = await loginCookie('other@example.test');
    const created = await createSourceForTest(ownerCookie);

    const crossUser = await patchSourceViaApi(otherCookie, created.id, { name: 'Stolen' });
    expect(crossUser.status).toBe(404);
    expect(await crossUser.json()).toEqual(SOURCE_NOT_FOUND_BODY);

    const [unchanged] = await db.select().from(sourcesTable).where(eq(sourcesTable.id, created.id));
    expect(unchanged?.name).toBe('Payments');

    for (const invalidBody of [
      {},
      { name: '   ' },
      { destinationUrl: 'ftp://example.test/hook' },
      { ingestToken: 'attacker-controlled' },
    ]) {
      const response = await patchSourceViaApi(ownerCookie, created.id, invalidBody);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(INVALID_REQUEST_BODY);
    }

    const malformed = await app.request(`/api/v1/sources/${created.id}`, {
      method: 'PATCH',
      headers: mutationHeaders(ownerCookie),
      body: '{"name":',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual(INVALID_REQUEST_BODY);

    const oversized = await patchSourceViaApi(ownerCookie, created.id, {
      name: 'Payments',
      padding: 'x'.repeat(16 * 1024),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual(PAYLOAD_TOO_LARGE_BODY);

    const unknownSource = await patchSourceViaApi(ownerCookie, UNKNOWN_SOURCE_ID, {
      name: 'Ghost',
    });
    expect(unknownSource.status).toBe(404);
    expect(await unknownSource.json()).toEqual(SOURCE_NOT_FOUND_BODY);

    const invalidId = await patchSourceViaApi(ownerCookie, 'not-a-uuid', { name: 'Ghost' });
    expect(invalidId.status).toBe(400);
    expect(await invalidId.json()).toEqual(INVALID_SOURCE_ID_BODY);

    const [stillUnchanged] = await db
      .select()
      .from(sourcesTable)
      .where(eq(sourcesTable.id, created.id));
    expect(stillUnchanged?.name).toBe('Payments');
    expect(stillUnchanged?.destinationUrl).toBe(SOURCE_INPUT.destinationUrl);
  });
});
