import { createTestDb, truncateAllTables } from '@hooklens/db/testing';
import { sessionsTable, usersTable, type Database } from '@hooklens/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from './password.js';
import {
  createSession,
  getSession,
  loginUser,
  revokeSession,
  SESSION_TTL_SECONDS,
} from './service.js';
import { hashSessionToken } from './tokens.js';

const { db, client } = createTestDb();
const NOW = new Date('2026-12-16T12:00:00.000Z');
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

async function insertUser(database: Database, email = 'owner@example.test', name = 'Owner') {
  const [user] = await database
    .insert(usersTable)
    .values({
      email,
      name,
      passwordHash: 'not-a-real-password-hash',
    })
    .returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }
  return user;
}

async function insertUserWithPassword(
  database: Database,
  password: string,
  email = 'login@example.test',
  name = 'Login User',
) {
  const passwordHash = await hashPassword(password);
  const [user] = await database
    .insert(usersTable)
    .values({ email, name, passwordHash })
    .returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }
  return user;
}

beforeEach(async () => {
  await truncateAllTables(db);
});

afterAll(async () => {
  await client.end();
});

describe('createSession', () => {
  it('creates a session row with hashed token and 7-day expiry', async () => {
    const user = await insertUser(db);

    const created = await createSession(db, user.id, NOW);

    expect(created.token).toMatch(TOKEN_PATTERN);
    expect(created.expiresAt).toEqual(new Date(NOW.getTime() + SESSION_TTL_SECONDS * 1000));

    const rows = await db.select().from(sessionsTable).where(eq(sessionsTable.userId, user.id));

    expect(rows).toHaveLength(1);
    const [session] = rows;
    expect(session).toBeDefined();
    if (session === undefined) {
      throw new Error('expected session row');
    }

    expect(session.userId).toBe(user.id);
    expect(session.tokenHash).toBe(hashSessionToken(created.token));
    expect(session.tokenHash).toMatch(HASH_PATTERN);
    expect(session.tokenHash).not.toBe(created.token);
    expect(session.expiresAt).toEqual(created.expiresAt);
    expect(session.createdAt).toBeInstanceOf(Date);
  });

  it('issues a fresh token and hash for every session of the same user', async () => {
    const user = await insertUser(db);

    const first = await createSession(db, user.id, NOW);
    const second = await createSession(db, user.id, NOW);

    expect(second.token).not.toBe(first.token);

    const rows = await db
      .select({ tokenHash: sessionsTable.tokenHash })
      .from(sessionsTable)
      .where(eq(sessionsTable.userId, user.id));

    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.tokenHash)).size).toBe(2);
  });

  it('rejects a session for a non-existent user (foreign key)', async () => {
    await expect(createSession(db, '00000000-0000-0000-0000-000000000000', NOW)).rejects.toThrow();

    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });
});

describe('getSession', () => {
  it('returns the authenticated user and expiry for a valid raw token', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id, NOW);

    const session = await getSession(db, created.token, new Date(NOW.getTime() + 1000));

    expect(session).toEqual({
      user: { id: user.id, email: user.email, name: user.name },
      expiresAt: created.expiresAt,
    });
  });

  it('returns only public user fields', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id, NOW);

    const session = await getSession(db, created.token, NOW);

    expect(session).not.toBeNull();
    expect(Object.keys(session?.user ?? {}).sort()).toEqual(['email', 'id', 'name']);
    expect(session?.user).not.toHaveProperty('passwordHash');
  });

  it('returns the user that belongs to the token when multiple sessions exist', async () => {
    const firstUser = await insertUser(db, 'first@example.test', 'First');
    const secondUser = await insertUser(db, 'second@example.test', 'Second');
    await createSession(db, firstUser.id, NOW);
    const secondSession = await createSession(db, secondUser.id, NOW);

    const session = await getSession(db, secondSession.token, NOW);

    expect(session?.user).toEqual(secondUser);
  });

  it('returns null for an unknown, empty, or previously hashed token', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id, NOW);

    await expect(getSession(db, 'not-a-real-session-token', NOW)).resolves.toBeNull();
    await expect(getSession(db, '', NOW)).resolves.toBeNull();
    await expect(getSession(db, hashSessionToken(created.token), NOW)).resolves.toBeNull();
  });

  it('accepts a session just before expiry and rejects it at or after expiry', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id, NOW);
    const justBeforeExpiry = new Date(created.expiresAt.getTime() - 1);

    await expect(getSession(db, created.token, justBeforeExpiry)).resolves.not.toBeNull();
    await expect(getSession(db, created.token, created.expiresAt)).resolves.toBeNull();
    await expect(
      getSession(db, created.token, new Date(created.expiresAt.getTime() + 1)),
    ).resolves.toBeNull();
  });
});

