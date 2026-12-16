import { sourcesTable, usersTable } from '@hooklens/db';
import { createTestDb, truncateAllTables } from '@hooklens/db/testing';
import { decryptSecret } from '@hooklens/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loginUser } from './auth/service.js';
import {
  DEMO_DESTINATION_BASE_URL,
  DEMO_USER_EMAIL,
  DEMO_USER_PASSWORD,
  seedDemo,
} from './seed.js';

const { db, client } = createTestDb();
const ENCRYPTION_KEY = Buffer.alloc(32, 7);
const SECRET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const INGEST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

beforeEach(async () => {
  await truncateAllTables(db);
});

afterAll(async () => {
  await client.end();
});

describe('seedDemo', () => {
  it('creates the demo user with a verifiable Argon2id password and two sources', async () => {
    const result = await seedDemo(db, { encryptionKey: ENCRYPTION_KEY });

    expect(result.user.email).toBe(DEMO_USER_EMAIL);
    expect(result.sources.map((source) => source.name).sort()).toEqual(['GitHub', 'Payments']);

    const users = await db.select().from(usersTable);
    expect(users).toHaveLength(1);
    const user = users[0];
    expect(user?.email).toBe(DEMO_USER_EMAIL);
    expect(user?.passwordHash).not.toBe(DEMO_USER_PASSWORD);
    expect(user?.passwordHash).toMatch(/^\$argon2id\$/);

    const login = await loginUser(db, DEMO_USER_EMAIL, DEMO_USER_PASSWORD);
    expect(login?.user).toEqual(result.user);

    const sources = await db.select().from(sourcesTable);
    expect(sources).toHaveLength(2);
    expect(sources.map((source) => source.destinationUrl).sort()).toEqual([
      `${DEMO_DESTINATION_BASE_URL}/mock/destination`,
      `${DEMO_DESTINATION_BASE_URL}/mock/destination?fail=2`,
    ]);

    const decryptedSecrets = sources.map((source) => {
      expect(source.ingestToken).toMatch(INGEST_TOKEN_PATTERN);
      const secret = decryptSecret(source.signingSecretCiphertext, ENCRYPTION_KEY);
      expect(secret).toMatch(SECRET_TOKEN_PATTERN);
      expect(source.signingSecretCiphertext).not.toContain(secret);
      return secret;
    });
    expect(new Set(decryptedSecrets).size).toBe(2);
    expect(new Set(sources.map((source) => source.ingestToken)).size).toBe(2);
  });

  it('is idempotent: a second run keeps one user and two sources with the same secrets and tokens', async () => {
    const first = await seedDemo(db, { encryptionKey: ENCRYPTION_KEY });
    const firstSources = await db.select().from(sourcesTable);

    const second = await seedDemo(db, { encryptionKey: ENCRYPTION_KEY });
    const secondSources = await db.select().from(sourcesTable);

    expect(second.user.id).toBe(first.user.id);
    expect(await db.select().from(usersTable)).toHaveLength(1);
    expect(secondSources).toHaveLength(2);
    expect(second.sources.map((source) => source.id).sort()).toEqual(
      first.sources.map((source) => source.id).sort(),
    );

    const byId = (rows: typeof firstSources) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(secondSources).map((source) => source.ingestToken)).toEqual(
      byId(firstSources).map((source) => source.ingestToken),
    );
    expect(byId(secondSources).map((source) => source.signingSecretCiphertext)).toEqual(
      byId(firstSources).map((source) => source.signingSecretCiphertext),
    );

    const login = await loginUser(db, DEMO_USER_EMAIL, DEMO_USER_PASSWORD);
    expect(login?.user).toEqual(first.user);
  });

  it('applies a custom destination base URL and trims trailing slashes', async () => {
    const result = await seedDemo(db, {
      encryptionKey: ENCRYPTION_KEY,
      destinationBaseUrl: 'http://api:4000///',
    });

    expect(result.sources.map((source) => source.destinationUrl).sort()).toEqual([
      'http://api:4000/mock/destination',
      'http://api:4000/mock/destination?fail=2',
    ]);
  });

  it('applies the injected clock to inserted user and source rows', async () => {
    const now = new Date('2026-12-16T12:00:00.000Z');

    await seedDemo(db, { encryptionKey: ENCRYPTION_KEY, now });

    const users = await db.select().from(usersTable);
    const sources = await db.select().from(sourcesTable);
    expect(users[0]?.createdAt).toEqual(now);
    for (const source of sources) {
      expect(source.createdAt).toEqual(now);
      expect(source.updatedAt).toEqual(now);
    }
  });

  it('rejects invalid or non-http(s) destination base URLs without writing rows', async () => {
    for (const [destinationBaseUrl, message] of [
      ['ftp://api:4000', 'http:// or https://'],
      ['http://api:4000?fail=2', 'must not include a query string or hash'],
      ['http://api:4000#fragment', 'must not include a query string or hash'],
      ['not a url', 'Invalid URL'],
    ] as const) {
      await expect(
        seedDemo(db, { encryptionKey: ENCRYPTION_KEY, destinationBaseUrl }),
      ).rejects.toThrow(message);
    }
    expect(await db.select().from(usersTable)).toHaveLength(0);
    expect(await db.select().from(sourcesTable)).toHaveLength(0);
  });
});
