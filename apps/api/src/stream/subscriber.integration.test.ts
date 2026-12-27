import { REALTIME_CHANNEL, type RealtimeMessage } from '@hooklens/shared';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { closeTestRedis, createTestRedis } from '../testing/redis.js';
import { createRealTimeHub, startRealtimeSubscriber } from './service.js';

const publisher = createTestRedis();
const subscriber = createTestRedis();

const message: RealtimeMessage = {
  type: 'event.created',
  sourceId: '6f9f5c0e-4a12-4d2f-9a8a-2c2e1a9f0b11',
  eventId: 'f30e245f-34da-4a67-aaf0-e26325af32e7',
  deliveryId: '2a7c9e0b-3f4d-4c5e-8a6b-7d8e9f0a1b2c',
  eventType: 'invoice.paid',
  status: 'pending',
  receivedAt: '2026-12-17T10:00:00.000Z',
  sizeBytes: 28,
};

afterAll(async () => {
  await closeTestRedis(subscriber);
  await closeTestRedis(publisher);
});

describe('startRealtimeSubscriber', () => {
  it('forwards valid Redis messages to the hub and ignores invalid ones', async () => {
    const hub = createRealTimeHub();
    const received: RealtimeMessage[] = [];
    hub.subscribe(new Set([message.sourceId]), (incoming) => received.push(incoming));
    await startRealtimeSubscriber(subscriber, hub);

    await publisher.publish(REALTIME_CHANNEL, 'not json');
    await publisher.publish(REALTIME_CHANNEL, JSON.stringify(message));

    await vi.waitFor(() => {
      expect(received).toEqual([message]);
    });
  });
});
