import { describe, expect, it } from 'vitest';
import {
  createSourceInputSchema,
  httpUrlSchema,
  sourceDetailSchema,
  sourceIdSchema,
  sourceSummarySchema,
  updateSourceInputSchema,
} from './sources.js';

const VALID_UUID = 'f30e245f-34da-4a67-aaf0-e26325af32e7';
const VALID_URL = 'http://localhost:4000/mock/destination?fail=2';
const VALID_ISO = '2026-12-17T10:00:00.000Z';
const VALID_INGEST_TOKEN = 'A'.repeat(32);
const VALID_SIGNING_SECRET = 'B'.repeat(43);

const validSummary = {
  id: VALID_UUID,
  name: 'Payments',
  destinationUrl: VALID_URL,
  createdAt: VALID_ISO,
  updatedAt: VALID_ISO,
};

const validDetail = {
  ...validSummary,
  ingestToken: VALID_INGEST_TOKEN,
  signingSecret: VALID_SIGNING_SECRET,
};

describe('sourceIdSchema', () => {
  it('accepts a UUID', () => {
    expect(sourceIdSchema.parse(VALID_UUID)).toBe(VALID_UUID);
  });

  it.each(['', 'not-a-uuid', 'f30e245f-34da-4a67-aaf0-e26325af32e', '1'])(
    'rejects %j',
    (invalidId) => {
      expect(sourceIdSchema.safeParse(invalidId).success).toBe(false);
    },
  );
});

describe('httpUrlSchema', () => {
  it.each([
    'http://localhost:4000/mock/destination?fail=2',
    'https://hooks.example.test/v1/incoming',
    'http://127.0.0.1:8080/hook',
    'HTTPS://hooks.example.test/v1/incoming',
  ])('accepts %s', (url) => {
    expect(httpUrlSchema.parse(url)).toBe(url);
  });

  it.each([
    'ftp://example.test/hook',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'not-a-url',
    '//example.test/hook',
    '',
  ])('rejects %j', (url) => {
    expect(httpUrlSchema.safeParse(url).success).toBe(false);
  });

  it('accepts a URL of exactly 2048 characters and rejects 2049', () => {
    const prefix = 'https://example.test/';
    const atLimit = `${prefix}${'a'.repeat(2048 - prefix.length)}`;
    const overLimit = `${prefix}${'a'.repeat(2049 - prefix.length)}`;

    expect(atLimit).toHaveLength(2048);
    expect(httpUrlSchema.safeParse(atLimit).success).toBe(true);
    expect(httpUrlSchema.safeParse(overLimit).success).toBe(false);
  });
});

describe('createSourceInputSchema', () => {
  it('trims the name and strips unknown fields', () => {
    const parsed = createSourceInputSchema.parse({
      name: '  Payments  ',
      destinationUrl: VALID_URL,
      ingestToken: 'attacker-controlled',
      signingSecret: 'attacker-controlled',
    });

    expect(parsed).toEqual({ name: 'Payments', destinationUrl: VALID_URL });
  });

  it('accepts a name of exactly 80 characters', () => {
    const result = createSourceInputSchema.safeParse({
      name: 'a'.repeat(80),
      destinationUrl: VALID_URL,
    });

    expect(result.success).toBe(true);
  });

  it.each([
    { name: '', destinationUrl: VALID_URL },
    { name: '   ', destinationUrl: VALID_URL },
    { name: 'a'.repeat(81), destinationUrl: VALID_URL },
    { name: 123, destinationUrl: VALID_URL },
    { name: 'Payments' },
    { name: 'Payments', destinationUrl: 'ftp://example.test/hook' },
    { destinationUrl: VALID_URL },
    null,
    [],
  ])('rejects invalid input %#', (input) => {
    expect(createSourceInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('updateSourceInputSchema', () => {
  it('accepts a name-only update and trims it', () => {
    expect(updateSourceInputSchema.parse({ name: '  Billing  ' })).toEqual({ name: 'Billing' });
  });

  it('accepts a destinationUrl-only update', () => {
    expect(updateSourceInputSchema.parse({ destinationUrl: VALID_URL })).toEqual({
      destinationUrl: VALID_URL,
    });
  });

  it('accepts both fields and strips non-editable fields like sourceId', () => {
    const parsed = updateSourceInputSchema.parse({
      sourceId: VALID_UUID,
      name: 'Billing',
      destinationUrl: VALID_URL,
      ingestToken: 'attacker-controlled',
    });

    expect(parsed).toEqual({ name: 'Billing', destinationUrl: VALID_URL });
  });

  it.each([
    {},
    { unknownOnly: true },
    { ingestToken: 'attacker-controlled' },
    { name: '   ' },
    { name: 'a'.repeat(81) },
    { destinationUrl: 'javascript:alert(1)' },
  ])('rejects invalid or empty update %#', (input) => {
    expect(updateSourceInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('sourceSummarySchema', () => {
  it('parses a valid summary and strips extra fields', () => {
    const parsed = sourceSummarySchema.parse({ ...validSummary, signingSecret: 'leak' });

    expect(parsed).toEqual(validSummary);
    expect(parsed).not.toHaveProperty('signingSecret');
  });

  it.each([
    { ...validSummary, id: 'not-a-uuid' },
    { ...validSummary, destinationUrl: 'ftp://example.test/hook' },
    { ...validSummary, createdAt: '2026-12-17' },
    { ...validSummary, updatedAt: 'not-a-date' },
    { ...validSummary, name: 42 },
  ])('rejects invalid summary %#', (summary) => {
    expect(sourceSummarySchema.safeParse(summary).success).toBe(false);
  });
});

describe('sourceDetailSchema', () => {
  it('parses a valid detail with base64url ingest token and signing secret', () => {
    expect(sourceDetailSchema.parse(validDetail)).toEqual(validDetail);
  });

  it.each([
    { ...validDetail, ingestToken: 'A'.repeat(31) },
    { ...validDetail, ingestToken: 'A'.repeat(33) },
    { ...validDetail, ingestToken: `${'A'.repeat(31)}+` },
    { ...validDetail, signingSecret: 'B'.repeat(42) },
    { ...validDetail, signingSecret: 'B'.repeat(44) },
    { ...validDetail, signingSecret: `${'B'.repeat(42)}=` },
    { ...validDetail, id: 'not-a-uuid' },
    { ...validDetail, destinationUrl: 'not-a-url' },
  ])('rejects invalid detail %#', (detail) => {
    expect(sourceDetailSchema.safeParse(detail).success).toBe(false);
  });
});
