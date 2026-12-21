import { DELIVERY_JOB_NAME, DELIVERY_QUEUE_NAME, type DeliveryJobData } from '@hooklens/shared';
import { Queue } from 'bullmq';

/**
 * Narrow queue surface used by the API so route tests can inject fakes without a
 * Redis connection. The real BullMQ Queue satisfies this interface.
 */
export interface DeliveryQueue {
  add(name: string, data: DeliveryJobData, opts?: { jobId?: string }): Promise<unknown>;
}

export function createDeliveryQueue(redisUrl: string): Queue<DeliveryJobData> {
  return new Queue<DeliveryJobData>(DELIVERY_QUEUE_NAME, {
    connection: { url: redisUrl },
  });
}

export async function enqueueDelivery(queue: DeliveryQueue, deliveryId: string): Promise<void> {
  // jobId = deliveryId makes the enqueue idempotent at the queue level as well.
  await queue.add(DELIVERY_JOB_NAME, { deliveryId }, { jobId: deliveryId });
}
