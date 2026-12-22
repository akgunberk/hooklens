import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { createMockRoutes } from './routes.js';

const app = new Hono();
app.route('/mock', createMockRoutes());

interface PostDestinationOptions {
  fail?: number | string;
  attempt?: number | string;
}

async function postDestination(options: PostDestinationOptions = {}): Promise<Response> {
  const query = options.fail === undefined ? '' : `?fail=${encodeURIComponent(options.fail)}`;
  const headers = new Headers();
  if (options.attempt !== undefined) {
    headers.set('X-Hooklens-Attempt', String(options.attempt));
  }

  return app.request(`/mock/destination${query}`, { method: 'POST', headers });
}

describe('POST /mock/destination', () => {
  it('returns 200 with received=true when fail is omitted', async () => {
    const response = await postDestination();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
  });

  it.each([
    { fail: 1, attempt: 1 },
    { fail: 2, attempt: 1 },
    { fail: 2, attempt: 2 },
    { fail: 3, attempt: 2 },
  ])(
    'returns 500 with simulatedFailure=true while attempt=$attempt is within fail=$fail',
    async ({ fail, attempt }) => {
      const response = await postDestination({ fail, attempt });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ received: false, simulatedFailure: true });
    },
  );

  it.each([
    { fail: 0, attempt: 1 },
    { fail: 2, attempt: 3 },
    { fail: 100, attempt: 101 },
  ])(
    'returns 200 with received=true once attempt=$attempt exceeds fail=$fail',
    async ({ fail, attempt }) => {
      const response = await postDestination({ fail, attempt });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ received: true });
    },
  );

  it('caps fail at 100 so the demo cannot simulate endless retries', async () => {
    const atCap = await postDestination({ fail: 150, attempt: 100 });
    const pastCap = await postDestination({ fail: 150, attempt: 101 });

    expect(atCap.status).toBe(500);
    expect(await atCap.json()).toEqual({ received: false, simulatedFailure: true });
    expect(pastCap.status).toBe(200);
    expect(await pastCap.json()).toEqual({ received: true });
  });

  it.each(['abc', '-1', '2.5', ''])('treats invalid fail=%j as 0 and returns 200', async (fail) => {
    const response = await postDestination({ fail, attempt: 1 });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
  });

  it('defaults a missing attempt header to attempt 1', async () => {
    const response = await postDestination({ fail: 1 });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ received: false, simulatedFailure: true });
  });

  it.each(['abc', '0', '-1', ''])('treats invalid attempt=%j as attempt 1', async (attempt) => {
    const response = await postDestination({ fail: 1, attempt });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ received: false, simulatedFailure: true });
  });
});
