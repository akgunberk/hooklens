import { createDb } from '@hooklens/db';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { parseEnv } from './env.js';

const DATABASE_URL = 'postgresql://hooklens:hooklens@localhost:5432/hooklens';

describe('GET /healthz', () => {
  it('returns a valid health response', async () => {
    const env = parseEnv({ DATABASE_URL });
    const { db } = createDb(DATABASE_URL);
    const response = await createApp({ db, env }).request('/healthz');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', service: 'api' });
  });
});

describe('parseEnv', () => {
  it('applies local defaults when optional variables are missing', () => {
    expect(parseEnv({ DATABASE_URL })).toEqual({
      NODE_ENV: 'development',
      API_PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
      DATABASE_URL,
    });
  });

  it('coerces a valid API_PORT string to a number', () => {
    expect(parseEnv({ DATABASE_URL, API_PORT: '4100' }).API_PORT).toBe(4100);
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => parseEnv({})).toThrow('Invalid API environment');
  });

  it('rejects a non-Postgres DATABASE_URL', () => {
    expect(() => parseEnv({ DATABASE_URL: 'http://localhost:5432/hooklens' })).toThrow(
      'Invalid API environment',
    );
  });

  it('rejects an invalid API_PORT', () => {
    expect(() => parseEnv({ DATABASE_URL, API_PORT: 'not-a-port' })).toThrow(
      'Invalid API environment',
    );
  });

  it('rejects an invalid WEB_ORIGIN', () => {
    expect(() => parseEnv({ DATABASE_URL, WEB_ORIGIN: 'not-a-url' })).toThrow(
      'Invalid API environment',
    );
  });
});
