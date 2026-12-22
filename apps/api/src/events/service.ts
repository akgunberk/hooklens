import {
  deliveriesTable,
  deliveryAttemptsTable,
  eventsTable,
  sourcesTable,
  type Database,
} from '@hooklens/db';
import {
  eventCursorSchema,
  type DeliveryAttempt,
  type DeliveryDetail,
  type DeliveryStatusCounts,
  type EventCursor,
  type EventDetail,
  type EventListItem,
  type EventListQuery,
  type Overview,
  type ReplayResponse,
} from '@hooklens/shared';
import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { enqueueDelivery, type DeliveryQueue } from '../queue.js';

const storedHeadersSchema = z.record(z.string(), z.string());

export class InvalidEventCursorError extends Error {
  constructor() {
    super('Invalid event cursor');
    this.name = 'InvalidEventCursorError';
  }
}

export function encodeEventCursor(cursor: EventCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeEventCursor(token: string): EventCursor | null {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(token)) return null;

  try {
    const value: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    const parsed = eventCursorSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Ranks deliveries per event newest-first. Joining this subquery with rank = 1
 * gives list filters and rows a single latest delivery without an N+1 query.
 */
function latestDeliveriesByEvent(db: Database) {
  return db
    .select({
      eventId: deliveriesTable.eventId,
      id: deliveriesTable.id,
      status: deliveriesTable.status,
      attemptCount: deliveriesTable.attemptCount,
      rank: sql<number>`row_number() over (partition by ${deliveriesTable.eventId} order by ${deliveriesTable.createdAt} desc, ${deliveriesTable.id} desc)`.as(
        'delivery_rank',
      ),
    })
    .from(deliveriesTable)
    .as('latest_deliveries');
}

export async function listEvents(
  db: Database,
  userId: string,
  query: EventListQuery,
): Promise<{ events: EventListItem[]; nextCursor: string | null }> {
  let cursor: EventCursor | null = null;
  if (query.cursor !== undefined) {
    cursor = decodeEventCursor(query.cursor);
    if (cursor === null) {
      throw new InvalidEventCursorError();
    }
  }
  const latest = latestDeliveriesByEvent(db);
  const rows = await db
    .select({
      id: eventsTable.id,
      sourceId: eventsTable.sourceId,
      sourceName: sourcesTable.name,
      eventType: eventsTable.eventType,
      status: latest.status,
      receivedAt: eventsTable.receivedAt,
      // Postgres keeps microseconds; JS Date only keeps milliseconds. Use this
      // full-precision text in the opaque cursor so page boundaries never skip rows.
      receivedAtCursor: sql<string>`to_char(${eventsTable.receivedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      sizeBytes: eventsTable.sizeBytes,
      attemptCount: latest.attemptCount,
      deliveryId: latest.id,
    })
    .from(eventsTable)
    .innerJoin(sourcesTable, eq(eventsTable.sourceId, sourcesTable.id))
    .innerJoin(latest, and(eq(latest.eventId, eventsTable.id), eq(latest.rank, 1)))
    .where(
      and(
        eq(sourcesTable.userId, userId),
        query.sourceId === undefined ? undefined : eq(eventsTable.sourceId, query.sourceId),
        query.status === undefined ? undefined : eq(latest.status, query.status),
        cursor === null
          ? undefined
          : or(
              sql`${eventsTable.receivedAt} < ${cursor.receivedAt}::timestamptz`,
              and(
                sql`${eventsTable.receivedAt} = ${cursor.receivedAt}::timestamptz`,
                lt(eventsTable.id, cursor.id),
              ),
            ),
      ),
    )
    .orderBy(desc(eventsTable.receivedAt), desc(eventsTable.id))
    .limit(query.limit + 1);

  const hasMore = rows.length > query.limit;
  const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
  const events: EventListItem[] = pageRows.map((row) => ({
    id: row.id,
    sourceId: row.sourceId,
    sourceName: row.sourceName,
    eventType: row.eventType,
    status: row.status,
    receivedAt: row.receivedAt.toISOString(),
    sizeBytes: row.sizeBytes,
    attemptCount: row.attemptCount,
    deliveryId: row.deliveryId,
  }));

  const lastRow = pageRows.at(-1);
  const nextCursor =
    hasMore && lastRow !== undefined
      ? encodeEventCursor({ receivedAt: lastRow.receivedAtCursor, id: lastRow.id })
      : null;

  return { events, nextCursor };
}

export async function getEvent(
  db: Database,
  userId: string,
  eventId: string,
): Promise<EventDetail | null> {
  const [event] = await db
    .select({
      id: eventsTable.id,
      sourceId: eventsTable.sourceId,
      sourceName: sourcesTable.name,
      eventType: eventsTable.eventType,
      idempotencyKey: eventsTable.idempotencyKey,
      headers: eventsTable.headers,
      payload: eventsTable.payload,
      rawBody: eventsTable.rawBody,
      sizeBytes: eventsTable.sizeBytes,
      receivedAt: eventsTable.receivedAt,
    })
    .from(eventsTable)
    .innerJoin(sourcesTable, eq(eventsTable.sourceId, sourcesTable.id))
    .where(and(eq(eventsTable.id, eventId), eq(sourcesTable.userId, userId)))
    .limit(1);

  if (event === undefined) return null;

  const parsedHeaders = storedHeadersSchema.safeParse(event.headers);
  if (!parsedHeaders.success) {
    throw new Error('stored event headers are invalid');
  }

  const deliveryRows = await db
    .select({
      id: deliveriesTable.id,
      status: deliveriesTable.status,
      destinationUrl: deliveriesTable.destinationUrl,
      attemptCount: deliveriesTable.attemptCount,
      maxAttempts: deliveriesTable.maxAttempts,
      nextAttemptAt: deliveriesTable.nextAttemptAt,
      lastError: deliveriesTable.lastError,
      replayOfDeliveryId: deliveriesTable.replayOfDeliveryId,
      createdAt: deliveriesTable.createdAt,
      updatedAt: deliveriesTable.updatedAt,
    })
    .from(deliveriesTable)
    .where(eq(deliveriesTable.eventId, eventId))
    .orderBy(desc(deliveriesTable.createdAt), desc(deliveriesTable.id));

  const latestDelivery = deliveryRows[0];
  if (latestDelivery === undefined) {
    throw new Error('event has no deliveries');
  }

  const attemptRows = await db
    .select({
      id: deliveryAttemptsTable.id,
      deliveryId: deliveryAttemptsTable.deliveryId,
      attemptNumber: deliveryAttemptsTable.attemptNumber,
      statusCode: deliveryAttemptsTable.statusCode,
      error: deliveryAttemptsTable.error,
      durationMs: deliveryAttemptsTable.durationMs,
      responseSnippet: deliveryAttemptsTable.responseSnippet,
      requestedAt: deliveryAttemptsTable.requestedAt,
      completedAt: deliveryAttemptsTable.completedAt,
    })
    .from(deliveryAttemptsTable)
    .where(
      inArray(
        deliveryAttemptsTable.deliveryId,
        deliveryRows.map((delivery) => delivery.id),
      ),
    )
    .orderBy(
      asc(deliveryAttemptsTable.deliveryId),
      asc(deliveryAttemptsTable.attemptNumber),
      asc(deliveryAttemptsTable.id),
    );

  const attemptsByDelivery = new Map<string, DeliveryAttempt[]>();
  for (const attempt of attemptRows) {
    const attempts = attemptsByDelivery.get(attempt.deliveryId) ?? [];
    attempts.push({
      id: attempt.id,
      attemptNumber: attempt.attemptNumber,
      statusCode: attempt.statusCode,
      error: attempt.error,
      durationMs: attempt.durationMs,
      responseSnippet: attempt.responseSnippet,
      requestedAt: attempt.requestedAt.toISOString(),
      completedAt: attempt.completedAt?.toISOString() ?? null,
    });
    attemptsByDelivery.set(attempt.deliveryId, attempts);
  }

  const deliveries: DeliveryDetail[] = deliveryRows.map((delivery) => ({
    id: delivery.id,
    status: delivery.status,
    destinationUrl: delivery.destinationUrl,
    attemptCount: delivery.attemptCount,
    maxAttempts: delivery.maxAttempts,
    nextAttemptAt: delivery.nextAttemptAt?.toISOString() ?? null,
    lastError: delivery.lastError,
    replayOfDeliveryId: delivery.replayOfDeliveryId,
    createdAt: delivery.createdAt.toISOString(),
    updatedAt: delivery.updatedAt.toISOString(),
    attempts: attemptsByDelivery.get(delivery.id) ?? [],
  }));

  return {
    id: event.id,
    sourceId: event.sourceId,
    sourceName: event.sourceName,
    eventType: event.eventType,
    status: latestDelivery.status,
    receivedAt: event.receivedAt.toISOString(),
    sizeBytes: event.sizeBytes,
    attemptCount: latestDelivery.attemptCount,
    deliveryId: latestDelivery.id,
    idempotencyKey: event.idempotencyKey,
    headers: parsedHeaders.data,
    payload: event.payload,
    rawBody: event.rawBody,
    deliveries,
  };
}

export async function replayEvent(
  db: Database,
  userId: string,
  eventId: string,
  queue: DeliveryQueue,
  options: { maxAttempts: number },
): Promise<ReplayResponse | null> {
  const [target] = await db
    .select({ eventId: eventsTable.id, destinationUrl: sourcesTable.destinationUrl })
    .from(eventsTable)
    .innerJoin(sourcesTable, eq(eventsTable.sourceId, sourcesTable.id))
    .where(and(eq(eventsTable.id, eventId), eq(sourcesTable.userId, userId)))
    .limit(1);

  if (target === undefined) return null;

  const deliveryId = await db.transaction(async (tx) => {
    const [latestDelivery] = await tx
      .select({ id: deliveriesTable.id })
      .from(deliveriesTable)
      .where(eq(deliveriesTable.eventId, eventId))
      .orderBy(desc(deliveriesTable.createdAt), desc(deliveriesTable.id))
      .limit(1);

    const [inserted] = await tx
      .insert(deliveriesTable)
      .values({
        eventId,
        destinationUrl: target.destinationUrl,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: options.maxAttempts,
        replayOfDeliveryId: latestDelivery?.id ?? null,
      })
      .returning({ id: deliveriesTable.id });

    if (inserted === undefined) {
      throw new Error('failed to insert replay delivery');
    }

    return inserted.id;
  });

  await enqueueDelivery(queue, deliveryId);

  return { eventId, deliveryId };
}

export async function getOverview(db: Database, userId: string): Promise<Overview> {
  const latest = latestDeliveriesByEvent(db);
  const rows = await db
    .select({
      status: latest.status,
      count: sql<number>`count(*)::int`,
    })
    .from(eventsTable)
    .innerJoin(sourcesTable, eq(eventsTable.sourceId, sourcesTable.id))
    .innerJoin(latest, and(eq(latest.eventId, eventsTable.id), eq(latest.rank, 1)))
    .where(eq(sourcesTable.userId, userId))
    .groupBy(latest.status);

  const counts: DeliveryStatusCounts = {
    pending: 0,
    delivering: 0,
    retrying: 0,
    delivered: 0,
    failed: 0,
  };

  for (const row of rows) {
    counts[row.status] = row.count;
  }

  const totalEvents = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const { events } = await listEvents(db, userId, { limit: 5 });

  return { totalEvents, counts, recentEvents: events };
}
