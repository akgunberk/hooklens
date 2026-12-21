import type { Redis } from 'ioredis';

export type RateLimitResult =
  { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

export async function checkIngestRateLimit(
  redis: Redis,
  sourceId: string,
  options: { max: number; windowSeconds: number },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<RateLimitResult> {
  const { max, windowSeconds } = options;
  const bucket = Math.floor(nowSeconds / windowSeconds);
  const key = `rateLimit:ingest:${sourceId}:${bucket}`;

  const script = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
  return count
  `;

  const ttlSeconds = windowSeconds - (nowSeconds % windowSeconds);
  const count = Number(await redis.eval(script, 1, key, ttlSeconds));

  if (count > max) return { allowed: false, retryAfterSeconds: Math.max(1, ttlSeconds) };
  return { allowed: true, remaining: Math.max(0, max - count) };
}
