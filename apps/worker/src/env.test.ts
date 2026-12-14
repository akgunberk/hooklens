import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

describe('parseEnv', () => {
  it('applies defaults', () => {
    expect(parseEnv({})).toEqual({ NODE_ENV: 'development', WORKER_CONCURRENCY: 5 });
  });

  it('rejects zero concurrency', () => {
    expect(() => parseEnv({ WORKER_CONCURRENCY: '0' })).toThrow('Invalid worker environment');
  });
});
