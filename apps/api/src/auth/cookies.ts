import type { ApiEnv } from '../env.js';
import { SESSION_TTL_SECONDS } from './service.js';

export const SESSION_COOKIE_NAME = 'hooklens_session';

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: 'Lax';
  path: '/';
  secure: boolean;
  maxAge: number;
}

export function sessionCookieOptions(env: Pick<ApiEnv, 'NODE_ENV'>): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: env.NODE_ENV === 'production',
    maxAge: SESSION_TTL_SECONDS,
  };
}
