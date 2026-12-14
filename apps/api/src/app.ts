import { healthResponseSchema } from '@hooklens/shared';
import { Hono } from 'hono';

export function createApp() {
  const app = new Hono();

  app.get('/healthz', (context) => {
    const body = healthResponseSchema.parse({ status: 'ok', service: 'api' });
    return context.json(body, 200);
  });

  return app;
}
