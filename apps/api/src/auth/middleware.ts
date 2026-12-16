import type { Database } from '@hooklens/db';
import { getCookie } from 'hono/cookie';
import { defineMiddleware } from 'hono/handler';
import type { AppEnv } from '../env.js';
import { SESSION_COOKIE_NAME } from './cookies.js';
import { getSession } from './service.js';

export const UNAUTHENTICATED_BODY = {
  error: {
    code: 'UNAUTHENTICATED',
    message: 'Authentication required',
  },
} as const;

/**
 * Resolves the session cookie to a user and exposes it as `c.var.session`.
 * Missing, unknown, or expired sessions return a generic 401; unexpected database
 * errors propagate to the app's onError handler.
 */
export function requireAuth(db: Database) {
  return defineMiddleware<AppEnv>(async (c, next) => {
    const rawToken = getCookie(c, SESSION_COOKIE_NAME);

    if (rawToken === undefined || rawToken.length === 0) {
      return c.json(UNAUTHENTICATED_BODY, 401);
    }

    const session = await getSession(db, rawToken);
    if (session === null) {
      return c.json(UNAUTHENTICATED_BODY, 401);
    }

    c.set('session', session);
    await next();
  });
}
