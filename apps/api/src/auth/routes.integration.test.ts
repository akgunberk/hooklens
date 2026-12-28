import type { Database } from '@hooklens/db';
import { sessionsTable, usersTable } from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createRealTimeHub } from '../stream/service.js';
import { parseEnv } from '../env.js';
import { createDeliveryQueue } from '../queue.js';
import { FORBIDDEN_ORIGIN_BODY, INTERNAL_ERROR_BODY } from '../security.js';
import { SESSION_COOKIE_NAME } from './cookies.js';
import { UNAUTHENTICATED_BODY } from './middleware.js';
import {
  INVALID_CREDENTIALS_BODY,
  INVALID_REQUEST_BODY,
  PAYLOAD_TOO_LARGE_BODY,
} from './routes.js';
import {
  closeTestRedis,
  createTestRedis,
  flushTestRedis,
  getTestRedisUrl,
} from '../testing/redis.js';
import { hashPassword } from './password.js';
import { hashSessionToken } from './tokens.js';
import { fromIp } from '../testing/socket.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const deliveryQueue = createDeliveryQueue(getTestRedisUrl());
const WEB_ORIGIN = 'http://localhost:3000';
const PASSWORD = 'correct horse battery staple';
const SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  WEB_ORIGIN,
  SECRETS_ENCRYPTION_KEY,
});
const app = createApp({ realtimeHub: createRealTimeHub(), db, redis, deliveryQueue, env });

async function insertUserWithPassword(database: Database) {
  const passwordHash = await hashPassword(PASSWORD);
  const [user] = await database
    .insert(usersTable)
    .values({
      email: 'owner@example.test',
      name: 'Owner',
      passwordHash,
    })
    .returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }
  return user;
}

function jsonHeaders(origin: string | null = WEB_ORIGIN): Headers {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (origin !== null) {
    headers.set('Origin', origin);
  }
  return headers;
}

async function postLogin(
  body: unknown,
  target: typeof app = app,
  headers: Headers = jsonHeaders(),
): Promise<Response> {
  return target.request(
    '/api/v1/auth/login',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    fromIp(),
  );
}

function sessionSetCookie(response: Response): string {
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (cookie === undefined) {
    throw new Error('expected session Set-Cookie header');
  }
  return cookie;
}

function cookiePair(setCookie: string): string {
  const [pair] = setCookie.split(';');
  if (pair === undefined) {
    throw new Error('expected cookie name=value pair');
  }
  return pair;
}

function rawTokenFrom(setCookie: string): string {
  const [name, value] = cookiePair(setCookie).split('=');
  if (name !== SESSION_COOKIE_NAME || value === undefined) {
    throw new Error('expected session cookie token');
  }
  return value;
}

async function loginCookie(target: typeof app = app): Promise<string> {
  const response = await postLogin({ email: 'owner@example.test', password: PASSWORD }, target);
  expect(response.status).toBe(200);
  return cookiePair(sessionSetCookie(response));
}

beforeEach(async () => {
  await truncateAllTables(db);
  await flushTestRedis(redis);
});

afterAll(async () => {
  await deliveryQueue.close();
  await closeTestRedis(redis);
  await client.end();
});

describe('POST /api/v1/auth/login', () => {
  it('sets an httpOnly session cookie and returns only the public user', async () => {
    const user = await insertUserWithPassword(db);

    const response = await postLogin({ email: user.email, password: PASSWORD });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user });
    expect(response.headers.get('access-control-allow-origin')).toBe(WEB_ORIGIN);
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');

    const setCookie = sessionSetCookie(response);
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=604800');
    expect(setCookie).not.toContain('Secure');

    const rawToken = rawTokenFrom(setCookie);
    expect(rawToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const rows = await db.select().from(sessionsTable);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(hashSessionToken(rawToken));
    expect(rows[0]?.tokenHash).not.toBe(rawToken);

    const me = await app.request('/api/v1/auth/me', {
      headers: { Cookie: cookiePair(setCookie) },
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ user });
  });

  it('normalizes surrounding whitespace and email case before validation', async () => {
    const user = await insertUserWithPassword(db);

    const response = await postLogin({
      email: `  ${user.email.toUpperCase()}  `,
      password: PASSWORD,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user });
  });

  it('rejects oversized login bodies with a generic 413 before parsing', async () => {
    const response = await postLogin({
      email: 'owner@example.test',
      password: 'x'.repeat(16 * 1024 + 1),
    });

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual(PAYLOAD_TOO_LARGE_BODY);
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });

  it('marks the cookie Secure in production', async () => {
    const user = await insertUserWithPassword(db);
    const prodEnv = parseEnv({
      NODE_ENV: 'production',
      DATABASE_URL: getTestDatabaseUrl(),
      REDIS_URL: getTestRedisUrl(),
      WEB_ORIGIN,
      SECRETS_ENCRYPTION_KEY,
    });
    const prodApp = createApp({
      realtimeHub: createRealTimeHub(),
      db,
      redis,
      deliveryQueue,
      env: prodEnv,
    });

    const response = await postLogin({ email: user.email, password: PASSWORD }, prodApp);

    expect(response.status).toBe(200);
    expect(sessionSetCookie(response)).toContain('Secure');
  });

  it('returns 400 for malformed JSON or invalid payloads without creating a session', async () => {
    const user = await insertUserWithPassword(db);

    const malformed = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: jsonHeaders(),
        body: '{"email":',
      },
      fromIp(),
    );
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual(INVALID_REQUEST_BODY);
    expect(malformed.headers.get('Set-Cookie')).toBeNull();

    for (const invalidBody of [
      {},
      { email: 'not-an-email', password: PASSWORD },
      { email: `${'a'.repeat(250)}@example.test`, password: PASSWORD },
      { email: user.email, password: '' },
      { email: user.email, password: 'x'.repeat(201) },
      { email: user.email, password: 1234 },
    ]) {
      const response = await postLogin(invalidBody);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(INVALID_REQUEST_BODY);
      expect(response.headers.get('Set-Cookie')).toBeNull();
    }

    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });

  it('returns the same generic 401 for a wrong password and an unknown email', async () => {
    const user = await insertUserWithPassword(db);

    const wrongPassword = await postLogin({ email: user.email, password: 'wrong password' });
    const unknownEmail = await postLogin({ email: 'nobody@example.test', password: PASSWORD });

    for (const response of [wrongPassword, unknownEmail]) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual(INVALID_CREDENTIALS_BODY);
      expect(response.headers.get('Set-Cookie')).toBeNull();
    }
    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });
});

