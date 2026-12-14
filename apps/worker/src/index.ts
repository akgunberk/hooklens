import { parseEnv } from './env.js';

const env = parseEnv();

console.info(
  `[worker] scaffold ready (environment=${env.NODE_ENV}, concurrency=${env.WORKER_CONCURRENCY}); BullMQ jobs arrive in Phase 3`,
);
