import type { Database } from '@hooklens/db';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { ApiEnv, AppEnv } from '../env.js';
import { SESSION_COOKIE_NAME, sessionCookieOptions } from './cookies.js';
import { requireAuth } from './middleware.js';
import { loginUser, revokeSession } from './service.js';

export interface AuthRouteDeps {
  db: Database;
  env: ApiEnv;
}

export const INVALID_REQUEST_BODY = {
  error: {
    code: 'INVALID_REQUEST',
    message: 'Invalid request body',
  },
} as const;

export const INVALID_CREDENTIALS_BODY = {
  error: {
    code: 'INVALID_CREDENTIALS',
    message: 'Invalid email or password',
  },
} as const;

export const PAYLOAD_TOO_LARGE_BODY = {
  error: {
    code: 'PAYLOAD_TOO_LARGE',
    message: 'Payload too large',
  },
} as const;

const LOGIN_BODY_LIMIT_BYTES = 16 * 1024;

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  // Login only rejects empty/oversized input; password policy belongs at creation,
  // and a short max breaks passphrases and password-manager-generated passwords.
  password: z.string().min(1).max(200),
});

export function createAuthRoutes({ db, env }: AuthRouteDeps) {
  const routes = new Hono<AppEnv>();

  routes.post(
    '/login',
    bodyLimit({
      maxSize: LOGIN_BODY_LIMIT_BYTES,
      onError: (c) => c.json(PAYLOAD_TOO_LARGE_BODY, 413),
    }),
    async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json(INVALID_REQUEST_BODY, 400);
      }

      const parsed = loginSchema.safeParse(body);
      if (!parsed.success) {
        return c.json(INVALID_REQUEST_BODY, 400);
      }

      const result = await loginUser(db, parsed.data.email, parsed.data.password);
      if (result === null) {
        return c.json(INVALID_CREDENTIALS_BODY, 401);
      }

      setCookie(c, SESSION_COOKIE_NAME, result.token, sessionCookieOptions(env));
      return c.json({ user: result.user }, 200);
    },
  );

  routes.post('/logout', async (c) => {
    const sessionToken = getCookie(c, SESSION_COOKIE_NAME);

    if (sessionToken !== undefined && sessionToken.length > 0) {
      await revokeSession(db, sessionToken);
    }

    deleteCookie(c, SESSION_COOKIE_NAME, sessionCookieOptions(env));
    return c.body(null, 204);
  });

  routes.get('/me', requireAuth(db), (c) => c.json({ user: c.var.session.user }));

  return routes;
}
