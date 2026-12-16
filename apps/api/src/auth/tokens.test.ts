import { describe, expect, it } from 'vitest';
import { generateSessionToken, hashSessionToken } from './tokens.js';

const BASE64URL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const FIXED_TOKEN = 'hooklens-test-token';
// SHA-256 hex of FIXED_TOKEN (test vector, not a credential).
const FIXED_INPUT_SHA256_HEX = '2d8076cb779d0af7fd6d4aaf37978c657c8007773a78f4b59501c18337ecb5f1';

describe('generateSessionToken', () => {
  it('returns a 32-byte unpadded base64url token', () => {
    const token = generateSessionToken();

    expect(token).toMatch(BASE64URL_TOKEN_PATTERN);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
  });

  it('generates a fresh random token on every call', () => {
    const tokens = Array.from({ length: 5 }, () => generateSessionToken());

    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('does not include base64 characters that are unsafe in cookies or URLs', () => {
    const token = generateSessionToken();

    expect(token).not.toMatch(/[+/=]/);
  });
});

describe('hashSessionToken', () => {
  it('matches the SHA-256 hex digest for a fixed token', () => {
    expect(hashSessionToken(FIXED_TOKEN)).toBe(FIXED_INPUT_SHA256_HEX);
  });

  it('returns a 64-character lowercase hex digest', () => {
    const hash = hashSessionToken(FIXED_TOKEN);

    expect(hash).toMatch(SHA256_HEX_PATTERN);
  });

  it('is deterministic for the same token', () => {
    const first = hashSessionToken(FIXED_TOKEN);
    const second = hashSessionToken(FIXED_TOKEN);

    expect(second).toBe(first);
  });

  it('returns different hashes for different tokens', () => {
    const first = hashSessionToken(FIXED_TOKEN);
    const second = hashSessionToken(FIXED_TOKEN.replace('hooklens', 'hooklens2'));

    expect(second).not.toBe(first);
  });

  it('never returns or embeds the raw token', () => {
    const token = generateSessionToken();
    const hash = hashSessionToken(token);

    expect(hash).not.toBe(token);
    expect(hash).not.toContain(token);
    expect(hash).not.toContain(FIXED_TOKEN);
  });

  it('hashes freshly generated tokens to distinct valid digests', () => {
    const firstToken = generateSessionToken();
    const secondToken = generateSessionToken();
    const firstHash = hashSessionToken(firstToken);
    const secondHash = hashSessionToken(secondToken);

    expect(firstHash).toMatch(SHA256_HEX_PATTERN);
    expect(secondHash).toMatch(SHA256_HEX_PATTERN);
    expect(secondHash).not.toBe(firstHash);
  });
});
