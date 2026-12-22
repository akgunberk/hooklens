import { describe, expect, it } from 'vitest';
import {
  deliveryAttemptSchema,
  deliveryDetailSchema,
  deliveryStatusSchema,
  eventCursorSchema,
  eventDetailSchema,
  eventListQuerySchema,
  eventListItemSchema,
  overviewSchema,
} from './events.js';

const EVENT_ID = 'f30e245f-34da-4a67-aaf0-e26325af32e7';
const SOURCE_ID = '6f9f5c0e-4a12-4d2f-9a8a-2c2e1a9f0b11';
const DELIVERY_ID = '2a7c9e0b-3f4d-4c5e-8a6b-7d8e9f0a1b2c';
const ATTEMPT_ID = '9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const ISO = '2026-12-17T10:00:00.000Z';
const LATER_ISO = '2026-12-17T10:00:05.000Z';

const validAttempt = {
  id: ATTEMPT_ID,
  attemptNumber: 1,
  statusCode: 500,
  error: 'HTTP 500',
  durationMs: 42,
  responseSnippet: '{"error":"boom"}',
  requestedAt: ISO,
  completedAt: LATER_ISO,
};

const validDelivery = {
  id: DELIVERY_ID,
  status: 'retrying',
  destinationUrl: 'http://localhost:4000/mock/destination?fail=2',
  attemptCount: 1,
  maxAttempts: 4,
  nextAttemptAt: LATER_ISO,
  lastError: 'HTTP 500',
  replayOfDeliveryId: null,
  createdAt: ISO,
  updatedAt: LATER_ISO,
  attempts: [validAttempt],
};

const validListItem = {
  id: EVENT_ID,
  sourceId: SOURCE_ID,
  sourceName: 'Payments',
  eventType: 'invoice.paid',
  status: 'retrying',
  receivedAt: ISO,
  sizeBytes: 28,
  attemptCount: 1,
  deliveryId: DELIVERY_ID,
};

const validDetail = {
  ...validListItem,
  idempotencyKey: 'idem-1',
  headers: { 'content-type': 'application/json' },
  payload: { id: 'evt_1', amount: 4200 },
  rawBody: '{"id":"evt_1","amount":4200}',
  deliveries: [validDelivery],
};

describe('deliveryStatusSchema', () => {
  it.each(['pending', 'delivering', 'retrying', 'delivered', 'failed'])('accepts %s', (status) => {
    expect(deliveryStatusSchema.parse(status)).toBe(status);
  });

  it.each(['', 'sent', 'PENDING', null])('rejects %j', (status) => {
    expect(deliveryStatusSchema.safeParse(status).success).toBe(false);
  });
});

describe('deliveryAttemptSchema and deliveryDetailSchema', () => {
  it('parses attempts with nullable completion fields', () => {
    expect(deliveryAttemptSchema.parse(validAttempt)).toEqual(validAttempt);
    expect(
      deliveryAttemptSchema.parse({
        ...validAttempt,
        statusCode: null,
        error: 'TimeoutError: timed out',
        durationMs: null,
        responseSnippet: null,
        completedAt: null,
      }),
    ).toMatchObject({ statusCode: null, completedAt: null });
  });

  it.each([
    { ...validAttempt, attemptNumber: 0 },
    { ...validAttempt, attemptNumber: 1.5 },
    { ...validAttempt, durationMs: -1 },
    { ...validAttempt, requestedAt: '2026-12-17' },
    { ...validAttempt, id: 'not-a-uuid' },
  ])('rejects invalid attempt %#', (attempt) => {
    expect(deliveryAttemptSchema.safeParse(attempt).success).toBe(false);
  });

  it('parses a delivery with attempts and strips extra fields', () => {
    const parsed = deliveryDetailSchema.parse({ ...validDelivery, signingSecret: 'leak' });

    expect(parsed).toEqual(validDelivery);
    expect(parsed).not.toHaveProperty('signingSecret');
  });

  it.each([
    { ...validDelivery, status: 'unknown' },
    { ...validDelivery, destinationUrl: 'ftp://example.test/hook' },
    { ...validDelivery, maxAttempts: 0 },
    { ...validDelivery, replayOfDeliveryId: 'not-a-uuid' },
    { ...validDelivery, attempts: [{}] },
  ])('rejects invalid delivery %#', (delivery) => {
    expect(deliveryDetailSchema.safeParse(delivery).success).toBe(false);
  });
});

