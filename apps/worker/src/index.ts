import { createDb } from '@hooklens/db';
import { parseEnv } from './env.js';
import { createDeliveryWorker } from './worker.js';
import { createRedis } from './redis.js';

const env = parseEnv();
const { db, client } = createDb(env.DATABASE_URL);
const redis = createRedis(env.REDIS_URL);
const worker = createDeliveryWorker({ db, redis, env });

worker.on('failed', (job, error) => {
  console.error(`[worker] job ${job?.id ?? 'unknown'} failed: ${error.message}`);
});
worker.on('error', (error) => {
  console.error(`[worker] error: ${error.message}`);
});

// Never interpolate env values into logs (CodeQL clear-text logging rule).
console.info('[worker] listening');

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`[worker] ${signal} received, closing`);
  await worker.close();
  await redis.quit();
  await client.end();
}

function handleSignal(signal: string): void {
  void shutdown(signal).catch((error: unknown) => {
    const summary = error instanceof Error ? error.message : 'unknown error';
    console.error(`[worker] shutdown failed: ${summary}`);
    process.exitCode = 1;
  });
}

process.once('SIGINT', () => {
  handleSignal('SIGINT');
});
process.once('SIGTERM', () => {
  handleSignal('SIGTERM');
});
