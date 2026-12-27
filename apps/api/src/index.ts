import { createDb } from '@hooklens/db';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { parseEnv } from './env.js';
import { createRedis, createRealtimeSubscriber } from './redis.js';
import { createDeliveryQueue } from './queue.js';
import { createRealTimeHub, startRealtimeSubscriber } from './stream/service.js';

const env = parseEnv();
const { db } = createDb(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
const deliveryQueue = createDeliveryQueue(env.REDIS_URL, {
  maxAttempts: env.DELIVERY_MAX_ATTEMPTS,
  backoffMs: env.DELIVERY_BACKOFF_MS,
});

const realtimeSubscriber = createRealtimeSubscriber(env.REDIS_URL);
const realtimeHub = createRealTimeHub();

const app = createApp({ db, redis, realtimeHub, deliveryQueue, env });

// Not awaited: the API must still start and serve requests when live updates are down.
startRealtimeSubscriber(realtimeSubscriber, realtimeHub).catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : 'unknown error';
  console.error(`[realtime] subscribe failed: ${reason}`);
});

serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.info(`[api] listening on http://localhost:${info.port}`);
});
