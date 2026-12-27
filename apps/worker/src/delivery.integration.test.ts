import { createServer, type IncomingHttpHeaders } from 'node:http';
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
  DELIVERY_QUEUE_NAME,
  encryptSecret,
  verifyWebhookSignature,
  type DeliveryJobData,
} from '@hooklens/shared';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseEnv } from './env.js';
import {
  closeTestRedis,
  createTestRedis,
  flushTestRedis,
  getTestRedisUrl,
} from './testing/redis.js';
import { createDeliveryWorker } from './worker.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const SECRET = 'S'.repeat(43);
const MISSING_DELIVERY_ID = '00000000-0000-4000-8000-000000000000';

const env = parseEnv({
  NODE_ENV: 'test',
  WORKER_CONCURRENCY: '1',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
  DELIVERY_MAX_ATTEMPTS: '3',
  DELIVERY_BACKOFF_MS: '200',
  DELIVERY_REQUEST_TIMEOUT_MS: '150',
});

const queue = new Queue<DeliveryJobData>(DELIVERY_QUEUE_NAME, {
  connection: { url: getTestRedisUrl(), maxRetriesPerRequest: null },
});
const worker = createDeliveryWorker({ db, redis, env });

interface ReceivedRequest {
  headers: IncomingHttpHeaders;
  body: string;
}

interface ReceiverResponse {
  status: number;
  body?: string;
  headers?: Record<string, string>;
  delayMs?: number;
}

interface TestReceiver {
  url: string;
  requests: ReceivedRequest[];
  close: () => Promise<void>;
}

async function startReceiver(
  responder: (request: ReceivedRequest, index: number) => ReceiverResponse,
): Promise<TestReceiver> {
  const requests: ReceivedRequest[] = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      const request: ReceivedRequest = {
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(request);
      const result = responder(request, requests.length - 1);
      const send = (): void => {
        res.writeHead(result.status, {
          'Content-Type': 'application/json',
          ...(result.headers ?? {}),
        });
        res.end(result.body ?? '{}');
      };

      if (result.delayMs !== undefined && result.delayMs > 0) {
        setTimeout(send, result.delayMs);
      } else {
        send();
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('expected receiver to listen on a TCP port');
  }

  return {
    url: `http://127.0.0.1:${String(address.port)}/hook`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

async function seedDelivery(destinationUrl: string) {
  const [user] = await db
    .insert(usersTable)
    .values({
      email: 'worker@example.test',
      name: 'Worker Test',
      passwordHash: 'not-a-real-password-hash',
    })
    .returning({ id: usersTable.id });
  if (user === undefined) throw new Error('expected user row');

  const rawBody = '{"id":"evt_1","type":"invoice.paid","amount":4200}';

  const [source] = await db
    .insert(sourcesTable)
    .values({
      userId: user.id,
      name: 'Payments',
      ingestToken: 'worker-ingest-token',
      signingSecretCiphertext: encryptSecret(SECRET, ENCRYPTION_KEY),
      destinationUrl,
    })
    .returning({ id: sourcesTable.id });
  if (source === undefined) throw new Error('expected source row');

  const [event] = await db
    .insert(eventsTable)
    .values({
      sourceId: source.id,
      eventType: 'invoice.paid',
      idempotencyKey: null,
      headers: { 'content-type': 'application/json' },
      payload: { id: 'evt_1', type: 'invoice.paid', amount: 4200 },
      rawBody,
      sizeBytes: Buffer.byteLength(rawBody, 'utf8'),
    })
    .returning({ id: eventsTable.id });
  if (event === undefined) throw new Error('expected event row');

  const [delivery] = await db
    .insert(deliveriesTable)
    .values({ eventId: event.id, destinationUrl, maxAttempts: 3 })
    .returning({ id: deliveriesTable.id });
  if (delivery === undefined) throw new Error('expected delivery row');

  return { rawBody, eventId: event.id, deliveryId: delivery.id };
}

async function enqueueDeliveryJob(
  deliveryId: string,
  attempts: number,
  backoffMs = 200,
): Promise<void> {
  await queue.add(
    DELIVERY_JOB_NAME,
    { deliveryId },
    { jobId: deliveryId, attempts, backoff: { type: 'exponential', delay: backoffMs } },
  );
}

async function waitForDeliveryStatus(deliveryId: string, status: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const [row] = await db
        .select()
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, deliveryId));
      expect(row?.status).toBe(status);
    },
    { timeout: 8000, interval: 25 },
  );
}

async function waitForJobState(jobId: string, state: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const job = await queue.getJob(jobId);
      expect(await job?.getState()).toBe(state);
    },
    { timeout: 5000, interval: 25 },
  );
}

async function attemptsFor(deliveryId: string) {
  const rows = await db
    .select()
    .from(deliveryAttemptsTable)
    .where(eq(deliveryAttemptsTable.deliveryId, deliveryId));

  return [...rows].sort((left, right) => left.attemptNumber - right.attemptNumber);
}

