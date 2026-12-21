import { describe, expect, it } from 'vitest';
import { DELIVERY_JOB_NAME, DELIVERY_QUEUE_NAME, deliveryJobDataSchema } from './queue.js';

const VALID_DELIVERY_ID = 'f30e245f-34da-4a67-aaf0-e26325af32e7';

describe('delivery queue contract', () => {
  it('uses stable queue and job names shared by API and worker', () => {
    expect(DELIVERY_QUEUE_NAME).toBe('deliveries');
    expect(DELIVERY_JOB_NAME).toBe('deliver');
  });
});

describe('deliveryJobDataSchema', () => {
  it('accepts a valid delivery id and strips unknown fields', () => {
    expect(
      deliveryJobDataSchema.parse({ deliveryId: VALID_DELIVERY_ID, injected: 'ignored' }),
    ).toEqual({ deliveryId: VALID_DELIVERY_ID });
  });

  it.each([{}, { deliveryId: 'not-a-uuid' }, { deliveryId: 123 }, { deliveryId: null }, null, []])(
    'rejects invalid job data %#',
    (input) => {
      expect(deliveryJobDataSchema.safeParse(input).success).toBe(false);
    },
  );
});
