import {
  deliveriesTable,
  deliveryAttemptsTable,
  eventsTable,
  sourcesTable,
  type Database,
} from '@hooklens/db';
import {
  computeBackoffDelayMs,
  decryptSecret,
  deliveryJobDataSchema,
  REALTIME_CHANNEL,
  signRawBodyHeader,
  type RealtimeMessage,
} from '@hooklens/shared';
import { UnrecoverableError } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { WorkerEnv } from './env.js';
import type { Redis } from 'ioredis';

const MAX_RESPONSE_SNIPPET_LENGTH = 500;
const MAX_ERROR_LENGTH = 1000;

export interface DeliveryJobLike {
  data: unknown;
  attemptsMade: number;
  opts: { attempts?: number | undefined };
}

export type DeliveryProcessor = (job: DeliveryJobLike) => Promise<void>;

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

/**
 * Reads at most maxLength characters from a response stream, cancelling the rest.
 * Avoids buffering a huge/slow destination body in worker memory.
 */
async function readBoundedText(response: Response, maxLength: number): Promise<string> {
  if (response.body === null) {
    return '';
  }

  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const decoder = new TextDecoder();
  let text = '';
  let truncated = false;

  try {
    while (text.length <= maxLength) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
      if (text.length > maxLength) {
        truncated = true;
        break;
      }
    }
    if (!truncated) {
      text += decoder.decode();
    }
  } finally {
    if (truncated) {
      await reader.cancel();
    }
    reader.releaseLock();
  }

  return text.slice(0, maxLength);
}

async function publishDeliveryUpdate(redis: Redis, message: RealtimeMessage) {
  try {
    await redis.publish(REALTIME_CHANNEL, JSON.stringify(message));
  } catch (error) {
    const errorMessage =
      error instanceof Error ? `${error.name}: ${error.message}` : 'unknown publish error';
    console.error(
      `[realtime] delivery updated message with id: ${message.deliveryId} failed to be published: ${errorMessage}`,
    );
  }
}

