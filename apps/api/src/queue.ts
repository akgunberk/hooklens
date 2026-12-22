import { DELIVERY_JOB_NAME, DELIVERY_QUEUE_NAME, type DeliveryJobData } from '@hooklens/shared';
import { Queue } from 'bullmq';

/**
 * Narrow queue surface used by the API so route tests can inject fakes without a
 * Redis connection. The real BullMQ Queue satisfies this interface.
 */
export interface DeliveryQueue {
  add(name: string, data: DeliveryJobData, opts?: { jobId?: string }): Promise<unknown>;
}

export interface DeliveryQueueOptions {
  maxAttempts: number;
  backoffMs: number;
}

export function createDeliveryQueue(
  redisUrl: string,
  options: DeliveryQueueOptions = { maxAttempts: 4, backoffMs: 1000 },
): Queue<DeliveryJobData> {
  return new Queue<DeliveryJobData>(DELIVERY_QUEUE_NAME, {
    connection: { url: redisUrl, maxRetriesPerRequest: null },
    defaultJobOptions: {
      attempts: options.maxAttempts,
      backoff: { type: 'exponential', delay: options.backoffMs },
      removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
      removeOnFail: { age: 7 * 24 * 60 * 60, count: 5000 },
    },
  });
}

export async function enqueueDelivery(queue: DeliveryQueue, deliveryId: string): Promise<void> {
  // jobId = deliveryId makes the enqueue idempotent at the queue level as well.
  await queue.add(DELIVERY_JOB_NAME, { deliveryId }, { jobId: deliveryId });
}
