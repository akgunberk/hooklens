import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const VERSION = 'v1';
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;
const DECRYPT_ERROR = 'Unable to decrypt secret';

function assertEncryptionKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) {
    throw new RangeError(`encryption key must be exactly ${KEY_BYTES} bytes`);
  }
}

function decodeBase64UrlPart(part: string): Buffer {
  // Unpadded base64url can never have a length congruent to 1 modulo 4.
  if (!BASE64URL_PATTERN.test(part) || part.length % 4 === 1) {
    throw new Error(DECRYPT_ERROR);
  }

  const decoded = Buffer.from(part, 'base64url');

  // Node's decoder ignores unused trailing bits. Re-encoding rejects non-canonical
  // encodings where the envelope text changes but the decoded bytes would be identical.
  if (decoded.toString('base64url') !== part) {
    throw new Error(DECRYPT_ERROR);
  }

  return decoded;
}

/**
 * Encrypts a UTF-8 string with AES-256-GCM and returns a versioned envelope:
 * "v1.<iv>.<ciphertext>.<authTag>" (base64url parts, 12-byte random IV, 16-byte tag).
 */
export function encryptSecret(plaintext: string, key: Uint8Array): string {
  assertEncryptionKey(key);

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, Buffer.from(key), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    VERSION,
    iv.toString('base64url'),
    ciphertext.toString('base64url'),
    authTag.toString('base64url'),
  ].join('.');
}

/**
 * Decrypts an envelope produced by encryptSecret. Any malformed input, wrong key,
 * or tampered part results in the same generic error (no partial plaintext).
 */
export function decryptSecret(payload: string, key: Uint8Array): string {
  assertEncryptionKey(key);

  const parts = payload.split('.');
  if (parts.length !== 4) {
    throw new Error(DECRYPT_ERROR);
  }

  const [version, ivPart, ciphertextPart, authTagPart] = parts;
  if (
    version !== VERSION ||
    ivPart === undefined ||
    ciphertextPart === undefined ||
    authTagPart === undefined
  ) {
    throw new Error(DECRYPT_ERROR);
  }

  try {
    const iv = decodeBase64UrlPart(ivPart);
    const ciphertext = decodeBase64UrlPart(ciphertextPart);
    const authTag = decodeBase64UrlPart(authTagPart);

    if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
      throw new Error(DECRYPT_ERROR);
    }

    const decipher = createDecipheriv(ALGORITHM, Buffer.from(key), iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(DECRYPT_ERROR);
  }
}
