import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const DATABASE_URL = 'postgresql://hooklens:hooklens@localhost:5432/hooklens';
const REDIS_URL = 'redis://localhost:6379/1';
const SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const REQUIRED_ENV = { DATABASE_URL, REDIS_URL, SECRETS_ENCRYPTION_KEY };

describe('parseEnv', () => {
  it('applies defaults when optional variables are missing', () => {
    expect(parseEnv(REQUIRED_ENV)).toEqual({
      NODE_ENV: 'development',
      WORKER_CONCURRENCY: 5,
      DATABASE_URL,
      REDIS_URL,
      SECRETS_ENCRYPTION_KEY,
      DELIVERY_MAX_ATTEMPTS: 4,
      DELIVERY_BACKOFF_MS: 1000,
      DELIVERY_REQUEST_TIMEOUT_MS: 5000,
    });
  });

  it('coerces valid delivery settings', () => {
    const env = parseEnv({
      ...REQUIRED_ENV,
      WORKER_CONCURRENCY: '2',
      DELIVERY_MAX_ATTEMPTS: '3',
      DELIVERY_BACKOFF_MS: '250',
      DELIVERY_REQUEST_TIMEOUT_MS: '1500',
    });

    expect(env.WORKER_CONCURRENCY).toBe(2);
    expect(env.DELIVERY_MAX_ATTEMPTS).toBe(3);
    expect(env.DELIVERY_BACKOFF_MS).toBe(250);
    expect(env.DELIVERY_REQUEST_TIMEOUT_MS).toBe(1500);
  });

  it('rejects invalid concurrency and delivery settings', () => {
    for (const [name, value] of [
      ['WORKER_CONCURRENCY', '0'],
      ['DELIVERY_MAX_ATTEMPTS', '0'],
      ['DELIVERY_MAX_ATTEMPTS', '11'],
      ['DELIVERY_BACKOFF_MS', '0'],
      ['DELIVERY_BACKOFF_MS', '60001'],
      ['DELIVERY_REQUEST_TIMEOUT_MS', '0'],
      ['DELIVERY_REQUEST_TIMEOUT_MS', '120001'],
    ] as const) {
      expect(() => parseEnv({ ...REQUIRED_ENV, [name]: value })).toThrow(
        'Invalid worker environment',
      );
    }
  });

  it('rejects missing required infrastructure settings', () => {
    expect(() => parseEnv({})).toThrow('Invalid worker environment');
  });
});