export function createDeliveryProcessor({
  db,
  redis,
  env,
  fetchImpl = fetch,
}: {
  db: Database;
  redis: Redis;
  env: WorkerEnv;
  fetchImpl?: typeof fetch;
}): DeliveryProcessor {
  const encryptionKey = Buffer.from(env.SECRETS_ENCRYPTION_KEY, 'base64');

  return async (job) => {
    const parsed = deliveryJobDataSchema.safeParse(job.data);
    if (!parsed.success) {
      throw new UnrecoverableError('invalid delivery job data');
    }

    const { deliveryId } = parsed.data;
    const attemptNumber = job.attemptsMade + 1;

    const [record] = await db
      .select({
        deliveryId: deliveriesTable.id,
        destinationUrl: deliveriesTable.destinationUrl,
        eventId: eventsTable.id,
        sourceId: eventsTable.sourceId,
        eventRawBody: eventsTable.rawBody,
        signingSecretCiphertext: sourcesTable.signingSecretCiphertext,
      })
      .from(deliveriesTable)
      .innerJoin(eventsTable, eq(deliveriesTable.eventId, eventsTable.id))
      .innerJoin(sourcesTable, eq(eventsTable.sourceId, sourcesTable.id))
      .where(eq(deliveriesTable.id, deliveryId))
      .limit(1);

    if (record === undefined) {
      throw new UnrecoverableError(`delivery ${deliveryId} not found`);
    }

    // BullMQ's own attempts setting is the single source of truth for retries;
    // otherwise DB status could say "retrying" while BullMQ marks the job failed.
    const maxAttempts = job.opts.attempts ?? 1;
    const startedAt = new Date();

    const [attempt] = await db
      .insert(deliveryAttemptsTable)
      .values({
        deliveryId,
        attemptNumber,
        requestedAt: startedAt,
      })
      .returning({ id: deliveryAttemptsTable.id });

    if (attempt === undefined) {
      throw new Error('failed to create delivery attempt');
    }

    await db
      .update(deliveriesTable)
      .set({ status: 'delivering', attemptCount: attemptNumber, updatedAt: startedAt })
      .where(eq(deliveriesTable.id, deliveryId));
    await publishDeliveryUpdate(redis, {
      type: 'delivery.updated',
      deliveryId,
      status: 'delivering',
      sourceId: record.sourceId,
      eventId: record.eventId,
      attemptCount: attemptNumber,
      nextAttemptAt: null,
      updatedAt: startedAt.toISOString(),
    });

    let responseStatus: number | null = null;
    let responseSnippet: string | null = null;
    let errorMessage: string | null = null;
    let succeeded = false;

    try {
      const signingSecret = decryptSecret(record.signingSecretCiphertext, encryptionKey);
      const signature = signRawBodyHeader({
        secret: signingSecret,
        rawBody: record.eventRawBody,
      });

      const response = await fetchImpl(record.destinationUrl, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          'X-Hooklens-Event-Id': record.eventId,
          'X-Hooklens-Delivery-Id': deliveryId,
          'X-Hooklens-Attempt': String(attemptNumber),
          'X-Hooklens-Signature': signature,
        },
        body: record.eventRawBody,
        signal: AbortSignal.timeout(env.DELIVERY_REQUEST_TIMEOUT_MS),
      });

      responseStatus = response.status;
      responseSnippet = await readBoundedText(response, MAX_RESPONSE_SNIPPET_LENGTH);
      succeeded = response.ok;
      if (!succeeded) {
        errorMessage = `HTTP ${String(response.status)}`;
      }
    } catch (error) {
      errorMessage =
        error instanceof Error ? `${error.name}: ${error.message}` : 'unknown delivery error';
    }

    const completedAt = new Date();
    const durationMs = completedAt.getTime() - startedAt.getTime();
    const lastError = errorMessage === null ? null : truncate(errorMessage, MAX_ERROR_LENGTH);

    await db
      .update(deliveryAttemptsTable)
      .set({
        statusCode: responseStatus,
        error: lastError,
        durationMs,
        responseSnippet,
        completedAt,
      })
      .where(eq(deliveryAttemptsTable.id, attempt.id));

    if (succeeded) {
      await db
        .update(deliveriesTable)
        .set({
          status: 'delivered',
          attemptCount: attemptNumber,
          lastError: null,
          nextAttemptAt: null,
          updatedAt: completedAt,
        })
        .where(eq(deliveriesTable.id, deliveryId));
      await publishDeliveryUpdate(redis, {
        type: 'delivery.updated',
        deliveryId,
        status: 'delivered',
        sourceId: record.sourceId,
        eventId: record.eventId,
        attemptCount: attemptNumber,
        nextAttemptAt: null,
        updatedAt: completedAt.toISOString(),
      });
      return;
    }

    const willRetry = attemptNumber < maxAttempts;
    const nextAttemptAt = willRetry
      ? new Date(
          completedAt.getTime() + computeBackoffDelayMs(attemptNumber, env.DELIVERY_BACKOFF_MS),
        )
      : null;

    await db
      .update(deliveriesTable)
      .set({
        status: willRetry ? 'retrying' : 'failed',
        attemptCount: attemptNumber,
        lastError,
        nextAttemptAt,
        updatedAt: completedAt,
      })
      .where(eq(deliveriesTable.id, deliveryId));
    await publishDeliveryUpdate(redis, {
      type: 'delivery.updated',
      deliveryId,
      status: willRetry ? 'retrying' : 'failed',
      sourceId: record.sourceId,
      eventId: record.eventId,
      attemptCount: attemptNumber,
      nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
      updatedAt: completedAt.toISOString(),
    });

    // Throwing lets BullMQ apply its exponential backoff until attempts are exhausted.
    throw new Error(lastError ?? 'delivery failed');
  };
}
