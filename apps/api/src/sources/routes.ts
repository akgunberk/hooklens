import type { Database } from '@hooklens/db';
import {
  createSourceInputSchema,
  sourceIdSchema,
  updateSourceInputSchema,
  type SourceDetail,
} from '@hooklens/shared';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ApiEnv, AppEnv } from '../env.js';
import { requireAuth } from '../auth/middleware.js';
import { createSource, getSource, listSources, updateSource } from './service.js';

export interface SourceRouteDeps {
  db: Database;
  env: ApiEnv;
}

export const INVALID_REQUEST_BODY = {
  error: { code: 'INVALID_REQUEST', message: 'Invalid request body' },
} as const;

export const INVALID_SOURCE_ID_BODY = {
  error: { code: 'INVALID_REQUEST', message: 'Invalid source id' },
} as const;

export const SOURCE_NOT_FOUND_BODY = {
  error: { code: 'NOT_FOUND', message: 'Source not found' },
} as const;

export const PAYLOAD_TOO_LARGE_BODY = {
  error: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' },
} as const;

const SOURCE_BODY_LIMIT_BYTES = 16 * 1024;
const NO_STORE = 'no-store';

function sourceBodyLimit() {
  return bodyLimit({
    maxSize: SOURCE_BODY_LIMIT_BYTES,
    onError: (c) => c.json(PAYLOAD_TOO_LARGE_BODY, 413),
  });
}

function detailResponse(source: SourceDetail): { source: SourceDetail } {
  return { source };
}

export function createSourceRoutes({ db, env }: SourceRouteDeps) {
  const routes = new Hono<AppEnv>();
  const encryptionKey = Buffer.from(env.SECRETS_ENCRYPTION_KEY, 'base64');

  routes.use('*', requireAuth(db));

  routes.get('/', async (c) => {
    const sources = await listSources(db, c.var.session.user.id);
    c.header('Cache-Control', NO_STORE);
    return c.json({ sources }, 200);
  });

  routes.post('/', sourceBodyLimit(), async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(INVALID_REQUEST_BODY, 400);
    }

    const parsed = createSourceInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(INVALID_REQUEST_BODY, 400);
    }

    const source = await createSource(db, c.var.session.user.id, parsed.data, encryptionKey);
    c.header('Cache-Control', NO_STORE);
    c.header('Location', `/api/v1/sources/${source.id}`);
    return c.json(detailResponse(source), 201);
  });

  routes.get('/:id', async (c) => {
    const parsedId = sourceIdSchema.safeParse(c.req.param('id'));
    if (!parsedId.success) {
      return c.json(INVALID_SOURCE_ID_BODY, 400);
    }

    const source = await getSource(db, c.var.session.user.id, parsedId.data, encryptionKey);
    if (source === null) {
      return c.json(SOURCE_NOT_FOUND_BODY, 404);
    }

    c.header('Cache-Control', NO_STORE);
    return c.json(detailResponse(source), 200);
  });

  routes.patch('/:id', sourceBodyLimit(), async (c) => {
    const parsedId = sourceIdSchema.safeParse(c.req.param('id'));
    if (!parsedId.success) {
      return c.json(INVALID_SOURCE_ID_BODY, 400);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(INVALID_REQUEST_BODY, 400);
    }

    const parsed = updateSourceInputSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(INVALID_REQUEST_BODY, 400);
    }

    const source = await updateSource(
      db,
      c.var.session.user.id,
      parsedId.data,
      parsed.data,
      encryptionKey,
    );
    if (source === null) {
      return c.json(SOURCE_NOT_FOUND_BODY, 404);
    }

    c.header('Cache-Control', NO_STORE);
    return c.json(detailResponse(source), 200);
  });

  return routes;
}
