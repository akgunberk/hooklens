import { createDb } from '@hooklens/db';
import { parseEnv } from '../src/env.js';
import { DEMO_DESTINATION_BASE_URL, seedDemo } from '../src/seed.js';

const env = parseEnv();
const encryptionKey = Buffer.from(env.SECRETS_ENCRYPTION_KEY, 'base64');
const destinationBaseUrl = process.env.DEMO_DESTINATION_BASE_URL ?? DEMO_DESTINATION_BASE_URL;
const { db, client } = createDb(env.DATABASE_URL);

try {
  const result = await seedDemo(db, { encryptionKey, destinationBaseUrl });
  const sourceNames = result.sources.map((source) => source.name).join(', ');
  console.info(`[seed] demo user ${result.user.email}; sources: ${sourceNames}`);
} finally {
  await client.end();
}
