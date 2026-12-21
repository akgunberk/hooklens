import { sourcesTable, type Database } from '@hooklens/db';
import { decryptSecret, verifyWebhookSignature } from '@hooklens/shared';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ApiEnv } from '../env.js';
import { storeIngestEvent } from './service.js';

export interface IngestRouteDeps {
  db: Database;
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

export function createIngestRoutes({ db, env }: IngestRouteDeps) {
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

      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return c.json(INVALID_REQUEST, 400);
      }

      const result = await storeIngestEvent(db, {
        sourceId: source.id,
        destinationUrl: source.destinationUrl,
        eventType: resolveEventType(c.req.header('X-Hooklens-Event'), payload),
        idempotencyKey: c.req.header('Idempotency-Key')?.trim() ?? null,
        headers: Object.fromEntries(c.req.raw.headers.entries()),
        payload,
        rawBody,
      });

      if (result.duplicate) {
        return c.json({ eventId: result.eventId, duplicate: true }, 200);
      }

      return c.json({ eventId: result.eventId, deliveryId: result.deliveryId }, 202);
    },
  );

  return routes;
}
