import type { Database } from '@hooklens/db';
import { usersTable } from '@hooklens/db';
import { createTestDb, truncateAllTables } from '@hooklens/db/testing';
import { Hono } from 'hono';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../env.js';
import { SESSION_COOKIE_NAME } from './cookies.js';
import { requireAuth, UNAUTHENTICATED_BODY } from './middleware.js';
import { createSession, SESSION_TTL_SECONDS } from './service.js';
import { hashSessionToken } from './tokens.js';

const { db, client } = createTestDb();

let downstreamCalls = 0;

const app = new Hono<AppEnv>();
app.get('/protected', requireAuth(db), (c) => {
  downstreamCalls += 1;
  return c.json({ user: c.var.session.user });
});

async function insertUser(database: Database) {
  const [user] = await database
    .insert(usersTable)
    .values({
      email: 'owner@example.test',
      name: 'Owner',
      passwordHash: 'not-a-real-password-hash',
    })
    .returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }
  return user;
}

async function requestProtected(cookieValue?: string): Promise<Response> {
  const headers = new Headers();
  if (cookieValue !== undefined) {
    headers.set('Cookie', `${SESSION_COOKIE_NAME}=${cookieValue}`);
  }
  return app.request('/protected', { headers });
}

beforeEach(async () => {
  await truncateAllTables(db);
  downstreamCalls = 0;
});

afterAll(async () => {
  await client.end();
});

describe('requireAuth middleware', () => {
  it('returns 401 and skips the handler when no cookie is present', async () => {
    const response = await requestProtected();

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
    expect(downstreamCalls).toBe(0);
  });

  it('returns 401 for empty, unknown, or already-hashed cookie values', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id);

    await expect(requestProtected('')).resolves.toMatchObject({ status: 401 });
    await expect(requestProtected('not-a-real-session-token')).resolves.toMatchObject({
      status: 401,
    });
    await expect(requestProtected(hashSessionToken(created.token))).resolves.toMatchObject({
      status: 401,
    });
    expect(downstreamCalls).toBe(0);
  });

  it('returns 401 for an expired session cookie', async () => {
    const user = await insertUser(db);
    const expiredAt = new Date(Date.now() - (SESSION_TTL_SECONDS + 60) * 1000);
    const expired = await createSession(db, user.id, expiredAt);

    const response = await requestProtected(expired.token);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(UNAUTHENTICATED_BODY);
    expect(downstreamCalls).toBe(0);
  });

  it('attaches the session and calls the handler for a valid cookie', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id);

    const response = await requestProtected(created.token);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user });
    expect(downstreamCalls).toBe(1);
    expect(response.headers.get('Set-Cookie')).toBeNull();
  });

  it('ignores unrelated cookies and uses the session cookie by exact name', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id);
    const headers = new Headers({
      Cookie: `other=value; ${SESSION_COOKIE_NAME}=${created.token}; another=value`,
    });

    const response = await app.request('/protected', { headers });

    expect(response.status).toBe(200);
    expect(downstreamCalls).toBe(1);
    expect(await response.json()).toEqual({ user });
  });
});
