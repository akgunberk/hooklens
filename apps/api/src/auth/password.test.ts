import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';

const PASSWORD = 'correct horse battery staple';
const ARGON2ID_PREFIX = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/;

describe('hashPassword', () => {
  it('produces an Argon2id hash with the configured OWASP baseline parameters', async () => {
    const passwordHash = await hashPassword(PASSWORD);

    expect(passwordHash).toMatch(ARGON2ID_PREFIX);
  });

  it('does not store the plaintext password in the hash', async () => {
    const passwordHash = await hashPassword(PASSWORD);

    expect(passwordHash).not.toBe(PASSWORD);
    expect(passwordHash).not.toContain(PASSWORD);
  });

  it('uses a fresh random salt for every hash of the same password', async () => {
    const firstHash = await hashPassword(PASSWORD);
    const secondHash = await hashPassword(PASSWORD);

    expect(secondHash).not.toBe(firstHash);
    await expect(verifyPassword(firstHash, PASSWORD)).resolves.toBe(true);
    await expect(verifyPassword(secondHash, PASSWORD)).resolves.toBe(true);
  });

  it('handles unicode passwords', async () => {
    const unicodePassword = 'pässwörd-🔐-π';
    const passwordHash = await hashPassword(unicodePassword);

    await expect(verifyPassword(passwordHash, unicodePassword)).resolves.toBe(true);
    await expect(verifyPassword(passwordHash, 'password-🔐-π')).resolves.toBe(false);
  });
});

describe('verifyPassword', () => {
  it('returns true for the correct password', async () => {
    const passwordHash = await hashPassword(PASSWORD);

    await expect(verifyPassword(passwordHash, PASSWORD)).resolves.toBe(true);
  });

  it('returns false for an incorrect password', async () => {
    const passwordHash = await hashPassword(PASSWORD);

    await expect(verifyPassword(passwordHash, `${PASSWORD}!`)).resolves.toBe(false);
    await expect(verifyPassword(passwordHash, '')).resolves.toBe(false);
  });

  it('is case-sensitive', async () => {
    const passwordHash = await hashPassword(PASSWORD);

    await expect(verifyPassword(passwordHash, PASSWORD.toUpperCase())).resolves.toBe(false);
  });
});
