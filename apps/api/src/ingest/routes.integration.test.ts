import { deliveriesTable, eventsTable, sourcesTable, usersTable } from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import { DELIVERY_JOB_NAME, encryptSecret, signRawBodyHeader } from '@hooklens/shared';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../app.js';
import { createRealTimeHub } from '../stream/service.js';
import { parseEnv } from '../env.js';
import { createDeliveryQueue, type DeliveryQueue } from '../queue.js';
import { createRedis } from '../redis.js';
import { INTERNAL_ERROR_BODY } from '../security.js';
import {
  closeTestRedis,
  createTestRedis,
  flushTestRedis,
  getTestRedisUrl,
} from '../testing/redis.js';
import {
  INGEST_BODY_LIMIT_BYTES,
  INVALID_REQUEST,
  INVALID_SIGNATURE,
  PAYLOAD_TOO_LARGE_BODY,
  RATE_LIMITED_BODY,
} from './routes.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const deliveryQueue = createDeliveryQueue(getTestRedisUrl());
const WEB_ORIGIN = 'http://localhost:3000';
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const SECRET = 'S'.repeat(43);
const INGEST_TOKEN = 'T'.repeat(32);
const DESTINATION_URL = 'http://localhost:4000/mock/destination?fail=2';
const DEFAULT_BODY = '{"id":"evt_1","type":"invoice.paid","amount":4200}';

const baseEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  WEB_ORIGIN,
  SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
};
const env = parseEnv(baseEnv);
const app = createApp({ realtimeHub: createRealTimeHub(), db, redis, deliveryQueue, env });

const limitedEnv = parseEnv({
  ...baseEnv,
  INGEST_RATE_LIMIT_MAX: '2',
  INGEST_RATE_LIMIT_WINDOW_SECONDS: '3600',
});
const limitedApp = createApp({
  realtimeHub: createRealTimeHub(),
  db,
  redis,
  deliveryQueue,
  env: limitedEnv,
});

const acceptedResponseSchema = z.object({ eventId: z.uuid(), deliveryId: z.uuid() });
const duplicateResponseSchema = z.object({ eventId: z.uuid(), duplicate: z.literal(true) });
const storedHeadersSchema = z.record(z.string(), z.string());

async function seedSource(): Promise<void> {
  const [user] = await db
    .insert(usersTable)
    .values({
      email: 'owner@example.test',
      name: 'Owner',
      passwordHash: 'not-a-real-password-hash',
    })
    .returning({ id: usersTable.id });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }

  await db.insert(sourcesTable).values({
    userId: user.id,
    name: 'Payments',
    ingestToken: INGEST_TOKEN,
    signingSecretCiphertext: encryptSecret(SECRET, ENCRYPTION_KEY),
    destinationUrl: DESTINATION_URL,
  });
}

interface IngestRequestOptions {
  token?: string;
  rawBody?: string;
  secret?: string;
  signature?: string | null;
  timestampSeconds?: number;
  headers?: Record<string, string>;
}

