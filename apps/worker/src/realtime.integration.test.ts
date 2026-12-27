import { deliveriesTable, eventsTable, sourcesTable, usersTable } from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import { encryptSecret, REALTIME_CHANNEL, realtimeMessageSchema } from '@hooklens/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeliveryProcessor } from './delivery.js';
import { parseEnv } from './env.js';
import { closeTestRedis, createTestRedis, getTestRedisUrl } from './testing/redis.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const subscriber = createTestRedis();
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const END_MARKER = 'end-of-test';

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
});
let received: string[] = [];

async function seedDelivery() {
  const [user] = await db
    .insert(usersTable)
    .values({ email: 'worker@example.test', name: 'Worker', passwordHash: 'not-a-real-hash' })
    .returning({ id: usersTable.id });
  if (user === undefined) throw new Error('expected user row');

  const [source] = await db
    .insert(sourcesTable)
    .values({
      userId: user.id,
      name: 'Payments',
      ingestToken: 'realtime-ingest-token',
      signingSecretCiphertext: encryptSecret('S'.repeat(43), ENCRYPTION_KEY),
      destinationUrl: 'http://destination.test/hook',
    })
    .returning({ id: sourcesTable.id });
  if (source === undefined) throw new Error('expected source row');

  const [event] = await db
    .insert(eventsTable)
    .values({
      sourceId: source.id,
      eventType: 'invoice.paid',
      rawBody: '{}',
      headers: {},
      payload: {},
      sizeBytes: 2,
    })
    .returning({ id: eventsTable.id });
  if (event === undefined) throw new Error('expected event row');

  const [delivery] = await db
    .insert(deliveriesTable)
    .values({ eventId: event.id, destinationUrl: 'http://destination.test/hook' })
    .returning({ id: deliveriesTable.id });
  if (delivery === undefined) throw new Error('expected delivery row');

  return { sourceId: source.id, eventId: event.id, deliveryId: delivery.id };
}

/** Runs one attempt against a destination that answers with `status`. */
function attempt(deliveryId: string, status: number, attempts: number): Promise<void> {
  const fetchImpl = () => Promise.resolve(new Response('{}', { status }));
  const processDelivery = createDeliveryProcessor({ db, redis, env, fetchImpl });
  return processDelivery({ data: { deliveryId }, attemptsMade: 0, opts: { attempts } });
}

async function publishedMessages() {
  await redis.publish(REALTIME_CHANNEL, END_MARKER);
  await vi.waitFor(() => {
    expect(received).toContain(END_MARKER);
  });
  return received
    .filter((raw) => raw !== END_MARKER)
    .map((raw) => realtimeMessageSchema.parse(JSON.parse(raw)));
}

beforeAll(async () => {
  subscriber.on('message', (_channel, raw) => received.push(raw));
  await subscriber.subscribe(REALTIME_CHANNEL);
});

beforeEach(async () => {
  await truncateAllTables(db);
  received = [];
});

afterAll(async () => {
  await closeTestRedis(subscriber);
  await closeTestRedis(redis);
  await client.end();
});

describe('worker realtime publishing', () => {
  it.each([
    { status: 200, attempts: 3, outcome: 'delivered' },
    { status: 500, attempts: 3, outcome: 'retrying' },
    { status: 500, attempts: 1, outcome: 'failed' },
  ])('publishes delivering then $outcome', async ({ status, attempts, outcome }) => {
    const ids = await seedDelivery();

    await attempt(ids.deliveryId, status, attempts).catch(() => undefined);
    const messages = await publishedMessages();

    expect(messages).toMatchObject([
      { type: 'delivery.updated', ...ids, status: 'delivering', attemptCount: 1 },
      { type: 'delivery.updated', ...ids, status: outcome, attemptCount: 1 },
    ]);
  });

  it('still records the delivery when publishing fails', async () => {
    const { deliveryId } = await seedDelivery();
    const publish = vi.spyOn(redis, 'publish').mockRejectedValue(new Error('publish failed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await attempt(deliveryId, 200, 3);

      expect(publish).toHaveBeenCalled();
      const [row] = await db
        .select({ status: deliveriesTable.status })
        .from(deliveriesTable)
        .where(eq(deliveriesTable.id, deliveryId));
      expect(row?.status).toBe('delivered');
    } finally {
      publish.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
