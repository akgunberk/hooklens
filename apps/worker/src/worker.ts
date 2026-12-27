import type { Database } from '@hooklens/db';
import { DELIVERY_QUEUE_NAME, type DeliveryJobData } from '@hooklens/shared';
import { Worker } from 'bullmq';
import { createDeliveryProcessor } from './delivery.js';
import type { WorkerEnv } from './env.js';
import type { Redis } from 'ioredis';

export function createDeliveryWorker({
  db,
  redis,
  env,
  fetchImpl = fetch,
}: {
  db: Database;
  redis: Redis;
  env: WorkerEnv;
  fetchImpl?: typeof fetch;
}): Worker<DeliveryJobData> {
  const processDelivery = createDeliveryProcessor({ db, redis, env, fetchImpl });

  return new Worker<DeliveryJobData>(
    DELIVERY_QUEUE_NAME,
    async (job) => {
      await processDelivery(job);
    },
    {
      connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
      concurrency: env.WORKER_CONCURRENCY,
    },
  );
}
