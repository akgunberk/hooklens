import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { parseEnv } from './env.js';

const env = parseEnv();

serve({ fetch: createApp().fetch, port: env.API_PORT }, (info) => {
  console.info(`[api] listening on http://localhost:${info.port}`);
});
