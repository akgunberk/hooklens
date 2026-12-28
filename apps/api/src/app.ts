import type { Database } from '@hooklens/db';
import { healthResponseSchema } from '@hooklens/shared';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import type { Redis } from 'ioredis';
import { createAuthRoutes } from './auth/routes.js';
import type { ApiEnv, AppEnv } from './env.js';
import { createEventRoutes, createOverviewRoutes } from './events/routes.js';
import { createIngestRoutes } from './ingest/routes.js';
import {
  INTERNAL_ERROR_BODY,
  NOT_FOUND_BODY,
  requireTrustedOrigin,
  trustedWebOrigin,
} from './security.js';
import type { DeliveryQueue } from './queue.js';
import { createSourceRoutes } from './sources/routes.js';
import { createMockRoutes } from './mock/routes.js';
import { createStreamRoutes } from './stream/routes.js';
import type { RealtimeHub } from './stream/service.js';

export interface AppDeps {
  db: Database;
  redis: Redis;
  realtimeHub: RealtimeHub;
  deliveryQueue: DeliveryQueue;
  env: ApiEnv;
}

export function createApp({ db, redis, realtimeHub, deliveryQueue, env }: AppDeps) {
  const app = new Hono<AppEnv>();
  const webOrigin = trustedWebOrigin(env);

  app.use('*', secureHeaders());
  app.use(
    '/api/v1/*',
    cors({
      origin: webOrigin,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type'],
      maxAge: 600,
    }),
  );
  app.use('/api/v1/*', requireTrustedOrigin(env));

  app.get('/healthz', (c) => {
    const body = healthResponseSchema.parse({ status: 'ok', service: 'api' });
    return c.json(body, 200);
  });

  app.route('/api/v1/auth', createAuthRoutes({ db, redis, env }));
  app.route('/api/v1/sources', createSourceRoutes({ db, env }));
  app.route('/api/v1/events', createEventRoutes({ db, env, deliveryQueue }));
  app.route('/api/v1/overview', createOverviewRoutes({ db }));
  app.route('/api/v1/stream', createStreamRoutes({ db, env, realtimeHub }));

  app.route('/ingest', createIngestRoutes({ db, redis, deliveryQueue, env }));
  app.route('/mock', createMockRoutes());

  app.notFound((c) => c.json(NOT_FOUND_BODY, 404));

  app.onError((error, c) => {
    const summary = error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error';
    console.error(`[api] unhandled error: ${summary}`);
    return c.json(INTERNAL_ERROR_BODY, 500);
  });

  return app;
}
