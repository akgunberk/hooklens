import { Redis } from 'ioredis';

export function createRedis(redisUrl: string): Redis {
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    commandTimeout: 1000,
  });

  redis.on('error', (error) => {
    console.error(`[worker] error: ${error.message}`);
  });

  return redis;
}
