import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from './secret-box.js';

const KEY = Uint8Array.from({ length: 32 }, (_value, index) => index + 1);
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_value, index) => 255 - index);
const PLAINTEXT = 'hooklens-demo-signing-secret';
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function partAt(parts: string[], index: number): string {
  const part = parts[index];
  if (part === undefined) {
    throw new Error(`missing payload part at index ${index}`);
  }
  return part;
}

function tamperFirstCharacter(payload: string, partIndex: 1 | 2 | 3): string {
  const parts = payload.split('.');
  const part = partAt(parts, partIndex);
  const first = part.slice(0, 1);
  const replacement = first === 'A' ? 'B' : 'A';
  parts[partIndex] = `${replacement}${part.slice(1)}`;
  return parts.join('.');
}

// Changes only the unused trailing bits of a base64url part. The decoded bytes stay
// the same, so only canonical re-encoding can detect the difference.
function makeLastCharacterNonCanonical(part: string): string {
  const last = part.slice(-1);
  const index = BASE64URL_ALPHABET.indexOf(last);
  if (index < 0) {
    throw new Error('invalid base64url part');
  }

  const nonCanonicalIndex = (index & 0b110000) | ((index + 1) & 0b001111);
  const replacement = BASE64URL_ALPHABET.at(nonCanonicalIndex);
  if (replacement === undefined) {
    throw new Error('invalid non-canonical base64url index');
  }

  return `${part.slice(0, -1)}${replacement}`;
}

const validPayload = encryptSecret(PLAINTEXT, KEY);
const validParts = validPayload.split('.');
const versionPart = partAt(validParts, 0);
const ivPart = partAt(validParts, 1);
const ciphertextPart = partAt(validParts, 2);
const tagPart = partAt(validParts, 3);
const shortIv = Buffer.alloc(11, 1).toString('base64url');
const shortTag = Buffer.alloc(15, 1).toString('base64url');

const malformedPayloads = [
  { name: 'an empty payload', payload: '' },
  { name: 'a payload without separators', payload: 'not-a-payload' },
  { name: 'too few parts', payload: `${versionPart}.${ivPart}.${ciphertextPart}` },
  { name: 'too many parts', payload: `${validPayload}.extra` },
  { name: 'an unsupported version', payload: `v2.${ivPart}.${ciphertextPart}.${tagPart}` },
  { name: 'an empty IV', payload: `v1..${ciphertextPart}.${tagPart}` },
  { name: 'an empty auth tag', payload: `v1.${ivPart}.${ciphertextPart}.` },
  {
    name: 'an invalid base64url character',
    payload: `v1.${ivPart}.${ciphertextPart}*.${tagPart}`,
  },
  { name: 'base64 padding characters', payload: `v1.${ivPart}.${ciphertextPart}.${tagPart}=` },
  { name: 'an impossible base64url length', payload: `v1.${ivPart}.A.${tagPart}` },
  { name: 'a wrong IV length', payload: `v1.${shortIv}.${ciphertextPart}.${tagPart}` },
  { name: 'a wrong auth tag length', payload: `v1.${ivPart}.${ciphertextPart}.${shortTag}` },
];

describe('encryptSecret / decryptSecret', () => {
  it.each([
    { name: 'JSON-like text', plaintext: '{"token":"abc"}' },
    { name: 'unicode text', plaintext: 'sëcret → π' },
    { name: 'empty text', plaintext: '' },
    { name: 'long text', plaintext: 'x'.repeat(10_000) },
  ])('round-trips $name', ({ plaintext }) => {
    const payload = encryptSecret(plaintext, KEY);

    expect(payload.startsWith('v1.')).toBe(true);
    expect(decryptSecret(payload, KEY)).toBe(plaintext);
  });

  it('returns a four-part versioned envelope without the plaintext', () => {
    const payload = encryptSecret(PLAINTEXT, KEY);
    const [version, iv, ciphertext, tag, ...rest] = payload.split('.');

    expect(rest).toHaveLength(0);
    expect(version).toBe('v1');
    expect(iv).toMatch(BASE64URL_PATTERN);
    expect(ciphertext).toMatch(BASE64URL_PATTERN);
    expect(tag).toMatch(BASE64URL_PATTERN);
    expect(payload).not.toContain(PLAINTEXT);
  });

  it('uses a fresh random IV for every encryption', () => {
    const first = encryptSecret(PLAINTEXT, KEY);
    const second = encryptSecret(PLAINTEXT, KEY);

    expect(second).not.toBe(first);
    expect(decryptSecret(first, KEY)).toBe(PLAINTEXT);
    expect(decryptSecret(second, KEY)).toBe(PLAINTEXT);
  });

  it('fails to decrypt with a different key', () => {
    const payload = encryptSecret(PLAINTEXT, KEY);

    expect(() => decryptSecret(payload, OTHER_KEY)).toThrow('Unable to decrypt secret');
  });

  it.each([
    { name: 'the IV', index: 1 as const },
    { name: 'the ciphertext', index: 2 as const },
    { name: 'the auth tag', index: 3 as const },
  ])('rejects tampering with $name', ({ index }) => {
    const payload = encryptSecret(PLAINTEXT, KEY);
    const tampered = tamperFirstCharacter(payload, index);

    expect(tampered).not.toBe(payload);
    expect(() => decryptSecret(tampered, KEY)).toThrow('Unable to decrypt secret');
  });

  it('rejects a non-canonical base64url auth tag whose unused trailing bits differ', () => {
    const parts = validPayload.split('.');
    const tag = partAt(parts, 3);
    parts[3] = makeLastCharacterNonCanonical(tag);
    const nonCanonicalPayload = parts.join('.');

    expect(nonCanonicalPayload).not.toBe(validPayload);
    expect(() => decryptSecret(nonCanonicalPayload, KEY)).toThrow('Unable to decrypt secret');
  });

  it.each(malformedPayloads)('rejects malformed payload with $name', ({ payload }) => {
    expect(() => decryptSecret(payload, KEY)).toThrow('Unable to decrypt secret');
  });

  it.each([0, 1, 16, 31, 33, 64])('rejects a %i-byte encryption key', (keyLength) => {
    expect(() => encryptSecret(PLAINTEXT, new Uint8Array(keyLength))).toThrow(RangeError);
  });

  it('rejects an invalid key length during decryption', () => {
    expect(() => decryptSecret(validPayload, new Uint8Array(31))).toThrow(RangeError);
  });
});
