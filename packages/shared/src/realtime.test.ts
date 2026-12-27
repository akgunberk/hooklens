import { describe, expect, it } from 'vitest';
import { REALTIME_CHANNEL, realtimeMessageSchema } from './realtime.js';

const SOURCE_ID = '6f9f5c0e-4a12-4d2f-9a8a-2c2e1a9f0b11';
const EVENT_ID = 'f30e245f-34da-4a67-aaf0-e26325af32e7';
const DELIVERY_ID = '2a7c9e0b-3f4d-4c5e-8a6b-7d8e9f0a1b2c';
const ISO = '2026-12-17T10:00:00.000Z';
const LATER_ISO = '2026-12-17T10:00:05.000Z';

const validEventCreated = {
  type: 'event.created',
  sourceId: SOURCE_ID,
  eventId: EVENT_ID,
  deliveryId: DELIVERY_ID,
  eventType: 'invoice.paid',
  status: 'pending',
  receivedAt: ISO,
  sizeBytes: 28,
} as const;

const validDeliveryUpdated = {
  type: 'delivery.updated',
  sourceId: SOURCE_ID,
  eventId: EVENT_ID,
  deliveryId: DELIVERY_ID,
  status: 'retrying',
  attemptCount: 1,
  nextAttemptAt: LATER_ISO,
  updatedAt: LATER_ISO,
} as const;

const SENSITIVE_EXTRA_FIELDS = {
  payload: { cardNumber: 'not-for-sse' },
  rawBody: '{"cardNumber":"not-for-sse"}',
  headers: { authorization: 'not-for-sse' },
  injected: 'ignored',
};

describe('realtime channel', () => {
  it('uses a stable channel name', () => {
    expect(REALTIME_CHANNEL).toBe('hooklens:realtime');
  });
});

describe('realtimeMessageSchema — event.created', () => {
  it('accepts a valid message and strips unknown and sensitive fields', () => {
    const parsed = realtimeMessageSchema.parse({
      ...validEventCreated,
      ...SENSITIVE_EXTRA_FIELDS,
    });

    expect(parsed).toEqual(validEventCreated);
    expect(parsed).not.toHaveProperty('payload');
    expect(parsed).not.toHaveProperty('rawBody');
    expect(parsed).not.toHaveProperty('headers');
    expect(parsed).not.toHaveProperty('injected');
  });

  it.each(['delivering', 'retrying', 'delivered', 'failed'])(
    'rejects non-pending status %s',
    (status) => {
      expect(realtimeMessageSchema.safeParse({ ...validEventCreated, status }).success).toBe(false);
    },
  );

  it.each([
    { label: 'missing sourceId', input: { ...validEventCreated, sourceId: undefined } },
    { label: 'missing eventId', input: { ...validEventCreated, eventId: undefined } },
    { label: 'missing deliveryId', input: { ...validEventCreated, deliveryId: undefined } },
    { label: 'missing eventType', input: { ...validEventCreated, eventType: undefined } },
    { label: 'missing status', input: { ...validEventCreated, status: undefined } },
    { label: 'missing receivedAt', input: { ...validEventCreated, receivedAt: undefined } },
    { label: 'missing sizeBytes', input: { ...validEventCreated, sizeBytes: undefined } },
    { label: 'bad sourceId', input: { ...validEventCreated, sourceId: 'not-a-uuid' } },
    { label: 'bad eventId', input: { ...validEventCreated, eventId: 'not-a-uuid' } },
    { label: 'bad deliveryId', input: { ...validEventCreated, deliveryId: 'not-a-uuid' } },
    { label: 'non-string eventType', input: { ...validEventCreated, eventType: 123 } },
    { label: 'non-ISO receivedAt', input: { ...validEventCreated, receivedAt: '2026-12-17' } },
    { label: 'negative sizeBytes', input: { ...validEventCreated, sizeBytes: -1 } },
    { label: 'fractional sizeBytes', input: { ...validEventCreated, sizeBytes: 1.5 } },
    { label: 'string sizeBytes', input: { ...validEventCreated, sizeBytes: '28' } },
  ])('rejects event.created with $label', ({ input }) => {
    expect(realtimeMessageSchema.safeParse(input).success).toBe(false);
  });
});

