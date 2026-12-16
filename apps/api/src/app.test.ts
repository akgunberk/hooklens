import { createDb } from '@hooklens/db';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { parseEnv } from './env.js';

const DATABASE_URL = 'postgresql://hooklens:hooklens@localhost:5432/hooklens';
const SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const REQUIRED_ENV = { DATABASE_URL, SECRETS_ENCRYPTION_KEY };

describe('GET /healthz', () => {
  it('returns a valid health response', async () => {
    const env = parseEnv(REQUIRED_ENV);
    const { db } = createDb(DATABASE_URL);
    const response = await createApp({ db, env }).request('/healthz');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', service: 'api' });
  });
});

describe('parseEnv', () => {
  it('applies local defaults when optional variables are missing', () => {
    expect(parseEnv(REQUIRED_ENV)).toEqual({
      NODE_ENV: 'development',
      API_PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
      DATABASE_URL,
      SECRETS_ENCRYPTION_KEY,
    });
  });

  it('coerces a valid API_PORT string to a number', () => {
    expect(parseEnv({ ...REQUIRED_ENV, API_PORT: '4100' }).API_PORT).toBe(4100);
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => parseEnv({ SECRETS_ENCRYPTION_KEY })).toThrow('Invalid API environment');
  });

  it('rejects a non-Postgres DATABASE_URL', () => {
    expect(() =>
      parseEnv({ ...REQUIRED_ENV, DATABASE_URL: 'http://localhost:5432/hooklens' }),
    ).toThrow('Invalid API environment');
  });

  it('rejects a missing, malformed, or wrong-length SECRETS_ENCRYPTION_KEY', () => {
    expect(() => parseEnv({ DATABASE_URL })).toThrow('Invalid API environment');

    for (const invalidKey of [
      'not-a-key',
      Buffer.alloc(16, 1).toString('base64'),
      Buffer.alloc(31, 1).toString('base64'),
      Buffer.alloc(33, 1).toString('base64'),
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB=',
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    ]) {
      expect(() => parseEnv({ ...REQUIRED_ENV, SECRETS_ENCRYPTION_KEY: invalidKey })).toThrow(
        'Invalid API environment',
      );
    }
  });

  it('rejects an invalid API_PORT', () => {
    expect(() => parseEnv({ ...REQUIRED_ENV, API_PORT: 'not-a-port' })).toThrow(
      'Invalid API environment',
    );
  });

  it('rejects an invalid WEB_ORIGIN', () => {
    expect(() => parseEnv({ ...REQUIRED_ENV, WEB_ORIGIN: 'not-a-url' })).toThrow(
      'Invalid API environment',
    );
  });
});
