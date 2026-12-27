import { sourcesTable, type Database } from '@hooklens/db';
import {
  decryptSecret,
  REALTIME_CHANNEL,
  verifyWebhookSignature,
  type RealtimeMessage,
} from '@hooklens/shared';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Redis } from 'ioredis';
import type { ApiEnv } from '../env.js';
import { enqueueDelivery, type DeliveryQueue } from '../queue.js';
import { checkIngestRateLimit } from './rate-limit.js';
import { storeIngestEvent } from './service.js';

export interface IngestRouteDeps {
  db: Database;
  redis: Redis;
  deliveryQueue: DeliveryQueue;
  env: ApiEnv;
}

export const INVALID_REQUEST = {
  error: { code: 'INVALID_REQUEST', message: 'Invalid request' },
} as const;

export const INVALID_SIGNATURE = {
  error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature' },
} as const;

export const PAYLOAD_TOO_LARGE_BODY = {
  error: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' },
} as const;

export const RATE_LIMITED_BODY = {
  error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Rate limit exceeded' },
} as const;

export const INGEST_BODY_LIMIT_BYTES = 256 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveEventType(headerValue: string | undefined, payload: unknown): string {
  const fromHeader = headerValue?.trim();
  if (fromHeader !== undefined && fromHeader.length > 0) {
    return fromHeader;
  }

  if (isRecord(payload) && typeof payload.type === 'string') {
    const fromPayload = payload.type.trim();
    if (fromPayload.length > 0) {
      return fromPayload;
    }
  }

  return 'unknown';
}

export function createIngestRoutes({ db, redis, deliveryQueue, env }: IngestRouteDeps) {
  const routes = new Hono();
  const encryptionKey = Buffer.from(env.SECRETS_ENCRYPTION_KEY, 'base64');

  routes.post(
    '/:ingestToken',
    bodyLimit({
      maxSize: INGEST_BODY_LIMIT_BYTES,
      onError: (c) => c.json(PAYLOAD_TOO_LARGE_BODY, 413),
    }),
    async (c) => {
      const ingestToken = c.req.param('ingestToken');
      if (ingestToken.length === 0) {
        return c.json(INVALID_SIGNATURE, 401);
      }

      const [source] = await db
        .select({
          id: sourcesTable.id,
          destinationUrl: sourcesTable.destinationUrl,
          signingSecretCiphertext: sourcesTable.signingSecretCiphertext,
        })
        .from(sourcesTable)
        .where(eq(sourcesTable.ingestToken, ingestToken))
        .limit(1);

      if (source === undefined) {
        return c.json(INVALID_SIGNATURE, 401);
      }

      const rawBody = await c.req.text();
      const secret = decryptSecret(source.signingSecretCiphertext, encryptionKey);
      const verification = verifyWebhookSignature({
        secret,
        header: c.req.header('X-Hooklens-Signature') ?? '',
        rawBody,
      });

      if (!verification.ok) {
        return c.json(INVALID_SIGNATURE, 401);
      }

      // Only signed requests consume quota; invalid signatures must not be able to
      // exhaust a source's rate limit. Redis failures fail closed (fast 500 via
      // createRedis timeouts + app.onError); quota is never silently skipped.
      const limit = await checkIngestRateLimit(redis, source.id, {
        max: env.INGEST_RATE_LIMIT_MAX,
        windowSeconds: env.INGEST_RATE_LIMIT_WINDOW_SECONDS,
      });

      if (!limit.allowed) {
        c.header('Retry-After', String(limit.retryAfterSeconds));
        return c.json(RATE_LIMITED_BODY, 429);
      }

      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return c.json(INVALID_REQUEST, 400);
      }

      const eventType = resolveEventType(c.req.header('X-Hooklens-Event'), payload);
      const result = await storeIngestEvent(db, {
        sourceId: source.id,
        destinationUrl: source.destinationUrl,
        eventType,
        idempotencyKey: c.req.header('Idempotency-Key')?.trim() ?? null,
        headers: Object.fromEntries(c.req.raw.headers.entries()),
        payload,
        rawBody,
      });

      if (result.duplicate) {
        return c.json({ eventId: result.eventId, duplicate: true }, 200);
      }

      const message: RealtimeMessage = {
        type: 'event.created',
        eventType,
        sourceId: source.id,
        eventId: result.eventId,
        deliveryId: result.deliveryId,
        receivedAt: result.receivedAt.toISOString(),
        status: 'pending',
        sizeBytes: Buffer.byteLength(rawBody),
      };

      try {
        await redis.publish(REALTIME_CHANNEL, JSON.stringify(message));
      } catch (error) {
        const errorMessage =
          error instanceof Error ? `${error.name}: ${error.message}` : 'unknown publish error';
        console.error(`[realtime] event created message failed to be published: ${errorMessage}`);
      }

      await enqueueDelivery(deliveryQueue, result.deliveryId);

      return c.json({ eventId: result.eventId, deliveryId: result.deliveryId }, 202);
    },
  );

  return routes;
}
