import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from './health.js';

describe('healthResponseSchema', () => {
  it('accepts a valid health payload', () => {
    const result = healthResponseSchema.parse({ status: 'ok', service: 'api' });

    expect(result).toEqual({ status: 'ok', service: 'api' });
  });

  it('rejects an unexpected service name', () => {
    const result = healthResponseSchema.safeParse({ status: 'ok', service: 'web' });

    expect(result.success).toBe(false);
  });
});
