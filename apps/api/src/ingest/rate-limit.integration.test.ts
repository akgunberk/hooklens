import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestRedis, createTestRedis, flushTestRedis } from '../testing/redis.js';
import { checkIngestRateLimit } from './rate-limit.js';

const redis = createTestRedis();
const SOURCE_A = 'source-a';
const SOURCE_B = 'source-b';
const LIMIT = { max: 3, windowSeconds: 60 };

beforeEach(async () => {
  await flushTestRedis(redis);
});

afterAll(async () => {
  await closeTestRedis(redis);
});

describe('checkIngestRateLimit', () => {
  it('allows up to max requests per window with decreasing remaining counts', async () => {
    await expect(checkIngestRateLimit(redis, SOURCE_A, LIMIT, 120)).resolves.toEqual({
      allowed: true,
      remaining: 2,
    });
    await expect(checkIngestRateLimit(redis, SOURCE_A, LIMIT, 121)).resolves.toEqual({
      allowed: true,
      remaining: 1,
    });
    await expect(checkIngestRateLimit(redis, SOURCE_A, LIMIT, 122)).resolves.toEqual({
      allowed: true,
      remaining: 0,
    });
  });

  it('denies requests above the limit and reports seconds until the window resets', async () => {
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 120);
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 121);
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 122);

    await expect(checkIngestRateLimit(redis, SOURCE_A, LIMIT, 123)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 57,
    });
    await expect(checkIngestRateLimit(redis, SOURCE_A, LIMIT, 130)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 50,
    });
  });

  it('resets in the next window bucket', async () => {
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 120);
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 121);
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 122);
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 179);

    await expect(checkIngestRateLimit(redis, SOURCE_A, LIMIT, 180)).resolves.toEqual({
      allowed: true,
      remaining: 2,
    });
  });

  it('sets a TTL when the bucket key is created', async () => {
    await checkIngestRateLimit(redis, SOURCE_A, LIMIT, 120);

    const keys = await redis.keys('rateLimit:ingest:*');
    expect(keys).toHaveLength(1);
    const ttlMs = await redis.pttl(keys[0] ?? '');
    expect(ttlMs).toBeGreaterThan(0);
    expect(ttlMs).toBeLessThanOrEqual(60_000);
  });

  it('tracks each source independently', async () => {
    const single = { max: 1, windowSeconds: 60 };
    await checkIngestRateLimit(redis, SOURCE_A, single, 120);

    await expect(checkIngestRateLimit(redis, SOURCE_A, single, 121)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 59,
    });
    await expect(checkIngestRateLimit(redis, SOURCE_B, single, 121)).resolves.toEqual({
      allowed: true,
      remaining: 0,
    });
  });

  it('uses the remaining window time as retryAfterSeconds', async () => {
    const single = { max: 1, windowSeconds: 60 };
    await checkIngestRateLimit(redis, SOURCE_A, single, 61);

    await expect(checkIngestRateLimit(redis, SOURCE_A, single, 61)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 59,
    });
    await expect(checkIngestRateLimit(redis, SOURCE_A, single, 119)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
  });
});
