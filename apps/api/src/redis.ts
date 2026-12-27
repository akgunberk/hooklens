import { Redis } from 'ioredis';

/**
 * API Redis client: fails fast when Redis is unavailable so rate-limited requests
 * fail closed with a prompt 500 instead of hanging on a retrying connection.
 * (BullMQ worker connections will need their own long-lived client options later.)
 */
export function createRedis(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    commandTimeout: 1000,
  });
}

export function createRealtimeSubscriber(redisUrl: string): Redis {
  const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });

  subscriber.on('error', (error) => {
    console.error(`[realtime] subscriber error: ${error.message}`);
  });

  return subscriber;
}
