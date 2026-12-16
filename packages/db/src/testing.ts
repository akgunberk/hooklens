import { sql } from 'drizzle-orm';
import { createDb, type Database } from './client.js';

const LOCAL_TEST_DATABASE_URL = 'postgresql://hooklens:hooklens@localhost:5432/hooklens_test';

const SAFE_TEST_DATABASE_PATH = /^\/[A-Za-z0-9_-]+_test$/;

/**
 * Refuses any database URL whose name is not a plain identifier ending with "_test".
 * This guard keeps destructive test helpers away from the development database and
 * avoids ambiguous percent-encoded or slash-containing database names.
 */
export function assertTestDatabaseUrl(databaseUrl: string): string {
  let parsed: URL;

  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('TEST_DATABASE_URL must use postgres:// or postgresql://');
  }

  if (!SAFE_TEST_DATABASE_PATH.test(parsed.pathname)) {
    throw new Error('Refusing to use a test database: name must match [A-Za-z0-9_-]+_test exactly');
  }

  return databaseUrl;
}

export function getTestDatabaseUrl(source: NodeJS.ProcessEnv = process.env): string {
  return assertTestDatabaseUrl(source.TEST_DATABASE_URL ?? LOCAL_TEST_DATABASE_URL);
}

export function createTestDb() {
  return createDb(getTestDatabaseUrl());
}

export async function truncateAllTables(db: Database): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE delivery_attempts, deliveries, events, sources, sessions, users CASCADE`,
  );
}
