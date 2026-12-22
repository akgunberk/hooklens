import type { Database } from '@hooklens/db';
import { DELIVERY_QUEUE_NAME, type DeliveryJobData } from '@hooklens/shared';
import { Worker } from 'bullmq';
import { createDeliveryProcessor } from './delivery.js';
import type { WorkerEnv } from './env.js';

export function createDeliveryWorker({
  db,
  env,
  fetchImpl = fetch,
}: {
  db: Database;
  env: WorkerEnv;
  fetchImpl?: typeof fetch;
}): Worker<DeliveryJobData> {
  const processDelivery = createDeliveryProcessor({ db, env, fetchImpl });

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
