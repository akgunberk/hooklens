import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { assertTestDatabaseUrl, getTestDatabaseUrl } from '../src/testing.js';

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

function databaseNameFromUrl(databaseUrl: string): string {
  // assertTestDatabaseUrl has already enforced /^\/[A-Za-z0-9_-]+_test$/.
  return new URL(databaseUrl).pathname.slice(1);
}

function withDatabaseName(databaseUrl: string, databaseName: string): string {
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

async function main(): Promise<void> {
  const testDatabaseUrl = assertTestDatabaseUrl(getTestDatabaseUrl());
  const testDatabaseName = databaseNameFromUrl(testDatabaseUrl);
  const adminUrl = withDatabaseName(testDatabaseUrl, 'postgres');

  const admin = postgres(adminUrl, { max: 1, onnotice: () => undefined });
  try {
    // Identifiers are passed through postgres.js's identifier helper, never string-concatenated.
    await admin`DROP DATABASE IF EXISTS ${admin(testDatabaseName)} WITH (FORCE)`;
    await admin`CREATE DATABASE ${admin(testDatabaseName)}`;
  } finally {
    await admin.end();
  }

  const client = postgres(testDatabaseUrl, { max: 1 });
  try {
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.end();
  }

  console.info(`[db] reset "${testDatabaseName}" and applied migrations`);
}

await main();
