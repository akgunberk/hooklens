import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { parseEnv } from './env.js';

describe('GET /healthz', () => {
  it('returns a valid health response', async () => {
    const response = await createApp().request('/healthz');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', service: 'api' });
  });
});

describe('parseEnv', () => {
  it('applies local defaults when variables are missing', () => {
    expect(parseEnv({})).toEqual({
      NODE_ENV: 'development',
      API_PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
    });
  });

  it('coerces a valid API_PORT string to a number', () => {
    expect(parseEnv({ API_PORT: '4100' }).API_PORT).toBe(4100);
  });

  it('rejects an invalid API_PORT', () => {
    expect(() => parseEnv({ API_PORT: 'not-a-port' })).toThrow('Invalid API environment');
  });

  it('rejects an invalid WEB_ORIGIN', () => {
    expect(() => parseEnv({ WEB_ORIGIN: 'not-a-url' })).toThrow('Invalid API environment');
  });
});
