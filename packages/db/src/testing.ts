import { sql } from 'drizzle-orm';
import { createDb, type Database } from './client.js';

const LOCAL_TEST_DATABASE_URL = 'postgresql://hooklens:hooklens@localhost:5432/hooklens_test';

/**
 * Refuses any database URL whose name does not end with "_test".
 * This guard keeps destructive test helpers away from the development database.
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

  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (!databaseName.endsWith('_test')) {
    throw new Error('Refusing to use a test database whose name does not end with "_test"');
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
