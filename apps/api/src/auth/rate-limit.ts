import type { Redis } from 'ioredis';

export type RateLimitResult =
  { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

const RATE_LIMIT_PREFIX = 'rateLimit:auth-login:';

export async function refundAttempt(redis: Redis, key: string) {
  const script = `
  if redis.call("EXISTS", KEYS[1]) == 1 then
    return redis.call("DECR", KEYS[1])
  else 
    return nil
  end
  `;

  await redis.eval(script, 1, `${RATE_LIMIT_PREFIX}${key}`);
}

export async function reserveAttempt(
  redis: Redis,
  key: string,
  options: { max: number; windowSeconds: number },
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<RateLimitResult> {
  const { max, windowSeconds } = options;
  const script = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
  return count
  `;

  const ttlSeconds = windowSeconds - (nowSeconds % windowSeconds);
  const count = Number(await redis.eval(script, 1, `${RATE_LIMIT_PREFIX}${key}`, ttlSeconds));

  if (count > max) return { allowed: false, retryAfterSeconds: Math.max(1, ttlSeconds) };
  return { allowed: true, remaining: Math.max(0, max - count) };
}

export async function resetAttempts(redis: Redis, key: string) {
  await redis.del(`${RATE_LIMIT_PREFIX}${key}`);
}
