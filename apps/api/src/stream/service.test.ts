import type { RealtimeMessage } from '@hooklens/shared';
import { describe, expect, it } from 'vitest';
import { createRealTimeHub, parseRealtimeMessage } from './service.js';

const SOURCE_ID = '6f9f5c0e-4a12-4d2f-9a8a-2c2e1a9f0b11';
const OTHER_SOURCE_ID = '8b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const EVENT_ID = 'f30e245f-34da-4a67-aaf0-e26325af32e7';
const DELIVERY_ID = '2a7c9e0b-3f4d-4c5e-8a6b-7d8e9f0a1b2c';
const ISO = '2026-12-17T10:00:00.000Z';
const LATER_ISO = '2026-12-17T10:00:05.000Z';

const eventCreated: RealtimeMessage = {
  type: 'event.created',
  sourceId: SOURCE_ID,
  eventId: EVENT_ID,
  deliveryId: DELIVERY_ID,
  eventType: 'invoice.paid',
  status: 'pending',
  receivedAt: ISO,
  sizeBytes: 28,
};

const deliveryUpdated: RealtimeMessage = {
  type: 'delivery.updated',
  sourceId: SOURCE_ID,
  eventId: EVENT_ID,
  deliveryId: DELIVERY_ID,
  status: 'retrying',
  attemptCount: 1,
  nextAttemptAt: LATER_ISO,
  updatedAt: LATER_ISO,
};

describe('createRealTimeHub', () => {
  it('returns a hub with subscribe and publish functions', () => {
    const hub = createRealTimeHub();

    expect(typeof hub.subscribe).toBe('function');
    expect(typeof hub.publish).toBe('function');
  });

  it('delivers a matching message to a subscriber', () => {
    const hub = createRealTimeHub();
    const received: RealtimeMessage[] = [];

    hub.subscribe(new Set([SOURCE_ID]), (message) => {
      received.push(message);
    });
    hub.publish(eventCreated);

    expect(received).toEqual([eventCreated]);
  });

  it('does not deliver messages for sources the subscriber does not own', () => {
    const hub = createRealTimeHub();
    const received: RealtimeMessage[] = [];

    hub.subscribe(new Set([OTHER_SOURCE_ID]), (message) => {
      received.push(message);
    });
    hub.publish(eventCreated);

    expect(received).toEqual([]);
  });

  it('delivers only to the subscribers whose source set matches', () => {
    const hub = createRealTimeHub();
    const sourceMessages: RealtimeMessage[] = [];
    const otherSourceMessages: RealtimeMessage[] = [];

    hub.subscribe(new Set([SOURCE_ID]), (message) => {
      sourceMessages.push(message);
    });
    hub.subscribe(new Set([OTHER_SOURCE_ID]), (message) => {
      otherSourceMessages.push(message);
    });

    hub.publish(eventCreated);
    hub.publish({ ...eventCreated, sourceId: OTHER_SOURCE_ID });

    expect(sourceMessages).toEqual([eventCreated]);
    expect(otherSourceMessages).toEqual([{ ...eventCreated, sourceId: OTHER_SOURCE_ID }]);
  });

  it('routes both event.created and delivery.updated messages', () => {
    const hub = createRealTimeHub();
    const received: RealtimeMessage[] = [];

    hub.subscribe(new Set([SOURCE_ID]), (message) => {
      received.push(message);
    });
    hub.publish(eventCreated);
    hub.publish(deliveryUpdated);

    expect(received).toEqual([eventCreated, deliveryUpdated]);
  });

  it('stops delivering after unsubscribe', () => {
    const hub = createRealTimeHub();
    const received: RealtimeMessage[] = [];

    const unsubscribe = hub.subscribe(new Set([SOURCE_ID]), (message) => {
      received.push(message);
    });

    hub.publish(eventCreated);
    unsubscribe();
    hub.publish(eventCreated);

    expect(received).toEqual([eventCreated]);
  });

  it('keeps other subscribers when unsubscribe is called twice', () => {
    const hub = createRealTimeHub();
    const firstReceived: RealtimeMessage[] = [];
    const secondReceived: RealtimeMessage[] = [];

    const unsubscribeFirst = hub.subscribe(new Set([SOURCE_ID]), (message) => {
      firstReceived.push(message);
    });
    hub.subscribe(new Set([SOURCE_ID]), (message) => {
      secondReceived.push(message);
    });

    unsubscribeFirst();
    unsubscribeFirst();
    hub.publish(eventCreated);

    expect(firstReceived).toEqual([]);
    expect(secondReceived).toEqual([eventCreated]);
  });

  it('copies the source set so later mutation does not grant access', () => {
    const hub = createRealTimeHub();
    const received: RealtimeMessage[] = [];
    const sourceIds = new Set([SOURCE_ID]);

    hub.subscribe(sourceIds, (message) => {
      received.push(message);
    });
    sourceIds.add(OTHER_SOURCE_ID);
    hub.publish({ ...eventCreated, sourceId: OTHER_SOURCE_ID });

    expect(received).toEqual([]);
  });

  it('keeps delivering to other subscribers when one listener throws', () => {
    const hub = createRealTimeHub();
    const received: RealtimeMessage[] = [];

    hub.subscribe(new Set([SOURCE_ID]), () => {
      throw new Error('stream closed');
    });
    hub.subscribe(new Set([SOURCE_ID]), (message) => {
      received.push(message);
    });

    expect(() => {
      hub.publish(eventCreated);
    }).not.toThrow();
    expect(received).toEqual([eventCreated]);
  });
});

describe('parseRealtimeMessage', () => {
  it('parses a valid event.created payload', () => {
    expect(parseRealtimeMessage(JSON.stringify(eventCreated))).toEqual(eventCreated);
  });

  it('parses a valid delivery.updated payload including null nextAttemptAt', () => {
    const message: RealtimeMessage = {
      ...deliveryUpdated,
      status: 'delivered',
      nextAttemptAt: null,
    };

    expect(parseRealtimeMessage(JSON.stringify(message))).toEqual(message);
  });

  it('strips sensitive fields that are not part of the realtime contract', () => {
    const parsed = parseRealtimeMessage(
      JSON.stringify({
        ...eventCreated,
        payload: { cardNumber: 'not-for-sse' },
        rawBody: '{"cardNumber":"not-for-sse"}',
        headers: { authorization: 'not-for-sse' },
      }),
    );

    expect(parsed).toEqual(eventCreated);
    expect(parsed).not.toHaveProperty('payload');
    expect(parsed).not.toHaveProperty('rawBody');
    expect(parsed).not.toHaveProperty('headers');
  });

  it.each([
    { label: 'invalid JSON', raw: 'not json' },
    { label: 'empty string', raw: '' },
    { label: 'empty object', raw: '{}' },
    { label: 'unknown message type', raw: JSON.stringify({ type: 'event.deleted' }) },
    { label: 'event.created without fields', raw: JSON.stringify({ type: 'event.created' }) },
    {
      label: 'invalid event.created field',
      raw: JSON.stringify({ ...eventCreated, sourceId: 'not-a-uuid' }),
    },
    {
      label: 'invalid delivery.updated status',
      raw: JSON.stringify({ ...deliveryUpdated, status: 'sent' }),
    },
    { label: 'null', raw: 'null' },
    { label: 'array', raw: '[]' },
  ])('returns null for $label', ({ raw }) => {
    expect(parseRealtimeMessage(raw)).toBeNull();
  });
});
