import { createTestDb, getTestDatabaseUrl } from '@hooklens/db/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createRealTimeHub } from '../stream/service.js';
import { parseEnv } from '../env.js';
import { createDeliveryQueue } from '../queue.js';
import { NOT_FOUND_BODY } from '../security.js';
import { closeTestRedis, createTestRedis, getTestRedisUrl } from '../testing/redis.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const deliveryQueue = createDeliveryQueue(getTestRedisUrl());
const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  WEB_ORIGIN: 'http://localhost:3000',
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
});
const app = createApp({ realtimeHub: createRealTimeHub(), db, redis, deliveryQueue, env });

afterAll(async () => {
  await deliveryQueue.close();
  await closeTestRedis(redis);
  await client.end();
});

describe('mock destination mounting', () => {
  it('serves POST /mock/destination without cookie or Origin (outside /api/v1)', async () => {
    const response = await app.request('/mock/destination?fail=0', { method: 'POST' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
  });

  it('is not mounted under /api/v1', async () => {
    const response = await app.request('/api/v1/mock/destination?fail=0', {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000' },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND_BODY);
  });
});
