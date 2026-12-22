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
  signRawBodyHeader,
} from '@hooklens/shared';
import { UnrecoverableError } from 'bullmq';
import { eq } from 'drizzle-orm';
import type { WorkerEnv } from './env.js';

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

export function createDeliveryProcessor({
  db,
  env,
  fetchImpl = fetch,
}: {
  db: Database;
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
        maxAttempts: deliveriesTable.maxAttempts,
        eventId: eventsTable.id,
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

    const maxAttempts = job.opts.attempts ?? record.maxAttempts;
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
      const responseBody = await response.text();
      responseSnippet = truncate(responseBody, MAX_RESPONSE_SNIPPET_LENGTH);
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

    // Throwing lets BullMQ apply its exponential backoff until attempts are exhausted.
    throw new Error(lastError ?? 'delivery failed');
  };
}
