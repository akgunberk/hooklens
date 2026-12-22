import { z } from 'zod';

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
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  DATABASE_URL: postgresUrlSchema,
  REDIS_URL: redisUrlSchema,
  SECRETS_ENCRYPTION_KEY: encryptionKeySchema,
  DELIVERY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(4),
  DELIVERY_BACKOFF_MS: z.coerce.number().int().min(1).max(60_000).default(1000),
  DELIVERY_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1).max(120_000).default(5000),
});

export type WorkerEnv = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    throw new Error(`Invalid worker environment:\n${z.prettifyError(result.error)}`);
  }

  return result.data;
}