async function ingestRequest(
  options: IngestRequestOptions = {},
  target: typeof app = app,
): Promise<Response> {
  const rawBody = options.rawBody ?? DEFAULT_BODY;
  const headers = new Headers({ 'Content-Type': 'application/json' });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value);
  }

  if (options.signature !== null) {
    const signingInput = { secret: options.secret ?? SECRET, rawBody };
    const signature =
      options.signature ??
      (options.timestampSeconds === undefined
        ? signRawBodyHeader(signingInput)
        : signRawBodyHeader({ ...signingInput, timestampSeconds: options.timestampSeconds }));
    headers.set('X-Hooklens-Signature', signature);
  }

  return target.request(`/ingest/${options.token ?? INGEST_TOKEN}`, {
    method: 'POST',
    headers,
    body: rawBody,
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

describe('POST /ingest/:ingestToken', () => {
  it('accepts a signed event without session cookie or Origin and stores event + pending delivery', async () => {
    await seedSource();
    const rawBody = '{"id":"evt_1","type":"invoice.paid","note":"Zoë"}';

    const response = await ingestRequest({
      rawBody,
      headers: {
        'X-Hooklens-Event': '  payment.captured  ',
        'Idempotency-Key': '  idem-1  ',
        'X-Custom-Header': 'kept',
      },
    });

    expect(response.status).toBe(202);
    const accepted = acceptedResponseSchema.parse(await response.json());

    const events = await db.select().from(eventsTable);
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event).toMatchObject({
      id: accepted.eventId,
      eventType: 'payment.captured',
      idempotencyKey: 'idem-1',
      rawBody,
      payload: { id: 'evt_1', type: 'invoice.paid', note: 'Zoë' },
      sizeBytes: Buffer.byteLength(rawBody, 'utf8'),
    });
    const storedHeaders = storedHeadersSchema.parse(event?.headers);
    expect(storedHeaders).toMatchObject({
      'content-type': 'application/json',
      'x-hooklens-event': 'payment.captured',
      'idempotency-key': 'idem-1',
      'x-custom-header': 'kept',
    });
    expect(storedHeaders['x-hooklens-signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    const deliveries = await db.select().from(deliveriesTable);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      id: accepted.deliveryId,
      eventId: accepted.eventId,
      destinationUrl: DESTINATION_URL,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 4,
    });
  });

  it('returns 200 with the existing event for a duplicate Idempotency-Key', async () => {
    await seedSource();
    const first = await ingestRequest({ headers: { 'Idempotency-Key': 'idem-1' } });
    expect(first.status).toBe(202);
    const firstBody = acceptedResponseSchema.parse(await first.json());

    const duplicate = await ingestRequest({
      rawBody: '{"id":"evt_2","type":"invoice.paid"}',
      headers: { 'Idempotency-Key': '  idem-1  ' },
    });

    expect(duplicate.status).toBe(200);
    expect(duplicateResponseSchema.parse(await duplicate.json())).toEqual({
      eventId: firstBody.eventId,
      duplicate: true,
    });
    expect(await db.select().from(eventsTable)).toHaveLength(1);
    expect(await db.select().from(deliveriesTable)).toHaveLength(1);
    const [stored] = await db.select().from(eventsTable);
    expect(stored?.rawBody).toBe(DEFAULT_BODY);
  });

  it('accepts repeated events when Idempotency-Key is missing, empty, or whitespace-only', async () => {
    await seedSource();

    const responses = await Promise.all([
      ingestRequest(),
      ingestRequest({ headers: { 'Idempotency-Key': '' } }),
      ingestRequest({ headers: { 'Idempotency-Key': '   ' } }),
    ]);

    const ids = new Set<string>();
    const deliveryIds = new Set<string>();
    for (const response of responses) {
      expect(response.status).toBe(202);
      const body = acceptedResponseSchema.parse(await response.json());
      ids.add(body.eventId);
      deliveryIds.add(body.deliveryId);
    }
    expect(ids.size).toBe(3);
    expect(deliveryIds.size).toBe(3);
    expect(await db.select().from(eventsTable)).toHaveLength(3);
    expect(await db.select().from(deliveriesTable)).toHaveLength(3);
    expect(await deliveryQueue.getJobs(['waiting'])).toHaveLength(3);
  });

  it('rejects missing, malformed, wrong-secret, tampered, and expired signatures with the same 401', async () => {
    await seedSource();
    const nowSeconds = Math.floor(Date.now() / 1000);
    const validSignature = signRawBodyHeader({ secret: SECRET, rawBody: DEFAULT_BODY });

    const invalidRequests: IngestRequestOptions[] = [
      { signature: null },
      { signature: 'not-a-signature' },
      { secret: 'W'.repeat(43) },
      { rawBody: '{"id":"tampered"}', signature: validSignature },
      { timestampSeconds: nowSeconds - 301 },
      { token: 'X'.repeat(32) },
    ];

    for (const options of invalidRequests) {
      const response = await ingestRequest(options);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(INVALID_SIGNATURE);
    }

    expect(await db.select().from(eventsTable)).toHaveLength(0);
    expect(await db.select().from(deliveriesTable)).toHaveLength(0);
  });

  it('verifies the signature before parsing JSON', async () => {
    await seedSource();
    const invalidJson = '{"id":';

    const validSignature = await ingestRequest({ rawBody: invalidJson });
    expect(validSignature.status).toBe(400);
    expect(await validSignature.json()).toEqual(INVALID_REQUEST);

    const invalidSignature = await ingestRequest({
      rawBody: invalidJson,
      signature: 'not-a-signature',
    });
    expect(invalidSignature.status).toBe(401);
    expect(await invalidSignature.json()).toEqual(INVALID_SIGNATURE);

    expect(await db.select().from(eventsTable)).toHaveLength(0);
    expect(await db.select().from(deliveriesTable)).toHaveLength(0);
  });

  it('rejects bodies over 256 KiB with 413 before verification or parsing', async () => {
    await seedSource();
    const oversized = `{"data":"${'x'.repeat(INGEST_BODY_LIMIT_BYTES)}"}`;

    const response = await ingestRequest({ rawBody: oversized, signature: null });

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual(PAYLOAD_TOO_LARGE_BODY);
    expect(await db.select().from(eventsTable)).toHaveLength(0);
    expect(await db.select().from(deliveriesTable)).toHaveLength(0);
  });

  it('derives eventType from header, payload.type, or "unknown"', async () => {
    await seedSource();

    const headerWins = await ingestRequest({
      rawBody: '{"type":"inner.event"}',
      headers: { 'X-Hooklens-Event': '  header.event  ' },
    });
    const payloadFallback = await ingestRequest({
      rawBody: '{"type":"  payment.succeeded  "}',
    });
    const unknownFallback = await ingestRequest({ rawBody: '[1,2,3]' });

    const bodies = await Promise.all(
      [headerWins, payloadFallback, unknownFallback].map(async (response) => {
        expect(response.status).toBe(202);
        return acceptedResponseSchema.parse(await response.json());
      }),
    );

    const rows = await db
      .select({ id: eventsTable.id, eventType: eventsTable.eventType })
      .from(eventsTable);
    const eventTypes = new Map(rows.map((row) => [row.id, row.eventType]));
    expect(eventTypes.get(bodies[0]?.eventId ?? '')).toBe('header.event');
    expect(eventTypes.get(bodies[1]?.eventId ?? '')).toBe('payment.succeeded');
    expect(eventTypes.get(bodies[2]?.eventId ?? '')).toBe('unknown');
  });

  it('returns 429 with Retry-After after exceeding the per-source rate limit', async () => {
    await seedSource();

    const first = await ingestRequest({}, limitedApp);
    const second = await ingestRequest({}, limitedApp);
    const third = await ingestRequest({}, limitedApp);

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual(RATE_LIMITED_BODY);

    const retryAfter = third.headers.get('retry-after');
    expect(retryAfter).toMatch(/^\d+$/);
    const retryAfterSeconds = Number(retryAfter);
    expect(retryAfterSeconds).toBeGreaterThan(0);
    expect(retryAfterSeconds).toBeLessThanOrEqual(3600);

    expect(await db.select().from(eventsTable)).toHaveLength(2);
    expect(await db.select().from(deliveriesTable)).toHaveLength(2);
  });

  it('does not consume quota for unsigned or invalidly signed requests', async () => {
    await seedSource();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const invalid = await ingestRequest({ signature: null }, limitedApp);
      expect(invalid.status).toBe(401);
    }

    const firstValid = await ingestRequest({}, limitedApp);
    const secondValid = await ingestRequest({}, limitedApp);
    const limited = await ingestRequest({}, limitedApp);

    expect(firstValid.status).toBe(202);
    expect(secondValid.status).toBe(202);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual(RATE_LIMITED_BODY);
  });

  it('enqueues one BullMQ job with jobId = deliveryId for a new event', async () => {
    await seedSource();

    const response = await ingestRequest();
    expect(response.status).toBe(202);
    const body = acceptedResponseSchema.parse(await response.json());

    const job = await deliveryQueue.getJob(body.deliveryId);
    expect(job).toBeDefined();
    expect(job?.id).toBe(body.deliveryId);
    expect(job?.name).toBe(DELIVERY_JOB_NAME);
    expect(job?.data).toEqual({ deliveryId: body.deliveryId });

    const waiting = await deliveryQueue.getJobs(['waiting']);
    expect(waiting.map((queuedJob) => queuedJob.id)).toEqual([body.deliveryId]);
  });

  it('does not enqueue a second job for a duplicate idempotency key', async () => {
    await seedSource();

    const first = await ingestRequest({ headers: { 'Idempotency-Key': 'queue-key-1' } });
    expect(first.status).toBe(202);
    const firstBody = acceptedResponseSchema.parse(await first.json());

    const duplicate = await ingestRequest({ headers: { 'Idempotency-Key': 'queue-key-1' } });
    expect(duplicate.status).toBe(200);
    expect(duplicateResponseSchema.parse(await duplicate.json())).toEqual({
      eventId: firstBody.eventId,
      duplicate: true,
    });

    const waiting = await deliveryQueue.getJobs(['waiting']);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.id).toBe(firstBody.deliveryId);
  });

  it('does not enqueue jobs for invalid signatures or rate-limited requests', async () => {
    await seedSource();

    const invalid = await ingestRequest({ signature: null }, limitedApp);
    expect(invalid.status).toBe(401);
    expect(await deliveryQueue.getJobs(['waiting'])).toHaveLength(0);

    const first = await ingestRequest({}, limitedApp);
    const second = await ingestRequest({}, limitedApp);
    const limited = await ingestRequest({}, limitedApp);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(limited.status).toBe(429);
    expect(await deliveryQueue.getJobs(['waiting'])).toHaveLength(2);
  });

  it('propagates enqueue failures as generic 500 (event + delivery already committed)', async () => {
    await seedSource();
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
      const response = await ingestRequest({}, failingApp);

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_ERROR_BODY);
      expect(await db.select().from(eventsTable)).toHaveLength(1);
      expect(await db.select().from(deliveriesTable)).toHaveLength(1);
      expect(await deliveryQueue.getJobs(['waiting'])).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('fails closed with a prompt 500 when Redis is unavailable', async () => {
    await seedSource();
    const unavailableRedis = createRedis('redis://127.0.0.1:6399/0');
    unavailableRedis.on('error', () => undefined);
    const unavailableApp = createApp({
      realtimeHub: createRealTimeHub(),
      db,
      redis: unavailableRedis,
      deliveryQueue,
      env,
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const startedAt = Date.now();
      const response = await ingestRequest({}, unavailableApp);

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_ERROR_BODY);
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(await db.select().from(eventsTable)).toHaveLength(0);
      expect(await db.select().from(deliveriesTable)).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
      unavailableRedis.disconnect();
    }
  });
});
