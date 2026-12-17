import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

export const usersTable = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type User = typeof usersTable.$inferSelect;

export const sessionsTable = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export type Session = typeof sessionsTable.$inferSelect;

export const sourcesTable = pgTable(
  'sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    ingestToken: text('ingest_token').notNull().unique(),
    signingSecretCiphertext: text('signing_secret_ciphertext').notNull(),
    destinationUrl: text('destination_url').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('sources_user_id_idx').on(table.userId)],
);

export type Source = typeof sourcesTable.$inferSelect;

export const eventsTable = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => sourcesTable.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    idempotencyKey: text('idempotency_key'),
    headers: jsonb('headers').notNull(),
    payload: jsonb('payload').notNull(),
    rawBody: text('raw_body').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('events_source_id_idempotency_key_unique')
      .on(table.sourceId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} is not null`),
    index('events_source_id_received_at_idx').on(table.sourceId, table.receivedAt.desc()),
    index('events_received_at_idx').on(table.receivedAt.desc()),
  ],
);

export type Event = typeof eventsTable.$inferSelect;

export const deliveryStatusEnum = pgEnum('delivery_status', [
  'pending',
  'delivering',
  'retrying',
  'delivered',
  'failed',
]);

export const deliveriesTable = pgTable(
  'deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => eventsTable.id, { onDelete: 'cascade' }),
    destinationUrl: text('destination_url').notNull(),
    status: deliveryStatusEnum('status').notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(4),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastError: text('last_error'),
    replayOfDeliveryId: uuid('replay_of_delivery_id').references(
      (): AnyPgColumn => deliveriesTable.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('deliveries_event_id_created_at_idx').on(table.eventId, table.createdAt.desc()),
    index('deliveries_status_next_attempt_at_idx').on(table.status, table.nextAttemptAt),
  ],
);

export type Delivery = typeof deliveriesTable.$inferSelect;

export const deliveryAttemptsTable = pgTable(
  'delivery_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deliveryId: uuid('delivery_id')
      .notNull()
      .references(() => deliveriesTable.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    statusCode: integer('status_code'),
    error: text('error'),
    durationMs: integer('duration_ms'),
    responseSnippet: text('response_snippet'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('delivery_attempts_delivery_id_attempt_number_unique').on(
      table.deliveryId,
      table.attemptNumber,
    ),
  ],
);

export type DeliveryAttempt = typeof deliveryAttemptsTable.$inferSelect;