describe('eventListItemSchema and eventDetailSchema', () => {
  it('parses a list item and strips extra fields', () => {
    const parsed = eventListItemSchema.parse({ ...validListItem, rawBody: 'leak' });

    expect(parsed).toEqual(validListItem);
    expect(parsed).not.toHaveProperty('rawBody');
  });

  it.each([
    { ...validListItem, id: 'not-a-uuid' },
    { ...validListItem, sourceId: 'not-a-uuid' },
    { ...validListItem, status: 'sent' },
    { ...validListItem, sizeBytes: -1 },
    { ...validListItem, attemptCount: 1.5 },
    { ...validListItem, deliveryId: 'not-a-uuid' },
    { ...validListItem, receivedAt: 'yesterday' },
  ])('rejects invalid list item %#', (item) => {
    expect(eventListItemSchema.safeParse(item).success).toBe(false);
  });

  it('parses a detail with headers, payload, raw body, and deliveries', () => {
    expect(eventDetailSchema.parse(validDetail)).toEqual(validDetail);
  });

  it.each([
    { ...validDetail, idempotencyKey: 42 },
    { ...validDetail, headers: { 'x-bad': 42 } },
    { ...validDetail, rawBody: 42 },
    { ...validDetail, deliveries: [{ ...validDelivery, attempts: 'not-an-array' }] },
  ])('rejects invalid detail %#', (detail) => {
    expect(eventDetailSchema.safeParse(detail).success).toBe(false);
  });
});

describe('eventListQuerySchema and eventCursorSchema', () => {
  it('applies defaults and strips unknown query fields', () => {
    const parsed = eventListQuerySchema.parse({
      sourceId: SOURCE_ID,
      status: 'failed',
      limit: '50',
      attacker: 'ignored',
    });

    expect(parsed).toEqual({
      sourceId: SOURCE_ID,
      status: 'failed',
      limit: 50,
    });
  });

  it('defaults limit to 30 and accepts an opaque base64url cursor', () => {
    const parsed = eventListQuerySchema.parse({ cursor: 'eyJhIjoxfQ' });

    expect(parsed).toEqual({ limit: 30, cursor: 'eyJhIjoxfQ' });
  });

  it.each([
    { limit: '0' },
    { limit: '101' },
    { limit: '1.5' },
    { limit: 'abc' },
    { limit: '' },
    { status: 'sent' },
    { sourceId: 'not-a-uuid' },
    { cursor: '' },
    { cursor: 'not a base64url cursor' },
    { cursor: 'A'.repeat(513) },
  ])('rejects invalid query %#', (query) => {
    expect(eventListQuerySchema.safeParse(query).success).toBe(false);
  });

  it('parses a cursor payload and rejects invalid payloads', () => {
    expect(eventCursorSchema.parse({ receivedAt: ISO, id: EVENT_ID })).toEqual({
      receivedAt: ISO,
      id: EVENT_ID,
    });
    expect(
      eventCursorSchema.parse({ receivedAt: '2026-12-17T10:00:00.123456Z', id: EVENT_ID }),
    ).toEqual({ receivedAt: '2026-12-17T10:00:00.123456Z', id: EVENT_ID });
    expect(eventCursorSchema.safeParse({ receivedAt: '2026-12-17', id: EVENT_ID }).success).toBe(
      false,
    );
    expect(eventCursorSchema.safeParse({ receivedAt: ISO, id: 'not-a-uuid' }).success).toBe(false);
  });
});

describe('overviewSchema', () => {
  it('parses counts, total, and recent events', () => {
    const overview = {
      totalEvents: 1,
      counts: {
        pending: 0,
        delivering: 0,
        retrying: 1,
        delivered: 0,
        failed: 0,
      },
      recentEvents: [validListItem],
    };

    expect(overviewSchema.parse(overview)).toEqual(overview);
  });

  it('rejects negative counts and missing status buckets', () => {
    expect(
      overviewSchema.safeParse({
        totalEvents: -1,
        counts: {
          pending: 0,
          delivering: 0,
          retrying: 0,
          delivered: 0,
          failed: 0,
        },
        recentEvents: [],
      }).success,
    ).toBe(false);

    expect(
      overviewSchema.safeParse({
        totalEvents: 0,
        counts: { pending: 0 },
        recentEvents: [],
      }).success,
    ).toBe(false);
  });
});
