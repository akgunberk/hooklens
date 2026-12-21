import { Redis } from 'ioredis';

const DEFAULT_TEST_REDIS_URL = 'redis://localhost:6379/1';

/**
 * Test Redis must use DB index 1–15. DB 0 is reserved for local development, and
 * test setup runs FLUSHDB, which would delete development data if DB 0 were used.
 */
export function getTestRedisUrl(source: NodeJS.ProcessEnv = process.env): string {
  const rawUrl = source.TEST_REDIS_URL ?? DEFAULT_TEST_REDIS_URL;
  let url: URL;

  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('TEST_REDIS_URL must be a valid URL');
  }

  if (url.protocol !== 'redis:') {
    throw new Error('TEST_REDIS_URL must use redis://');
  }

  const rawIndex = url.pathname.replace(/^\//, '');
  const dbIndex = Number(rawIndex);
  if (!/^\d+$/.test(rawIndex) || !Number.isInteger(dbIndex) || dbIndex < 1 || dbIndex > 15) {
    throw new Error('TEST_REDIS_URL must target Redis DB index 1–15');
  }

  return rawUrl;
}

export function createTestRedis(): Redis {
  return new Redis(getTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: null });
}

export async function flushTestRedis(redis: Redis): Promise<void> {
  await redis.flushdb();
}

export async function closeTestRedis(redis: Redis): Promise<void> {
  await redis.quit();
}
