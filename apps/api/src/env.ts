import { z } from 'zod';
import type { SessionWithUser } from './auth/service.js';

const postgresUrlSchema = z
  .url()
  .refine(
    (value) => /^postgres(?:ql)?:\/\//.test(value),
    'must be a postgres:// or postgresql:// URL',
  );

const redisUrlSchema = z
  .url()
  .refine((value) => /^rediss?:\/\//i.test(value), 'must be a redis:// or rediss:// URL');

/**
 * Environment is validated once at startup. Invalid configuration fails fast
 * instead of surfacing later as a confusing runtime error.
 */
const encryptionKeySchema = z
  .string()
  .refine(
    (value) =>
      /^[A-Za-z0-9+/]{43}=$/.test(value) &&
      Buffer.from(value, 'base64').toString('base64') === value,
    'must be a canonical base64-encoded 32-byte key',
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  WEB_ORIGIN: z.url().default('http://localhost:3000'),
  DATABASE_URL: postgresUrlSchema,
  REDIS_URL: redisUrlSchema,
  SECRETS_ENCRYPTION_KEY: encryptionKeySchema,
  INGEST_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(60),
  INGEST_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(3_600).default(60),
  LOGIN_IP_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(50),
  LOGIN_IP_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  LOGIN_EMAIL_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(10_000).default(10),
  LOGIN_EMAIL_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(4),
  DELIVERY_BACKOFF_MS: z.coerce.number().int().min(1).max(60_000).default(1000),
  DELIVERY_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1).max(120_000).default(5000),
  SSE_HEARTBEAT_MS: z.coerce.number().int().min(1).max(60_000).default(30_000),
});

export type ApiEnv = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    throw new Error(`Invalid API environment:\n${z.prettifyError(result.error)}`);
  }

  return result.data;
}

export interface AppEnv {
  Variables: {
    session: SessionWithUser;
  };
}