beforeEach(async () => {
  await truncateAllTables(db);
  await flushTestRedis(redis);
});

afterAll(async () => {
  await worker.close();
  await queue.close();
  await closeTestRedis(redis);
  await client.end();
});

describe('delivery worker', () => {
  it('forwards a signed raw body and marks the delivery delivered on 2xx', async () => {
    const receiver = await startReceiver(() => ({ status: 200, body: '{"received":true}' }));

    try {
      const seeded = await seedDelivery(receiver.url);
      await enqueueDeliveryJob(seeded.deliveryId, 3);
      await waitForDeliveryStatus(seeded.deliveryId, 'delivered');
      await waitForJobState(seeded.deliveryId, 'completed');

      expect(receiver.requests).toHaveLength(1);
      const request = receiver.requests[0];
      if (request === undefined) throw new Error('expected one received request');

      expect(request.body).toBe(seeded.rawBody);
      expect(request.headers['content-type']).toBe('application/json');
      expect(request.headers['x-hooklens-event-id']).toBe(seeded.eventId);
      expect(request.headers['x-hooklens-delivery-id']).toBe(seeded.deliveryId);
      expect(request.headers['x-hooklens-attempt']).toBe('1');

      const signature = request.headers['x-hooklens-signature'];
      expect(typeof signature).toBe('string');
      if (typeof signature !== 'string') throw new Error('expected signature header');
      expect(
        verifyWebhookSignature({ secret: SECRET, rawBody: seeded.rawBody, header: signature }).ok,
      ).toBe(true);

      const attempts = await attemptsFor(seeded.deliveryId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({
        attemptNumber: 1,
        statusCode: 200,
        error: null,
        responseSnippet: '{"received":true}',
      });
      expect(attempts[0]?.durationMs).toEqual(expect.any(Number));
      expect(attempts[0]?.completedAt).toBeInstanceOf(Date);

      const [delivery] = await db
        .select()
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, seeded.deliveryId));
      expect(delivery).toMatchObject({
        status: 'delivered',
        attemptCount: 1,
        lastError: null,
        nextAttemptAt: null,
      });
    } finally {
      await receiver.close();
    }
  });

  it('retries failed attempts and delivers when a later attempt succeeds', async () => {
    const receiver = await startReceiver((_request, index) =>
      index < 2
        ? { status: 500, body: '{"error":"down"}' }
        : { status: 200, body: '{"received":true}' },
    );

    try {
      const seeded = await seedDelivery(receiver.url);
      await enqueueDeliveryJob(seeded.deliveryId, 3);
      await waitForDeliveryStatus(seeded.deliveryId, 'delivered');
      await waitForJobState(seeded.deliveryId, 'completed');

      expect(receiver.requests).toHaveLength(3);
      expect(receiver.requests.map((request) => request.headers['x-hooklens-attempt'])).toEqual([
        '1',
        '2',
        '3',
      ]);

      const attempts = await attemptsFor(seeded.deliveryId);
      expect(attempts.map((attempt) => attempt.attemptNumber)).toEqual([1, 2, 3]);
      expect(attempts.map((attempt) => attempt.statusCode)).toEqual([500, 500, 200]);
      expect(attempts.map((attempt) => attempt.error)).toEqual(['HTTP 500', 'HTTP 500', null]);

      const [delivery] = await db
        .select()
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, seeded.deliveryId));
      expect(delivery).toMatchObject({
        status: 'delivered',
        attemptCount: 3,
        lastError: null,
        nextAttemptAt: null,
      });
    } finally {
      await receiver.close();
    }
  });

  it('marks the delivery failed and stops after max attempts', async () => {
    const receiver = await startReceiver(() => ({ status: 500, body: '{"error":"down"}' }));

    try {
      const seeded = await seedDelivery(receiver.url);
      await enqueueDeliveryJob(seeded.deliveryId, 2);
      await waitForDeliveryStatus(seeded.deliveryId, 'failed');
      await waitForJobState(seeded.deliveryId, 'failed');

      expect(receiver.requests).toHaveLength(2);
      const attempts = await attemptsFor(seeded.deliveryId);
      expect(attempts.map((attempt) => attempt.statusCode)).toEqual([500, 500]);
      expect(attempts.map((attempt) => attempt.error)).toEqual(['HTTP 500', 'HTTP 500']);

      const [delivery] = await db
        .select()
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, seeded.deliveryId));
      expect(delivery).toMatchObject({
        status: 'failed',
        attemptCount: 2,
        lastError: 'HTTP 500',
        nextAttemptAt: null,
      });
    } finally {
      await receiver.close();
    }
  });

  it('records a timeout as a failed attempt', async () => {
    const receiver = await startReceiver(() => ({
      status: 200,
      body: '{"too":"late"}',
      delayMs: 500,
    }));

    try {
      const seeded = await seedDelivery(receiver.url);
      await enqueueDeliveryJob(seeded.deliveryId, 1);
      await waitForDeliveryStatus(seeded.deliveryId, 'failed');
      await waitForJobState(seeded.deliveryId, 'failed');

      const attempts = await attemptsFor(seeded.deliveryId);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.statusCode).toBeNull();
      expect(attempts[0]?.error).toMatch(/Timeout/i);

      const [delivery] = await db
        .select()
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, seeded.deliveryId));
      expect(delivery?.lastError).toMatch(/Timeout/i);
      expect(delivery?.attemptCount).toBe(1);
      expect(delivery?.status).toBe('failed');
    } finally {
      await receiver.close();
    }
  });

  it('marks the delivery retrying with nextAttemptAt between attempts', async () => {
    const receiver = await startReceiver((_request, index) =>
      index === 0
        ? { status: 500, body: '{"error":"down"}' }
        : { status: 200, body: '{"received":true}' },
    );

    try {
      const seeded = await seedDelivery(receiver.url);
      await enqueueDeliveryJob(seeded.deliveryId, 2, 300);

      await vi.waitFor(
        async () => {
          const [delivery] = await db
            .select()
            .from(deliveriesTable)
            .where(eq(deliveriesTable.id, seeded.deliveryId));
          expect(delivery?.status).toBe('retrying');
          expect(delivery?.attemptCount).toBe(1);
          expect(delivery?.lastError).toBe('HTTP 500');
          expect(delivery?.nextAttemptAt).toBeInstanceOf(Date);
          expect((delivery?.nextAttemptAt?.getTime() ?? 0) > Date.now()).toBe(true);
        },
        { timeout: 3000, interval: 10 },
      );

      await waitForDeliveryStatus(seeded.deliveryId, 'delivered');
      await waitForJobState(seeded.deliveryId, 'completed');
    } finally {
      await receiver.close();
    }
  });

  it('truncates large destination responses to the snippet cap', async () => {
    const receiver = await startReceiver(() => ({ status: 200, body: 'x'.repeat(5000) }));

    try {
      const seeded = await seedDelivery(receiver.url);
      await enqueueDeliveryJob(seeded.deliveryId, 1);
      await waitForDeliveryStatus(seeded.deliveryId, 'delivered');
      await waitForJobState(seeded.deliveryId, 'completed');

      const attempts = await attemptsFor(seeded.deliveryId);
      expect(attempts[0]?.responseSnippet).toBe('x'.repeat(500));
      expect(attempts[0]?.responseSnippet).toHaveLength(500);
    } finally {
      await receiver.close();
    }
  });

  it('does not follow destination redirects', async () => {
    const receiver = await startReceiver(() => ({
      status: 302,
      headers: { Location: 'http://127.0.0.1:1/never' },
    }));

    try {
      const seeded = await seedDelivery(receiver.url);
      await enqueueDeliveryJob(seeded.deliveryId, 1);
      await waitForDeliveryStatus(seeded.deliveryId, 'failed');
      await waitForJobState(seeded.deliveryId, 'failed');

      expect(receiver.requests).toHaveLength(1);
      const attempts = await attemptsFor(seeded.deliveryId);
      expect(attempts[0]).toMatchObject({ statusCode: 302, error: 'HTTP 302' });
      const [delivery] = await db
        .select()
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, seeded.deliveryId));
      expect(delivery?.lastError).toBe('HTTP 302');
    } finally {
      await receiver.close();
    }
  });

  it('treats a job without attempts as a single attempt (BullMQ is source of truth)', async () => {
    const receiver = await startReceiver(() => ({ status: 500, body: '{"error":"down"}' }));

    try {
      const seeded = await seedDelivery(receiver.url);
      await queue.add(
        DELIVERY_JOB_NAME,
        { deliveryId: seeded.deliveryId },
        { jobId: seeded.deliveryId },
      );
      await waitForDeliveryStatus(seeded.deliveryId, 'failed');
      await waitForJobState(seeded.deliveryId, 'failed');

      expect(receiver.requests).toHaveLength(1);
      const [delivery] = await db
        .select()
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, seeded.deliveryId));
      expect(delivery).toMatchObject({ status: 'failed', attemptCount: 1, nextAttemptAt: null });
    } finally {
      await receiver.close();
    }
  });

  it('marks a missing delivery as an unrecoverable failure without retrying', async () => {
    await enqueueDeliveryJob(MISSING_DELIVERY_ID, 3);

    await vi.waitFor(
      async () => {
        const job = await queue.getJob(MISSING_DELIVERY_ID);
        expect(await job?.getState()).toBe('failed');
      },
      { timeout: 5000, interval: 25 },
    );

    const job = await queue.getJob(MISSING_DELIVERY_ID);
    expect(job?.attemptsMade).toBe(1);
    expect(await db.select().from(deliveryAttemptsTable)).toHaveLength(0);
  });
});
