import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  deliveriesTable,
  deliveryAttemptsTable,
  eventsTable,
  sessionsTable,
  sourcesTable,
  usersTable,
} from './schema.js';
import { createTestDb, truncateAllTables } from './testing.js';

const { db, client } = createTestDb();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DESTINATION_URL = 'http://localhost:4000/mock/destination?fail=2';

function first<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) {
    throw new Error('expected query to return a row');
  }
  return row;
}

async function insertUser() {
  return first(
    await db
      .insert(usersTable)
      .values({
        email: 'owner@example.test',
        name: 'Owner',
        passwordHash: 'not-a-real-password-hash',
      })
      .returning(),
  );
}

async function insertSource(userId: string, ingestToken: string, name = 'Payments') {
  return first(
    await db
      .insert(sourcesTable)
      .values({
        userId,
        name,
        ingestToken,
        signingSecretCiphertext: 'not-a-real-ciphertext',
        destinationUrl: DESTINATION_URL,
      })
      .returning(),
  );
}

async function insertEvent(sourceId: string, idempotencyKey: string | null = null) {
  return first(
    await db
      .insert(eventsTable)
      .values({
        sourceId,
        eventType: 'invoice.paid',
        idempotencyKey,
        headers: { 'content-type': 'application/json' },
        payload: { id: 'evt_1', amount: 4200 },
        rawBody: '{"id":"evt_1","amount":4200}',
        sizeBytes: 29,
      })
      .returning(),
  );
}

async function insertDelivery(eventId: string, replayOfDeliveryId: string | null = null) {
  return first(
    await db
      .insert(deliveriesTable)
      .values({ eventId, destinationUrl: DESTINATION_URL, replayOfDeliveryId })
      .returning(),
  );
}

async function seedEventGraph() {
  const user = await insertUser();
  const source = await insertSource(user.id, 'ingest-token-1');
  const event = await insertEvent(source.id, 'event-key-1');
  const delivery = await insertDelivery(event.id);

  return { user, source, event, delivery };
}

describe('database schema integration', () => {
  beforeEach(async () => {
    await truncateAllTables(db);
  });

  afterAll(async () => {
    await client.end();
  });

  it('applies UUID and delivery defaults from the database', async () => {
    const { event, delivery } = await seedEventGraph();

    expect(delivery.id).toMatch(UUID_PATTERN);
    expect(delivery.eventId).toBe(event.id);
    expect(delivery.status).toBe('pending');
    expect(delivery.attemptCount).toBe(0);
    expect(delivery.maxAttempts).toBe(4);
    expect(delivery.nextAttemptAt).toBeNull();
    expect(delivery.replayOfDeliveryId).toBeNull();
    expect(delivery.createdAt).toBeInstanceOf(Date);
    expect(delivery.updatedAt).toBeInstanceOf(Date);
  });

  it('rejects a duplicate non-null idempotency key for the same source', async () => {
    const user = await insertUser();
    const source = await insertSource(user.id, 'ingest-token-1');

    await insertEvent(source.id, 'duplicate-key');
    await expect(insertEvent(source.id, 'duplicate-key')).rejects.toThrow();

    const rows = await db.select({ id: eventsTable.id }).from(eventsTable);
    expect(rows).toHaveLength(1);
  });

  it('allows the same idempotency key on different sources and multiple NULL keys on one source', async () => {
    const user = await insertUser();
    const sourceA = await insertSource(user.id, 'ingest-token-a', 'Source A');
    const sourceB = await insertSource(user.id, 'ingest-token-b', 'Source B');

    await insertEvent(sourceA.id, 'shared-key');
    await insertEvent(sourceB.id, 'shared-key');
    await insertEvent(sourceA.id, null);
    await insertEvent(sourceA.id, null);
    await insertEvent(sourceA.id, null);

    const rows = await db.select({ id: eventsTable.id }).from(eventsTable);
    expect(rows).toHaveLength(5);
  });

  it('cascades deletes from users through sessions, sources, events, deliveries, and attempts', async () => {
    const { user, delivery } = await seedEventGraph();

    await db.insert(sessionsTable).values({
      userId: user.id,
      tokenHash: 'hashed-session-token',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(deliveryAttemptsTable).values({
      deliveryId: delivery.id,
      attemptNumber: 1,
      statusCode: 500,
    });

    await db.delete(usersTable).where(eq(usersTable.id, user.id));

    expect(await db.select().from(sessionsTable)).toHaveLength(0);
    expect(await db.select().from(sourcesTable)).toHaveLength(0);
    expect(await db.select().from(eventsTable)).toHaveLength(0);
    expect(await db.select().from(deliveriesTable)).toHaveLength(0);
    expect(await db.select().from(deliveryAttemptsTable)).toHaveLength(0);
  });

  it('sets replay_of_delivery_id to NULL when the original delivery is deleted', async () => {
    const { event, delivery: original } = await seedEventGraph();
    const replay = await insertDelivery(event.id, original.id);

    expect(replay.replayOfDeliveryId).toBe(original.id);

    await db.delete(deliveriesTable).where(eq(deliveriesTable.id, original.id));

    const updated = first(
      await db.select().from(deliveriesTable).where(eq(deliveriesTable.id, replay.id)),
    );
    expect(updated.replayOfDeliveryId).toBeNull();
  });

  it('rejects duplicate attempt numbers per delivery and allows the next attempt', async () => {
    const { delivery } = await seedEventGraph();

    await db.insert(deliveryAttemptsTable).values({
      deliveryId: delivery.id,
      attemptNumber: 1,
      statusCode: 500,
    });
    await expect(
      db.insert(deliveryAttemptsTable).values({
        deliveryId: delivery.id,
        attemptNumber: 1,
        statusCode: 500,
      }),
    ).rejects.toThrow();

    await db.insert(deliveryAttemptsTable).values({
      deliveryId: delivery.id,
      attemptNumber: 2,
      statusCode: 200,
      durationMs: 42,
    });

    const attempts = await db.select().from(deliveryAttemptsTable);
    expect(attempts).toHaveLength(2);
  });

  it('rejects a source without a destination URL at the database level', async () => {
    const user = await insertUser();

    await expect(
      db.execute(sql`
        INSERT INTO sources (user_id, name, ingest_token, signing_secret_ciphertext)
        VALUES (${user.id}, 'No destination', 'ingest-token-missing', 'ciphertext')
      `),
    ).rejects.toThrow();
  });

  it('rejects unknown delivery statuses at the database level', async () => {
    const { delivery } = await seedEventGraph();

    await expect(
      db.execute(sql`UPDATE deliveries SET status = 'bogus' WHERE id = ${delivery.id}`),
    ).rejects.toThrow();
  });
});
