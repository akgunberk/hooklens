import { deliveriesTable, eventsTable, type Database } from '@hooklens/db';
import { and, eq } from 'drizzle-orm';

export interface StoreIngestEventInput {
  sourceId: string;
  destinationUrl: string;
  eventType: string;
  idempotencyKey: string | null;
  headers: Record<string, string>;
  payload: unknown;
  rawBody: string;
}

export type StoreIngestEventResult =
  | { duplicate: true; eventId: string; deliveryId: null }
  | { duplicate: false; eventId: string; deliveryId: string; receivedAt: Date; sizeBytes: number };

type DbTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

async function findEventBySourceAndKey(
  tx: DbTransaction,
  sourceId: string,
  idempotencyKey: string,
): Promise<{ id: string } | undefined> {
  const [existing] = await tx
    .select({ id: eventsTable.id })
    .from(eventsTable)
    .where(and(eq(eventsTable.sourceId, sourceId), eq(eventsTable.idempotencyKey, idempotencyKey)))
    .limit(1);

  return existing;
}

function normalizeIdempotencyKey(idempotencyKey: string | null): string | null {
  if (idempotencyKey === null) return null;
  const trimmed = idempotencyKey.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function storeIngestEvent(
  db: Database,
  {
    sourceId,
    destinationUrl,
    eventType,
    idempotencyKey,
    headers,
    payload,
    rawBody,
  }: StoreIngestEventInput,
): Promise<StoreIngestEventResult> {
  const key = normalizeIdempotencyKey(idempotencyKey);

  return db.transaction(async (tx) => {
    if (key !== null) {
      const existing = await findEventBySourceAndKey(tx, sourceId, key);
      if (existing !== undefined) {
        return { duplicate: true, eventId: existing.id, deliveryId: null };
      }
    }

    const [inserted] = await tx
      .insert(eventsTable)
      .values({
        sourceId,
        idempotencyKey: key,
        eventType,
        rawBody,
        headers,
        payload,
        sizeBytes: Buffer.byteLength(rawBody, 'utf8'),
      })
      .onConflictDoNothing()
      .returning({
        eventId: eventsTable.id,
        receivedAt: eventsTable.receivedAt,
        sizeBytes: eventsTable.sizeBytes,
      });

    if (inserted === undefined) {
      if (key === null) {
        throw new Error('unexpected insert conflict without idempotency key');
      }

      const existing = await findEventBySourceAndKey(tx, sourceId, key);
      if (existing === undefined) {
        throw new Error('failed to resolve idempotent event conflict');
      }

      return { duplicate: true, eventId: existing.id, deliveryId: null };
    }

    const [delivery] = await tx
      .insert(deliveriesTable)
      .values({ eventId: inserted.eventId, destinationUrl })
      .returning({ id: deliveriesTable.id });

    if (delivery === undefined) {
      throw new Error('failed to insert delivery');
    }

    return {
      duplicate: false,
      deliveryId: delivery.id,
      ...inserted,
    };
  });
}
