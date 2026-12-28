import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestRedis, createTestRedis, flushTestRedis } from '../testing/redis.js';
import { refundAttempt, reserveAttempt, resetAttempts } from './rate-limit.js';

const redis = createTestRedis();
const KEY = 'test:login:someone';
const LIMIT = { max: 3, windowSeconds: 900 };

async function reserveMany(count: number, limit = LIMIT): Promise<boolean[]> {
  const results = await Promise.all(
    Array.from({ length: count }, () => reserveAttempt(redis, KEY, limit)),
  );
  return results.map((result) => result.allowed);
}

async function allowedCount(count: number, limit = LIMIT): Promise<number> {
  return (await reserveMany(count, limit)).filter(Boolean).length;
}

/** A counter without an expiry would lock someone out forever. */
async function expectEveryKeyToExpire(windowSeconds: number): Promise<void> {
  for (const key of await redis.keys('*')) {
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(windowSeconds);
  }
}

beforeEach(async () => {
  await flushTestRedis(redis);
});

afterAll(async () => {
  await closeTestRedis(redis);
});

describe('login attempt limiter', () => {
  it('allows attempts up to the limit, then refuses with a retry time', async () => {
    for (let i = 0; i < LIMIT.max; i += 1) {
      expect((await reserveAttempt(redis, KEY, LIMIT)).allowed).toBe(true);
    }

    const refused = await reserveAttempt(redis, KEY, LIMIT);

    if (refused.allowed) throw new Error('expected the attempt to be refused');
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(LIMIT.windowSeconds);
    await expectEveryKeyToExpire(LIMIT.windowSeconds);
  });

  it('lets exactly the limit through when 100 attempts arrive at once', async () => {
    expect(await allowedCount(100, { max: 10, windowSeconds: 900 })).toBe(10);
  });

  it('frees one slot on refund', async () => {
    await reserveMany(LIMIT.max);

    await refundAttempt(redis, KEY);

    expect(await reserveMany(2)).toEqual([true, false]);
  });

  it('frees every slot on reset', async () => {
    await reserveMany(LIMIT.max);

    await resetAttempts(redis, KEY);

    expect(await allowedCount(LIMIT.max + 1)).toBe(LIMIT.max);
  });

  it('grants no extra slots and leaves no permanent key when refunding nothing', async () => {
    // Happens when the window expires while a password is still being checked.
    await refundAttempt(redis, KEY);

    await expectEveryKeyToExpire(LIMIT.windowSeconds);
    expect(await allowedCount(LIMIT.max + 1)).toBe(LIMIT.max);
  });

  it('allows attempts again after the window, even if more were refused meanwhile', async () => {
    const shortWindow = { max: 1, windowSeconds: 1 };
    await reserveMany(3, shortWindow);

    await delay(1100);

    expect((await reserveAttempt(redis, KEY, shortWindow)).allowed).toBe(true);
  });
});
