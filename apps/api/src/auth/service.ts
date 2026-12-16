import { sessionsTable, usersTable, type Database } from '@hooklens/db';
import { and, eq, gt } from 'drizzle-orm';
import { verifyPassword } from './password.js';
import { generateSessionToken, hashSessionToken } from './tokens.js';

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

// Valid Argon2id hash using the same policy as password.ts. It is verified when an
// email is unknown so unknown-email and wrong-password attempts take similar time.
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$IcetJ9UahcUGwsSq5Aqt+w$5nuuedqjF3jSEoVgHr/O5RufNErzdxBQdJlLesewGkE';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface CreatedSession {
  token: string;
  expiresAt: Date;
}

export interface SessionWithUser {
  user: AuthUser;
  expiresAt: Date;
}

export interface LoginResult extends CreatedSession {
  user: AuthUser;
}

/**
 * Issues a new session for a user. Only the SHA-256 hash of the token is persisted;
 * the raw token is returned once for the session cookie.
 */
export async function createSession(
  db: Database,
  userId: string,
  now: Date = new Date(),
): Promise<CreatedSession> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  await db.insert(sessionsTable).values({
    userId,
    tokenHash,
    expiresAt,
  });

  return { token, expiresAt };
}

/**
 * Resolves a raw session token to its public user. Unknown, empty, or expired
 * tokens return null; infrastructure failures are allowed to propagate.
 */
export async function getSession(
  db: Database,
  rawToken: string,
  now: Date = new Date(),
): Promise<SessionWithUser | null> {
  if (rawToken.length === 0) {
    return null;
  }

  const tokenHash = hashSessionToken(rawToken);

  const [row] = await db
    .select({
      expiresAt: sessionsTable.expiresAt,
      user: {
        id: usersTable.id,
        email: usersTable.email,
        name: usersTable.name,
      },
    })
    .from(sessionsTable)
    .innerJoin(usersTable, eq(sessionsTable.userId, usersTable.id))
    .where(and(eq(sessionsTable.tokenHash, tokenHash), gt(sessionsTable.expiresAt, now)))
    .limit(1);

  return row ?? null;
}

/**
 * Deletes the session identified by a raw token. Idempotent: returns false when
 * no matching session exists.
 */
export async function revokeSession(db: Database, rawToken: string): Promise<boolean> {
  if (rawToken.length === 0) {
    return false;
  }

  const tokenHash = hashSessionToken(rawToken);
  const deleted = await db
    .delete(sessionsTable)
    .where(eq(sessionsTable.tokenHash, tokenHash))
    .returning({ id: sessionsTable.id });

  return deleted.length > 0;
}

/**
 * Verifies email + password and creates a session. Unknown email and wrong password
 * both return null (generic failure); database or hashing errors propagate.
 */
export async function loginUser(
  db: Database,
  email: string,
  password: string,
  now: Date = new Date(),
): Promise<LoginResult | null> {
  const normalizedEmail = email.trim().toLowerCase();

  const [user] = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      name: usersTable.name,
      passwordHash: usersTable.passwordHash,
    })
    .from(usersTable)
    .where(eq(usersTable.email, normalizedEmail))
    .limit(1);

  const passwordValid = await verifyPassword(user?.passwordHash ?? DUMMY_PASSWORD_HASH, password);

  if (user === undefined || !passwordValid) {
    return null;
  }

  const session = await createSession(db, user.id, now);

  return {
    user: { id: user.id, email: user.email, name: user.name },
    token: session.token,
    expiresAt: session.expiresAt,
  };
}
