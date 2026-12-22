import { Hono } from 'hono';

export function createMockRoutes() {
  const routes = new Hono();

  routes.post('/destination', (c) => {
    const failRaw = c.req.query('fail') ?? '0';
    const failCount = /^\d+$/.test(failRaw) ? Math.min(Number(failRaw), 100) : 0;

    const attemptRaw = c.req.header('X-Hooklens-Attempt');
    const parsedAttempt =
      attemptRaw !== undefined && /^\d+$/.test(attemptRaw) ? Number(attemptRaw) : 1;
    const attemptNumber = parsedAttempt >= 1 ? parsedAttempt : 1;

    if (attemptNumber <= failCount) {
      return c.json({ received: false, simulatedFailure: true }, 500);
    }

    return c.json({ received: true }, 200);
  });

  return routes;
}
