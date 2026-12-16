import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { sourcesTable, usersTable, type Database } from '@hooklens/db';
import { encryptSecret } from '@hooklens/shared';
import { hashPassword } from './auth/password.js';

// Local demo-only credentials. Never reuse these values outside the local showcase.
export const DEMO_USER_EMAIL = 'demo@hooklens.local';
export const DEMO_USER_PASSWORD = 'hooklens-demo';
export const DEMO_USER_NAME = 'Demo User';
export const DEMO_DESTINATION_BASE_URL = 'http://localhost:4000';

interface DemoSourceDefinition {
  name: string;
  destinationPath: string;
}

const DEMO_SOURCES: readonly DemoSourceDefinition[] = [
  { name: 'Payments', destinationPath: '/mock/destination?fail=2' },
  { name: 'GitHub', destinationPath: '/mock/destination' },
];

export interface SeedDemoOptions {
  encryptionKey: Uint8Array;
  destinationBaseUrl?: string;
  now?: Date;
}

export interface SeededSource {
  id: string;
  name: string;
  destinationUrl: string;
}

export interface SeedDemoResult {
  user: { id: string; email: string; name: string };
  sources: SeededSource[];
}

function normalizeDestinationBaseUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('DEMO_DESTINATION_BASE_URL must use http:// or https://');
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new Error('DEMO_DESTINATION_BASE_URL must not include a query string or hash');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/**
 * Idempotently seeds the local demo workspace: one Argon2id demo user and two
 * sources. Existing sources keep their ingest token and signing secret; only their
 * destination URL is refreshed. All writes happen in one transaction.
 */
export async function seedDemo(db: Database, options: SeedDemoOptions): Promise<SeedDemoResult> {
  const destinationBaseUrl = normalizeDestinationBaseUrl(
    options.destinationBaseUrl ?? DEMO_DESTINATION_BASE_URL,
  );
  const now = options.now ?? new Date();
  const passwordHash = await hashPassword(DEMO_USER_PASSWORD);

  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(usersTable)
      .values({ email: DEMO_USER_EMAIL, name: DEMO_USER_NAME, passwordHash, createdAt: now })
      .onConflictDoUpdate({
        target: usersTable.email,
        set: { name: DEMO_USER_NAME, passwordHash },
      })
      .returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });

    if (user === undefined) {
      throw new Error('failed to seed demo user');
    }

    for (const definition of DEMO_SOURCES) {
      const destinationUrl = `${destinationBaseUrl}${definition.destinationPath}`;
      const [existing] = await tx
        .select({ id: sourcesTable.id })
        .from(sourcesTable)
        .where(and(eq(sourcesTable.userId, user.id), eq(sourcesTable.name, definition.name)))
        .limit(1);

      if (existing !== undefined) {
        await tx
          .update(sourcesTable)
          .set({ destinationUrl, updatedAt: now })
          .where(eq(sourcesTable.id, existing.id));
        continue;
      }

      const ingestToken = randomBytes(24).toString('base64url');
      const signingSecret = randomBytes(32).toString('base64url');
      const signingSecretCiphertext = encryptSecret(signingSecret, options.encryptionKey);

      await tx.insert(sourcesTable).values({
        userId: user.id,
        name: definition.name,
        ingestToken,
        signingSecretCiphertext,
        destinationUrl,
        createdAt: now,
        updatedAt: now,
      });
    }

    const sources = await tx
      .select({
        id: sourcesTable.id,
        name: sourcesTable.name,
        destinationUrl: sourcesTable.destinationUrl,
      })
      .from(sourcesTable)
      .where(eq(sourcesTable.userId, user.id));

    return {
      user,
      sources: sources.filter((source) =>
        DEMO_SOURCES.some((definition) => definition.name === source.name),
      ),
    };
  });
}
