import { deliveriesTable, eventsTable, sourcesTable, usersTable } from '@hooklens/db';
import { createTestDb, truncateAllTables } from '@hooklens/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { storeIngestEvent, type StoreIngestEventInput } from './service.js';

const { db, client } = createTestDb();
const DESTINATION_URL = 'http://localhost:4000/mock/destination?fail=2';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function insertUser() {
  const [user] = await db
    .insert(usersTable)
    .values({
      email: 'owner@example.test',
      name: 'Owner',
      passwordHash: 'not-a-real-password-hash',
    })
    .returning({ id: usersTable.id });

  if (user === undefined) {
    throw new Error('expected user insert to return a row');
  }
  return user;
}

async function insertSource(
  userId: string,
  ingestToken: string,
  name = 'Payments',
  destinationUrl = DESTINATION_URL,
) {
  const [source] = await db
    .insert(sourcesTable)
    .values({
      userId,
      name,
      ingestToken,
      signingSecretCiphertext: 'not-used-by-the-store-service',
      destinationUrl,
    })
    .returning({ id: sourcesTable.id });

  if (source === undefined) {
    throw new Error('expected source insert to return a row');
  }
  return source;
}

function makeInput(
  sourceId: string,
  overrides: {
    idempotencyKey?: string | null;
    rawBody?: string;
    payload?: unknown;
    eventType?: string;
    headers?: Record<string, string>;
    destinationUrl?: string;
  } = {},
): StoreIngestEventInput {
  const rawBody = overrides.rawBody ?? '{"id":"evt_1","amount":4200}';
  return {
    sourceId,
    destinationUrl: overrides.destinationUrl ?? DESTINATION_URL,
    eventType: overrides.eventType ?? 'invoice.paid',
    idempotencyKey: overrides.idempotencyKey ?? null,
    headers: overrides.headers ?? { 'content-type': 'application/json' },
    payload: overrides.payload ?? { id: 'evt_1', amount: 4200 },
    rawBody,
  };
}

beforeEach(async () => {
  await truncateAllTables(db);
});

afterAll(async () => {
  await client.end();
});

describe('storeIngestEvent', () => {
  it('stores an event and a pending delivery when no idempotency key is supplied', async () => {
    const user = await insertUser();
    const source = await insertSource(user.id, 'ingest-token-1');
    const rawBody = '{"id":"evt_1","note":"Zoë"}';
    const payload = { id: 'evt_1', note: 'Zoë' };
    const headers = { 'content-type': 'application/json', 'x-custom': 'kept' };

    const result = await storeIngestEvent(
      db,
      makeInput(source.id, { idempotencyKey: null, rawBody, payload, headers }),
    );

    expect(result.duplicate).toBe(false);
    if (result.duplicate) {
      throw new Error('expected a new event');
    }
    expect(result.eventId).toMatch(UUID_PATTERN);
    expect(result.deliveryId).toMatch(UUID_PATTERN);

    const [event] = await db.select().from(eventsTable).where(eq(eventsTable.id, result.eventId));
    expect(event).toMatchObject({
      id: result.eventId,
      sourceId: source.id,
      eventType: 'invoice.paid',
      idempotencyKey: null,
      rawBody,
      payload,
      headers,
      sizeBytes: Buffer.byteLength(rawBody, 'utf8'),
    });
    expect(event?.sizeBytes).toBeGreaterThan(rawBody.length);

    const [delivery] = await db
      .select()
      .from(deliveriesTable)
      .where(eq(deliveriesTable.id, result.deliveryId));
    expect(delivery).toMatchObject({
      id: result.deliveryId,
      eventId: result.eventId,
      destinationUrl: DESTINATION_URL,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 4,
    });
  });

  it('returns the existing event for a duplicate idempotency key and creates no new delivery', async () => {
    const user = await insertUser();
    const source = await insertSource(user.id, 'ingest-token-1');

    const first = await storeIngestEvent(
      db,
      makeInput(source.id, { idempotencyKey: 'event-key-1' }),
    );
    const duplicate = await storeIngestEvent(
      db,
      makeInput(source.id, {
        idempotencyKey: '  event-key-1  ',
        rawBody: '{"id":"different-body"}',
        payload: { id: 'different-body' },
      }),
    );

    expect(first.duplicate).toBe(false);
    expect(duplicate).toEqual({
      duplicate: true,
      eventId: first.eventId,
      deliveryId: null,
    });
    expect(await db.select().from(eventsTable)).toHaveLength(1);
    expect(await db.select().from(deliveriesTable)).toHaveLength(1);

    const [stored] = await db.select().from(eventsTable).where(eq(eventsTable.id, first.eventId));
    expect(stored?.rawBody).toBe('{"id":"evt_1","amount":4200}');
  });

  it('treats empty and whitespace-only idempotency keys as absent', async () => {
    const user = await insertUser();
    const source = await insertSource(user.id, 'ingest-token-1');

    const emptyKey = await storeIngestEvent(db, makeInput(source.id, { idempotencyKey: '' }));
    const whitespaceKey = await storeIngestEvent(
      db,
      makeInput(source.id, { idempotencyKey: '   ' }),
    );

    expect(emptyKey.duplicate).toBe(false);
    expect(whitespaceKey.duplicate).toBe(false);
    expect(await db.select().from(eventsTable)).toHaveLength(2);
    expect(await db.select().from(deliveriesTable)).toHaveLength(2);
  });

  it('allows the same idempotency key on different sources', async () => {
    const user = await insertUser();
    const firstSource = await insertSource(user.id, 'ingest-token-1');
    const secondDestination = 'http://localhost:4000/other';
    const secondSource = await insertSource(user.id, 'ingest-token-2', 'GitHub', secondDestination);

    const first = await storeIngestEvent(
      db,
      makeInput(firstSource.id, { idempotencyKey: 'shared-key' }),
    );
    const second = await storeIngestEvent(
      db,
      makeInput(secondSource.id, {
        idempotencyKey: 'shared-key',
        destinationUrl: secondDestination,
      }),
    );

    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(false);
    expect(second.eventId).not.toBe(first.eventId);
    expect(await db.select().from(eventsTable)).toHaveLength(2);
    const deliveries = await db.select().from(deliveriesTable);
    expect(deliveries).toHaveLength(2);
    expect(deliveries.map((delivery) => delivery.destinationUrl).sort()).toEqual(
      [DESTINATION_URL, secondDestination].sort(),
    );
  });

  it('resolves concurrent duplicate requests to one new event and one duplicate', async () => {
    const user = await insertUser();
    const source = await insertSource(user.id, 'ingest-token-1');
    const input = makeInput(source.id, { idempotencyKey: 'race-key-1' });

    const results = await Promise.all([storeIngestEvent(db, input), storeIngestEvent(db, input)]);

    const created = results.filter((result) => !result.duplicate);
    const duplicates = results.filter((result) => result.duplicate);
    expect(created).toHaveLength(1);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]?.eventId).toBe(created[0]?.eventId);
    expect(await db.select().from(eventsTable)).toHaveLength(1);
    expect(await db.select().from(deliveriesTable)).toHaveLength(1);
  });
});
