import { eventsTable, sourcesTable, usersTable } from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import {
  encryptSecret,
  REALTIME_CHANNEL,
  realtimeMessageSchema,
  signRawBodyHeader,
} from '@hooklens/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../app.js';
import { parseEnv } from '../env.js';
import { createRealTimeHub } from '../stream/service.js';
import {
  closeTestRedis,
  createTestRedis,
  flushTestRedis,
  getTestRedisUrl,
} from '../testing/redis.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const subscriber = createTestRedis();
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const SECRET = 'S'.repeat(43);
const INGEST_TOKEN = 'T'.repeat(32);
const RAW_BODY = '{"id":"evt_1","type":"invoice.paid"}';
const END_MARKER = 'end-of-test';

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  SECRETS_ENCRYPTION_KEY: ENCRYPTION_KEY.toString('base64'),
});
const deliveryQueue = { add: () => Promise.resolve(undefined) };
const app = createApp({ db, redis, realtimeHub: createRealTimeHub(), deliveryQueue, env });

const acceptedSchema = z.object({ eventId: z.uuid(), deliveryId: z.uuid() });
let received: string[] = [];

async function seedSource(): Promise<string> {
  const [user] = await db
    .insert(usersTable)
    .values({ email: 'owner@example.test', name: 'Owner', passwordHash: 'not-a-real-hash' })
    .returning({ id: usersTable.id });
  if (user === undefined) throw new Error('expected user insert to return a row');

  const [source] = await db
    .insert(sourcesTable)
    .values({
      userId: user.id,
      name: 'Payments',
      ingestToken: INGEST_TOKEN,
      signingSecretCiphertext: encryptSecret(SECRET, ENCRYPTION_KEY),
      destinationUrl: 'http://localhost:4000/mock/destination',
    })
    .returning({ id: sourcesTable.id });
  if (source === undefined) throw new Error('expected source insert to return a row');

  return source.id;
}

async function ingest(headers: Record<string, string> = {}): Promise<Response> {
  return app.request(`/ingest/${INGEST_TOKEN}`, {
    method: 'POST',
    headers: {
      'X-Hooklens-Signature': signRawBodyHeader({ secret: SECRET, rawBody: RAW_BODY }),
      ...headers,
    },
    body: RAW_BODY,
  });
}

/** Redis delivers in publish order, so once the marker arrives nothing earlier is pending. */
async function publishedMessages(): Promise<unknown[]> {
  await redis.publish(REALTIME_CHANNEL, END_MARKER);
  await vi.waitFor(() => {
    expect(received).toContain(END_MARKER);
  });
  return received.filter((raw) => raw !== END_MARKER).map((raw): unknown => JSON.parse(raw));
}

beforeAll(async () => {
  subscriber.on('message', (_channel, raw) => received.push(raw));
  await subscriber.subscribe(REALTIME_CHANNEL);
});

beforeEach(async () => {
  await truncateAllTables(db);
  await flushTestRedis(redis);
  received = [];
});

afterAll(async () => {
  await closeTestRedis(subscriber);
  await closeTestRedis(redis);
  await client.end();
});

describe('ingest realtime publishing', () => {
  it('publishes one event.created for an accepted webhook', async () => {
    const sourceId = await seedSource();

    const response = await ingest();
    const { eventId, deliveryId } = acceptedSchema.parse(await response.json());
    const messages = await publishedMessages();

    expect(messages).toHaveLength(1);
    expect(realtimeMessageSchema.parse(messages[0])).toMatchObject({
      type: 'event.created',
      sourceId,
      eventId,
      deliveryId,
      eventType: 'invoice.paid',
      status: 'pending',
      sizeBytes: Buffer.byteLength(RAW_BODY),
    });
  });

  it('publishes nothing extra for a duplicate', async () => {
    await seedSource();

    await ingest({ 'Idempotency-Key': 'evt_1' });
    const duplicate = await ingest({ 'Idempotency-Key': 'evt_1' });

    expect(duplicate.status).toBe(200);
    expect(await publishedMessages()).toHaveLength(1);
  });

  it('still accepts the webhook when publishing fails', async () => {
    await seedSource();
    const publish = vi.spyOn(redis, 'publish').mockRejectedValueOnce(new Error('publish failed'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await ingest();

      expect(publish).toHaveBeenCalled();
      expect(response.status).toBe(202);
      expect(await db.select().from(eventsTable)).toHaveLength(1);
    } finally {
      publish.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
