import { sessionsTable, usersTable } from '@hooklens/db';
import { createTestDb, getTestDatabaseUrl, truncateAllTables } from '@hooklens/db/testing';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv } from '../env.js';
import { RATE_LIMITED_BODY } from '../http.js';
import { createRedis } from '../redis.js';
import { INTERNAL_ERROR_BODY } from '../security.js';
import { createRealTimeHub } from '../stream/service.js';
import {
  closeTestRedis,
  createTestRedis,
  flushTestRedis,
  getTestRedisUrl,
} from '../testing/redis.js';
import { fromIp } from '../testing/socket.js';
import { hashPassword } from './password.js';

const { db, client } = createTestDb();
const redis = createTestRedis();
const WEB_ORIGIN = 'http://localhost:3000';
const EMAIL = 'owner@example.test';
const PASSWORD = 'correct horse battery staple';
const IP_LIMIT = 5;
const EMAIL_LIMIT = 3;

const env = parseEnv({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  REDIS_URL: getTestRedisUrl(),
  WEB_ORIGIN,
  SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  LOGIN_IP_RATE_LIMIT_MAX: String(IP_LIMIT),
  LOGIN_EMAIL_RATE_LIMIT_MAX: String(EMAIL_LIMIT),
});
const deliveryQueue = { add: () => Promise.resolve(undefined) };

function createLoginApp(redisClient = redis) {
  return createApp({
    db,
    redis: redisClient,
    realtimeHub: createRealTimeHub(),
    deliveryQueue,
    env,
  });
}
const app = createLoginApp();

interface Attempt {
  email?: string;
  password?: string;
  ip?: string;
  target?: typeof app;
}

async function login({
  email = EMAIL,
  password = PASSWORD,
  ip = '203.0.113.1',
  target = app,
}: Attempt = {}): Promise<Response> {
  return target.request(
    '/api/v1/auth/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: WEB_ORIGIN },
      body: JSON.stringify({ email, password }),
    },
    fromIp(ip),
  );
}

/** One attempt after another, returning the status codes. */
async function statuses(count: number, attempt: (index: number) => Attempt): Promise<number[]> {
  const result: number[] = [];
  for (let index = 0; index < count; index += 1) {
    result.push((await login(attempt(index))).status);
  }
  return result;
}

const wrong = { password: 'wrong password' };
const otherEmail = (index: number) => `nobody${String(index)}@example.test`;

beforeEach(async () => {
  await truncateAllTables(db);
  await flushTestRedis(redis);
  await db
    .insert(usersTable)
    .values({ email: EMAIL, name: 'Owner', passwordHash: await hashPassword(PASSWORD) });
});

afterAll(async () => {
  await closeTestRedis(redis);
  await client.end();
});

describe('login brute-force protection', () => {
  it('limits failures per email across IPs, even for the correct password', async () => {
    await statuses(EMAIL_LIMIT, (i) => ({ ...wrong, ip: `198.51.100.${String(i)}` }));

    const response = await login({ ip: '198.51.100.200' });

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual(RATE_LIMITED_BODY);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('answers the same for an unknown email', async () => {
    const attempts = await statuses(EMAIL_LIMIT + 1, () => ({ ...wrong, email: otherEmail(0) }));

    expect(attempts).toEqual([401, 401, 401, 429]);
  });

  it('limits failures per IP across emails, without affecting other IPs', async () => {
    const attempts = await statuses(IP_LIMIT + 1, (i) => ({ ...wrong, email: otherEmail(i) }));

    expect(attempts).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await login({ ip: '198.51.100.7' })).status).toBe(200);
  });

  it('does not let a blocked IP use up the quota of an email', async () => {
    await statuses(IP_LIMIT, (i) => ({ ...wrong, email: otherEmail(i) }));

    await statuses(EMAIL_LIMIT + 1, () => wrong);

    expect((await login({ ip: '198.51.100.7' })).status).toBe(200);
  });

  it('lets only the limit reach the password check when attempts arrive at once', async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, () => login(wrong)));

    expect(responses.filter((r) => r.status === 401)).toHaveLength(EMAIL_LIMIT);
    expect(responses.filter((r) => r.status === 429)).toHaveLength(20 - EMAIL_LIMIT);
  });

  it('forgets email failures after a successful login', async () => {
    await statuses(EMAIL_LIMIT - 1, () => wrong);
    await login();

    const attempts = await statuses(EMAIL_LIMIT, () => wrong);

    expect(attempts).toEqual([401, 401, 401]);
  });

  it('never counts successful logins against the IP', async () => {
    const attempts = await statuses(IP_LIMIT * 2, () => ({}));

    expect(attempts).toEqual(Array.from({ length: IP_LIMIT * 2 }, () => 200));
  });

  it('fails closed without creating a session when Redis is down', async () => {
    const unavailableRedis = createRedis('redis://127.0.0.1:6399/0');
    unavailableRedis.on('error', () => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await login({ target: createLoginApp(unavailableRedis) });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(INTERNAL_ERROR_BODY);
      expect(await db.select().from(sessionsTable)).toHaveLength(0);
    } finally {
      errorSpy.mockRestore();
      unavailableRedis.disconnect();
    }
  });

  it('still logs in when Redis fails after the password was accepted', async () => {
    const flaky = createTestRedis();
    const realEval = flaky.eval.bind(flaky);
    // Reserving goes through; giving the attempt back (DECR or DEL) does not.
    vi.spyOn(flaky, 'eval').mockImplementation((...args) =>
      String(args[0]).includes('DECR') ? Promise.reject(new Error('lost')) : realEval(...args),
    );
    vi.spyOn(flaky, 'del').mockRejectedValue(new Error('lost'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await login({ target: createLoginApp(flaky) });

      expect(response.status).toBe(200);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
      vi.restoreAllMocks();
      await closeTestRedis(flaky);
    }
  });
});
