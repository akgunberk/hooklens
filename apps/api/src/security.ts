import { defineMiddleware } from 'hono/handler';
import type { ApiEnv } from './env.js';

export const FORBIDDEN_ORIGIN_BODY = {
  error: {
    code: 'FORBIDDEN_ORIGIN',
    message: 'Origin not allowed',
  },
} as const;

export const INTERNAL_ERROR_BODY = {
  error: {
    code: 'INTERNAL_ERROR',
    message: 'Internal server error',
  },
} as const;

export const NOT_FOUND_BODY = {
  error: {
    code: 'NOT_FOUND',
    message: 'Not found',
  },
} as const;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function trustedWebOrigin(env: Pick<ApiEnv, 'WEB_ORIGIN'>): string {
  return new URL(env.WEB_ORIGIN).origin;
}

/**
 * CSRF defense for cookie-authenticated API mutations: any non-safe request under
 * the mounted path must carry the exact trusted Origin header. CORS alone does not
 * prevent cross-site writes.
 */
export function requireTrustedOrigin(env: Pick<ApiEnv, 'WEB_ORIGIN'>) {
  const expectedOrigin = trustedWebOrigin(env);

  return defineMiddleware(async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) {
      await next();
      return;
    }

    if (c.req.header('Origin') !== expectedOrigin) {
      return c.json(FORBIDDEN_ORIGIN_BODY, 403);
    }

    await next();
  });
}
