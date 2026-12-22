import { createDb } from '@hooklens/db';
import { parseEnv } from './env.js';
import { createDeliveryWorker } from './worker.js';

const env = parseEnv();
const { db, client } = createDb(env.DATABASE_URL);
const worker = createDeliveryWorker({ db, env });

worker.on('failed', (job, error) => {
  console.error(`[worker] job ${job?.id ?? 'unknown'} failed: ${error.message}`);
});
worker.on('error', (error) => {
  console.error(`[worker] error: ${error.message}`);
});

console.info(
  `[worker] listening (environment=${env.NODE_ENV}, concurrency=${env.WORKER_CONCURRENCY})`,
);

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`[worker] ${signal} received, closing`);
  await worker.close();
  await client.end();
}

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});
process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});
