import { createDb } from '@hooklens/db';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createRealTimeHub } from './stream/service.js';
import { parseEnv } from './env.js';
import { createRedis } from './redis.js';

const DATABASE_URL = 'postgresql://hooklens:hooklens@localhost:5432/hooklens';
const REDIS_URL = 'redis://localhost:6379/1';
const SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const REQUIRED_ENV = { DATABASE_URL, REDIS_URL, SECRETS_ENCRYPTION_KEY };

describe('GET /healthz', () => {
  it('returns a valid health response without connecting to Postgres or Redis', async () => {
    const env = parseEnv(REQUIRED_ENV);
    const { db } = createDb(DATABASE_URL);
    const redis = createRedis(REDIS_URL);
    const deliveryQueue = { add: () => Promise.resolve(undefined) };

    try {
      const response = await createApp({
        realtimeHub: createRealTimeHub(),
        db,
        redis,
        deliveryQueue,
        env,
      }).request('/healthz');

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'ok', service: 'api' });
    } finally {
      redis.disconnect();
    }
  });
});

describe('parseEnv', () => {
  it('applies local defaults when optional variables are missing', () => {
    expect(parseEnv(REQUIRED_ENV)).toEqual({
      NODE_ENV: 'development',
      API_PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
      DATABASE_URL,
      REDIS_URL,
      SECRETS_ENCRYPTION_KEY,
      INGEST_RATE_LIMIT_MAX: 60,
      INGEST_RATE_LIMIT_WINDOW_SECONDS: 60,
      LOGIN_IP_RATE_LIMIT_MAX: 50,
      LOGIN_IP_RATE_LIMIT_WINDOW_SECONDS: 900,
      LOGIN_EMAIL_RATE_LIMIT_MAX: 10,
      LOGIN_EMAIL_RATE_LIMIT_WINDOW_SECONDS: 900,
      DELIVERY_MAX_ATTEMPTS: 4,
      DELIVERY_BACKOFF_MS: 1000,
      DELIVERY_REQUEST_TIMEOUT_MS: 5000,
      SSE_HEARTBEAT_MS: 30000,
    });
  });

  it('coerces valid delivery retry settings', () => {
    const parsed = parseEnv({
      ...REQUIRED_ENV,
      DELIVERY_MAX_ATTEMPTS: '3',
      DELIVERY_BACKOFF_MS: '250',
      DELIVERY_REQUEST_TIMEOUT_MS: '1500',
    });

    expect(parsed.DELIVERY_MAX_ATTEMPTS).toBe(3);
    expect(parsed.DELIVERY_BACKOFF_MS).toBe(250);
    expect(parsed.DELIVERY_REQUEST_TIMEOUT_MS).toBe(1500);
  });

  it('rejects invalid delivery retry settings', () => {
    for (const [name, invalidValue] of [
      ['DELIVERY_MAX_ATTEMPTS', '0'],
      ['DELIVERY_MAX_ATTEMPTS', '11'],
      ['DELIVERY_MAX_ATTEMPTS', '1.5'],
      ['DELIVERY_BACKOFF_MS', '0'],
      ['DELIVERY_BACKOFF_MS', '60001'],
      ['DELIVERY_REQUEST_TIMEOUT_MS', '0'],
      ['DELIVERY_REQUEST_TIMEOUT_MS', '120001'],
    ] as const) {
      expect(() => parseEnv({ ...REQUIRED_ENV, [name]: invalidValue })).toThrow(
        'Invalid API environment',
      );
    }
  });

  it('coerces a valid SSE_HEARTBEAT_MS and rejects invalid ones', () => {
    expect(parseEnv({ ...REQUIRED_ENV, SSE_HEARTBEAT_MS: '15000' }).SSE_HEARTBEAT_MS).toBe(15000);

    for (const invalidValue of ['0', '-1', '1.5', '60001', 'soon']) {
      expect(() => parseEnv({ ...REQUIRED_ENV, SSE_HEARTBEAT_MS: invalidValue })).toThrow(
        'Invalid API environment',
      );
    }
  });

  it('coerces a valid API_PORT string to a number', () => {
    expect(parseEnv({ ...REQUIRED_ENV, API_PORT: '4100' }).API_PORT).toBe(4100);
  });

  it('coerces valid ingest rate limit values', () => {
    const parsed = parseEnv({
      ...REQUIRED_ENV,
      INGEST_RATE_LIMIT_MAX: '120',
      INGEST_RATE_LIMIT_WINDOW_SECONDS: '30',
    });

    expect(parsed.INGEST_RATE_LIMIT_MAX).toBe(120);
    expect(parsed.INGEST_RATE_LIMIT_WINDOW_SECONDS).toBe(30);
  });

  it('rejects invalid ingest rate limit values', () => {
    for (const [name, invalidValue] of [
      ['INGEST_RATE_LIMIT_MAX', '0'],
      ['INGEST_RATE_LIMIT_MAX', '-1'],
      ['INGEST_RATE_LIMIT_MAX', '1.5'],
      ['INGEST_RATE_LIMIT_MAX', '10001'],
      ['INGEST_RATE_LIMIT_WINDOW_SECONDS', '0'],
      ['INGEST_RATE_LIMIT_WINDOW_SECONDS', '3601'],
    ] as const) {
      expect(() => parseEnv({ ...REQUIRED_ENV, [name]: invalidValue })).toThrow(
        'Invalid API environment',
      );
    }
  });

  it('rejects a missing DATABASE_URL', () => {
    expect(() => parseEnv({ REDIS_URL, SECRETS_ENCRYPTION_KEY })).toThrow(
      'Invalid API environment',
    );
  });

  it('rejects a non-Postgres DATABASE_URL', () => {
    expect(() =>
      parseEnv({ ...REQUIRED_ENV, DATABASE_URL: 'http://localhost:5432/hooklens' }),
    ).toThrow('Invalid API environment');
  });

  it('rejects a missing or non-Redis REDIS_URL', () => {
    expect(() => parseEnv({ DATABASE_URL, SECRETS_ENCRYPTION_KEY })).toThrow(
      'Invalid API environment',
    );

    for (const invalidRedisUrl of [
      'http://localhost:6379/0',
      'postgresql://localhost:6379/0',
      'not-a-url',
    ]) {
      expect(() => parseEnv({ ...REQUIRED_ENV, REDIS_URL: invalidRedisUrl })).toThrow(
        'Invalid API environment',
      );
    }
  });

  it('rejects a missing, malformed, or wrong-length SECRETS_ENCRYPTION_KEY', () => {
    expect(() => parseEnv({ DATABASE_URL, REDIS_URL })).toThrow('Invalid API environment');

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