describe('Origin protection on cookie-authenticated mutations', () => {
  it('rejects login without a trusted Origin', async () => {
    const user = await insertUserWithPassword(db);

    const missingOrigin = await postLogin(
      { email: user.email, password: PASSWORD },
      app,
      jsonHeaders(null),
    );
    const wrongOrigin = await postLogin(
      { email: user.email, password: PASSWORD },
      app,
      jsonHeaders('http://evil.example'),
    );

    for (const response of [missingOrigin, wrongOrigin]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(FORBIDDEN_ORIGIN_BODY);
      expect(response.headers.get('Set-Cookie')).toBeNull();
    }
    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });

  it('rejects logout without a trusted Origin and keeps the session alive', async () => {
    await insertUserWithPassword(db);
    const cookie = await loginCookie();

    const response = await app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'http://evil.example' },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual(FORBIDDEN_ORIGIN_BODY);
    expect(response.headers.get('Set-Cookie')).toBeNull();

    const me = await app.request('/api/v1/auth/me', { headers: { Cookie: cookie } });
    expect(me.status).toBe(200);
  });
});

describe('POST /api/v1/auth/logout', () => {
  it('revokes the session, clears the cookie, and is idempotent', async () => {
    await insertUserWithPassword(db);
    const cookie = await loginCookie();

    const logout = await app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: WEB_ORIGIN },
    });

    expect(logout.status).toBe(204);
    expect(await logout.text()).toBe('');
    const cleared = sessionSetCookie(logout);
    expect(cleared).toContain(`${SESSION_COOKIE_NAME}=;`);
    expect(cleared).toContain('Max-Age=0');
    expect(await db.select().from(sessionsTable)).toHaveLength(0);

    const me = await app.request('/api/v1/auth/me', { headers: { Cookie: cookie } });
    expect(me.status).toBe(401);
    expect(await me.json()).toEqual(UNAUTHENTICATED_BODY);

    const secondLogout = await app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { Origin: WEB_ORIGIN },
    });
    expect(secondLogout.status).toBe(204);
    expect(sessionSetCookie(secondLogout)).toContain('Max-Age=0');
  });
});

describe('GET /api/v1/auth/me', () => {
  it('returns 401 for missing or invalid cookies and the user for a valid session', async () => {
    const user = await insertUserWithPassword(db);

    const missing = await app.request('/api/v1/auth/me');
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual(UNAUTHENTICATED_BODY);

    const invalid = await app.request('/api/v1/auth/me', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=not-a-real-token` },
    });
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toEqual(UNAUTHENTICATED_BODY);

    const cookie = await loginCookie();
    const valid = await app.request('/api/v1/auth/me', { headers: { Cookie: cookie } });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ user });
  });
});

describe('CORS and security headers', () => {
  it('answers allowed-origin preflights with credentials and methods', async () => {
    const response = await app.request('/api/v1/auth/login', {
      method: 'OPTIONS',
      headers: {
        Origin: WEB_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(WEB_ORIGIN);
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
    expect(response.headers.get('access-control-allow-headers')).toContain('Content-Type');
  });

  it('does not grant CORS access to an untrusted origin', async () => {
    const response = await app.request('/api/v1/auth/login', {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://evil.example',
        'Access-Control-Request-Method': 'POST',
      },
    });

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('sets baseline security headers on API responses', async () => {
    const response = await app.request('/healthz');

    expect(response.status).toBe(200);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('returns a generic 500 envelope when an unexpected database error occurs', async () => {
    const broken = createTestDb();
    await broken.client.end();
    const brokenApp = createApp({
      realtimeHub: createRealTimeHub(),
      db: broken.db,
      redis,
      deliveryQueue,
      env,
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await brokenApp.request('/api/v1/auth/me', {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=some-token` },
      });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_ERROR_BODY);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