describe('realtimeMessageSchema — delivery.updated', () => {
  it('accepts a valid message and strips unknown and sensitive fields', () => {
    const parsed = realtimeMessageSchema.parse({
      ...validDeliveryUpdated,
      ...SENSITIVE_EXTRA_FIELDS,
    });

    expect(parsed).toEqual(validDeliveryUpdated);
    expect(parsed).not.toHaveProperty('payload');
    expect(parsed).not.toHaveProperty('rawBody');
    expect(parsed).not.toHaveProperty('headers');
    expect(parsed).not.toHaveProperty('injected');
  });

  it.each(['pending', 'delivering', 'retrying', 'delivered', 'failed'])(
    'accepts status %s',
    (status) => {
      const message = { ...validDeliveryUpdated, status };
      expect(realtimeMessageSchema.parse(message)).toEqual(message);
    },
  );

  it('accepts a null nextAttemptAt', () => {
    const message = {
      ...validDeliveryUpdated,
      status: 'delivered',
      nextAttemptAt: null,
    } as const;

    expect(realtimeMessageSchema.parse(message)).toEqual(message);
  });

  it.each([
    { label: 'missing sourceId', input: { ...validDeliveryUpdated, sourceId: undefined } },
    { label: 'missing eventId', input: { ...validDeliveryUpdated, eventId: undefined } },
    { label: 'missing deliveryId', input: { ...validDeliveryUpdated, deliveryId: undefined } },
    { label: 'missing status', input: { ...validDeliveryUpdated, status: undefined } },
    { label: 'missing attemptCount', input: { ...validDeliveryUpdated, attemptCount: undefined } },
    {
      label: 'missing nextAttemptAt',
      input: { ...validDeliveryUpdated, nextAttemptAt: undefined },
    },
    { label: 'missing updatedAt', input: { ...validDeliveryUpdated, updatedAt: undefined } },
    { label: 'bad sourceId', input: { ...validDeliveryUpdated, sourceId: 'not-a-uuid' } },
    { label: 'bad eventId', input: { ...validDeliveryUpdated, eventId: 'not-a-uuid' } },
    { label: 'bad deliveryId', input: { ...validDeliveryUpdated, deliveryId: 'not-a-uuid' } },
    { label: 'bad status', input: { ...validDeliveryUpdated, status: 'sent' } },
    { label: 'negative attemptCount', input: { ...validDeliveryUpdated, attemptCount: -1 } },
    { label: 'fractional attemptCount', input: { ...validDeliveryUpdated, attemptCount: 1.5 } },
    { label: 'string attemptCount', input: { ...validDeliveryUpdated, attemptCount: '1' } },
    {
      label: 'non-ISO nextAttemptAt',
      input: { ...validDeliveryUpdated, nextAttemptAt: '2026-12-17' },
    },
    { label: 'non-ISO updatedAt', input: { ...validDeliveryUpdated, updatedAt: '2026-12-17' } },
  ])('rejects delivery.updated with $label', ({ input }) => {
    expect(realtimeMessageSchema.safeParse(input).success).toBe(false);
  });
});

describe('realtimeMessageSchema — invalid envelope', () => {
  it.each([
    { label: 'empty object', input: {} },
    { label: 'unknown type', input: { type: 'event.deleted' } },
    { label: 'non-string type', input: { type: 123 } },
    { label: 'event.created with only type', input: { type: 'event.created' } },
    { label: 'delivery.updated with only type', input: { type: 'delivery.updated' } },
    {
      label: 'wrong variant fields',
      input: { ...validEventCreated, type: 'delivery.updated' },
    },
    { label: 'null', input: null },
    { label: 'array', input: [] },
    { label: 'string', input: 'event.created' },
    { label: 'number', input: 42 },
  ])('rejects $label', ({ input }) => {
    expect(realtimeMessageSchema.safeParse(input).success).toBe(false);
  });
});
