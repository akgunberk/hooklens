import { defineConfig } from 'drizzle-kit';

const localDatabaseUrl = 'postgresql://hooklens:hooklens@localhost:5432/hooklens';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? localDatabaseUrl,
  },
});
