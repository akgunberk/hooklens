import { createDb } from '@hooklens/db';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { parseEnv } from './env.js';
import { createRedis } from './redis.js';
import { createDeliveryQueue } from './queue.js';

const env = parseEnv();
const { db } = createDb(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
const deliveryQueue = createDeliveryQueue(env.REDIS_URL, {
  maxAttempts: env.DELIVERY_MAX_ATTEMPTS,
  backoffMs: env.DELIVERY_BACKOFF_MS,
});
const app = createApp({ db, redis, deliveryQueue, env });

serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.info(`[api] listening on http://localhost:${info.port}`);
});
