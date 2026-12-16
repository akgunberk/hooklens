import { createDb } from '@hooklens/db';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { parseEnv } from './env.js';

const env = parseEnv();
const { db } = createDb(env.DATABASE_URL);
const app = createApp({ db, env });

serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.info(`[api] listening on http://localhost:${info.port}`);
});
