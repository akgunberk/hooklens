import { createTestDb, getTestDatabaseUrl } from '@hooklens/db/testing';
import { UnrecoverableError } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { createDeliveryProcessor } from './delivery.js';
import { parseEnv } from './env.js';

const { db, client } = createTestDb();
// Never connects: these cases are rejected before anything is published.
const redis = new Redis({ lazyConnect: true });
const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: 'redis://localhost:6379/1',
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
});

afterAll(async () => {
  await client.end();
});

describe('createDeliveryProcessor', () => {
  it('rejects invalid job data as unrecoverable before touching the database', async () => {
    const processDelivery = createDeliveryProcessor({ db, redis, env });

    await expect(
      processDelivery({
        data: { deliveryId: 'not-a-uuid' },
        attemptsMade: 0,
        opts: { attempts: 3 },
      }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('rejects malformed job data shapes as unrecoverable', async () => {
    const processDelivery = createDeliveryProcessor({ db, redis, env });

    await expect(
      processDelivery({ data: null, attemptsMade: 0, opts: { attempts: 1 } }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
