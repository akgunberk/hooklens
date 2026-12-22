import type { Database } from '@hooklens/db';
import { eventIdSchema, eventListQuerySchema } from '@hooklens/shared';
import { Hono } from 'hono';
import { requireAuth } from '../auth/middleware.js';
import type { ApiEnv, AppEnv } from '../env.js';
import type { DeliveryQueue } from '../queue.js';
import {
  getEvent,
  getOverview,
  InvalidEventCursorError,
  listEvents,
  replayEvent,
} from './service.js';

export const INVALID_QUERY_BODY = {
  error: { code: 'INVALID_REQUEST', message: 'Invalid query parameters' },
} as const;

export const INVALID_EVENT_ID_BODY = {
  error: { code: 'INVALID_REQUEST', message: 'Invalid event id' },
} as const;

export const EVENT_NOT_FOUND_BODY = {
  error: { code: 'NOT_FOUND', message: 'Event not found' },
} as const;

const NO_STORE = 'no-store';

export interface EventRouteDeps {
  db: Database;
  deliveryQueue: DeliveryQueue;
  env: ApiEnv;
}

export function createEventRoutes({ db, deliveryQueue, env }: EventRouteDeps) {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireAuth(db));

  routes.get('/', async (c) => {
    const parsedQuery = eventListQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      return c.json(INVALID_QUERY_BODY, 400);
    }

    let result: Awaited<ReturnType<typeof listEvents>>;
    try {
      result = await listEvents(db, c.var.session.user.id, parsedQuery.data);
    } catch (error) {
      if (error instanceof InvalidEventCursorError) {
        return c.json(INVALID_QUERY_BODY, 400);
      }
      throw error;
    }

    c.header('Cache-Control', NO_STORE);
    return c.json(result, 200);
  });

  routes.get('/:id', async (c) => {
    const parsedId = eventIdSchema.safeParse(c.req.param('id'));
    if (!parsedId.success) {
      return c.json(INVALID_EVENT_ID_BODY, 400);
    }

    const event = await getEvent(db, c.var.session.user.id, parsedId.data);
    if (event === null) {
      return c.json(EVENT_NOT_FOUND_BODY, 404);
    }

    c.header('Cache-Control', NO_STORE);
    return c.json({ event }, 200);
  });

  routes.post('/:id/replay', async (c) => {
    const parsedId = eventIdSchema.safeParse(c.req.param('id'));
    if (!parsedId.success) {
      return c.json(INVALID_EVENT_ID_BODY, 400);
    }

    const result = await replayEvent(db, c.var.session.user.id, parsedId.data, deliveryQueue, {
      maxAttempts: env.DELIVERY_MAX_ATTEMPTS,
    });
    if (result === null) {
      return c.json(EVENT_NOT_FOUND_BODY, 404);
    }

    c.header('Cache-Control', NO_STORE);
    return c.json(result, 202);
  });

  return routes;
}

export function createOverviewRoutes({ db }: { db: Database }) {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireAuth(db));

  routes.get('/', async (c) => {
    const overview = await getOverview(db, c.var.session.user.id);
    c.header('Cache-Control', NO_STORE);
    return c.json(overview, 200);
  });

  return routes;
}