describe('revokeSession', () => {
  it('deletes the matching session and returns true', async () => {
    const user = await insertUser(db);
    const created = await createSession(db, user.id, NOW);

    await expect(revokeSession(db, created.token)).resolves.toBe(true);
    await expect(getSession(db, created.token, NOW)).resolves.toBeNull();
    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });

  it('returns false for unknown, empty, or already-revoked tokens', async () => {
    await expect(revokeSession(db, 'unknown-token')).resolves.toBe(false);
    await expect(revokeSession(db, '')).resolves.toBe(false);

    const user = await insertUser(db);
    const created = await createSession(db, user.id, NOW);
    await expect(revokeSession(db, created.token)).resolves.toBe(true);
    await expect(revokeSession(db, created.token)).resolves.toBe(false);
  });

  it('does not revoke other sessions of the same user', async () => {
    const user = await insertUser(db);
    const first = await createSession(db, user.id, NOW);
    const second = await createSession(db, user.id, NOW);

    await expect(revokeSession(db, first.token)).resolves.toBe(true);
    await expect(getSession(db, first.token, NOW)).resolves.toBeNull();
    await expect(getSession(db, second.token, NOW)).resolves.not.toBeNull();
  });
});

describe('loginUser', () => {
  const PASSWORD = 'correct horse battery staple';

  it('returns the public user and a working session for correct credentials', async () => {
    const user = await insertUserWithPassword(db, PASSWORD);

    const result = await loginUser(db, user.email, PASSWORD, NOW);

    expect(result).not.toBeNull();
    if (result === null) {
      throw new Error('expected login to succeed');
    }

    expect(result.user).toEqual(user);
    expect(Object.keys(result.user).sort()).toEqual(['email', 'id', 'name']);
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.token).toMatch(TOKEN_PATTERN);
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + SESSION_TTL_SECONDS * 1000));

    const session = await getSession(db, result.token, NOW);
    expect(session?.user).toEqual(user);

    const rows = await db
      .select({ tokenHash: sessionsTable.tokenHash })
      .from(sessionsTable)
      .where(eq(sessionsTable.userId, user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(hashSessionToken(result.token));
  });

  it('normalizes email case and surrounding whitespace before lookup', async () => {
    const user = await insertUserWithPassword(db, PASSWORD);

    const result = await loginUser(db, `  ${user.email.toUpperCase()}  `, PASSWORD, NOW);

    expect(result?.user).toEqual(user);
  });

  it('returns null and creates no session for a wrong password', async () => {
    const user = await insertUserWithPassword(db, PASSWORD);

    await expect(loginUser(db, user.email, 'wrong password', NOW)).resolves.toBeNull();
    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });

  it('returns null and creates no session for an unknown email', async () => {
    const user = await insertUserWithPassword(db, PASSWORD);

    await expect(loginUser(db, 'nobody@example.test', PASSWORD, NOW)).resolves.toBeNull();
    expect(await db.select().from(sessionsTable)).toHaveLength(0);
    expect(user.email).toBe('login@example.test');
  });

  it('propagates unexpected password-hash corruption instead of returning null', async () => {
    await insertUser(db, 'corrupt@example.test', 'Corrupt');

    await expect(loginUser(db, 'corrupt@example.test', PASSWORD, NOW)).rejects.toThrow();
    expect(await db.select().from(sessionsTable)).toHaveLength(0);
  });
});
