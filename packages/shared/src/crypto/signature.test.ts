import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  signRawBody,
  signRawBodyHeader,
  verifyWebhookSignature,
  type RawBody,
  type VerifyResult,
} from './signature.js';

const SECRET = 'test_secret';
const OTHER_SECRET = 'test_secret_2';
const TIMESTAMP_SECONDS = 1_700_000_000;
const NOW_SECONDS = TIMESTAMP_SECONDS + 60;
const JSON_BODY = '{"hello":"world"}';
const JSON_BODY_DIGEST = 'a5d9de1d23a233e086ce2cd0940311c91c3039e7d92c0d96a82fda4881746747';

const makeHeader = (
  timestampSeconds: number = TIMESTAMP_SECONDS,
  rawBody: RawBody = JSON_BODY,
  secret: string = SECRET,
): string => signRawBodyHeader({ secret, rawBody, timestampSeconds });

const verifyAtNow = (
  overrides: Partial<Parameters<typeof verifyWebhookSignature>[0]> = {},
): VerifyResult =>
  verifyWebhookSignature({
    secret: SECRET,
    rawBody: JSON_BODY,
    header: makeHeader(),
    nowSeconds: NOW_SECONDS,
    ...overrides,
  });

describe('signRawBody', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('matches the fixed HMAC-SHA256 vector for "<timestamp>.<rawBody>"', () => {
    const digest = signRawBody({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(digest).toBe(JSON_BODY_DIGEST);
  });

  it('returns a 64-character lowercase hex digest', () => {
    const digest = signRawBody({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic for identical inputs', () => {
    const first = signRawBody({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });
    const second = signRawBody({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(second).toBe(first);
  });

  it('changes when the timestamp, raw body, or secret changes', () => {
    const baseline = signRawBody({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(
      signRawBody({
        secret: SECRET,
        rawBody: JSON_BODY,
        timestampSeconds: TIMESTAMP_SECONDS + 1,
      }),
    ).not.toBe(baseline);
    expect(
      signRawBody({
        secret: SECRET,
        rawBody: `${JSON_BODY} `,
        timestampSeconds: TIMESTAMP_SECONDS,
      }),
    ).not.toBe(baseline);
    expect(
      signRawBody({
        secret: OTHER_SECRET,
        rawBody: JSON_BODY,
        timestampSeconds: TIMESTAMP_SECONDS,
      }),
    ).not.toBe(baseline);
  });

  it('produces the same signature for a UTF-8 string and its bytes', () => {
    const digest = signRawBody({
      secret: SECRET,
      rawBody: new TextEncoder().encode(JSON_BODY),
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(digest).toBe(JSON_BODY_DIGEST);
  });

  it('does not corrupt raw bytes that are not valid UTF-8', () => {
    const digest = signRawBody({
      secret: SECRET,
      rawBody: new Uint8Array([0xff, 0xfe, 0x00, 0x80]),
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(digest).toBe('dcc139c56610344dfd1c60155ab175905f185ae1a3290d706743ca167cb0d381');
  });

  it('handles multibyte unicode consistently as both string and bytes', () => {
    const body = '{"customer":"Zoë","note":"π → ∞"}';
    const expected = '11a8d1fe0a2f0b946ac23953a1b18befa03d6994bd5155ef11945ad1dc8ae0f5';

    expect(
      signRawBody({
        secret: SECRET,
        rawBody: body,
        timestampSeconds: TIMESTAMP_SECONDS,
      }),
    ).toBe(expected);
    expect(
      signRawBody({
        secret: SECRET,
        rawBody: new TextEncoder().encode(body),
        timestampSeconds: TIMESTAMP_SECONDS,
      }),
    ).toBe(expected);
  });

  it('signs an empty raw body as "<timestamp>."', () => {
    const digest = signRawBody({
      secret: SECRET,
      rawBody: '',
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(digest).toBe('51b859b93ff10cacaf01c2d933e156464458c90c259ab6d4b45e2ecbd31f18c7');
  });

  it('defaults timestampSeconds to the current Unix time in seconds', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:00:00.000Z'));
    const nowSeconds = Math.floor(Date.now() / 1000);

    expect(signRawBody({ secret: SECRET, rawBody: JSON_BODY })).toBe(
      signRawBody({
        secret: SECRET,
        rawBody: JSON_BODY,
        timestampSeconds: nowSeconds,
      }),
    );
  });

  it.each([
    { name: 'an empty secret', secret: '', timestampSeconds: TIMESTAMP_SECONDS },
    { name: 'a negative timestamp', secret: SECRET, timestampSeconds: -1 },
    { name: 'a fractional timestamp', secret: SECRET, timestampSeconds: 1.5 },
    { name: 'a NaN timestamp', secret: SECRET, timestampSeconds: Number.NaN },
    {
      name: 'an infinite timestamp',
      secret: SECRET,
      timestampSeconds: Number.POSITIVE_INFINITY,
    },
    {
      name: 'an unsafe integer timestamp',
      secret: SECRET,
      timestampSeconds: Number.MAX_SAFE_INTEGER + 1,
    },
  ])('rejects $name', ({ secret, timestampSeconds }) => {
    expect(() => signRawBody({ secret, rawBody: JSON_BODY, timestampSeconds })).toThrow(RangeError);
  });
});

describe('signRawBodyHeader', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('formats the header as "t=<timestamp>,v1=<hex digest>"', () => {
    const header = signRawBodyHeader({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(header).toBe(`t=${TIMESTAMP_SECONDS},v1=${JSON_BODY_DIGEST}`);
  });

  it('matches signRawBody for the same timestamp', () => {
    const digest = signRawBody({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });
    const header = signRawBodyHeader({
      secret: SECRET,
      rawBody: JSON_BODY,
      timestampSeconds: TIMESTAMP_SECONDS,
    });

    expect(header).toBe(`t=${TIMESTAMP_SECONDS},v1=${digest}`);
  });

  it('defaults timestampSeconds to now and uses the same timestamp in header and digest', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:00:00.000Z'));
    const nowSeconds = Math.floor(Date.now() / 1000);

    expect(signRawBodyHeader({ secret: SECRET, rawBody: JSON_BODY })).toBe(
      signRawBodyHeader({
        secret: SECRET,
        rawBody: JSON_BODY,
        timestampSeconds: nowSeconds,
      }),
    );
  });

  it('rejects invalid signing input through signRawBody validation', () => {
    expect(() =>
      signRawBodyHeader({ secret: '', rawBody: JSON_BODY, timestampSeconds: TIMESTAMP_SECONDS }),
    ).toThrow(RangeError);
    expect(() =>
      signRawBodyHeader({ secret: SECRET, rawBody: JSON_BODY, timestampSeconds: -1 }),
    ).toThrow(RangeError);
  });
});

describe('verifyWebhookSignature', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('verifies a valid header and returns its timestamp', () => {
    expect(verifyAtNow()).toEqual({ ok: true, timestamp: TIMESTAMP_SECONDS });
  });

  it('verifies raw byte bodies and accepts an equivalent UTF-8 string', () => {
    const bytes = new TextEncoder().encode(JSON_BODY);
    const header = makeHeader(TIMESTAMP_SECONDS, bytes);

    expect(
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: bytes,
        header,
        nowSeconds: NOW_SECONDS,
      }),
    ).toEqual({ ok: true, timestamp: TIMESTAMP_SECONDS });
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: JSON_BODY,
        header,
        nowSeconds: NOW_SECONDS,
      }),
    ).toEqual({ ok: true, timestamp: TIMESTAMP_SECONDS });
  });

  it('accepts optional whitespace around fields and values', () => {
    const header = `  t = ${TIMESTAMP_SECONDS} ,  v1 = ${JSON_BODY_DIGEST}  `;

    expect(verifyAtNow({ header })).toEqual({ ok: true, timestamp: TIMESTAMP_SECONDS });
  });

  it('accepts timestamps exactly at the default tolerance boundary', () => {
    for (const timestampSeconds of [NOW_SECONDS - 300, NOW_SECONDS + 300]) {
      const header = makeHeader(timestampSeconds);
      expect(verifyAtNow({ header })).toEqual({ ok: true, timestamp: timestampSeconds });
    }
  });

  it('returns expired outside the tolerance window in the past or future', () => {
    for (const timestampSeconds of [NOW_SECONDS - 301, NOW_SECONDS + 301]) {
      const header = makeHeader(timestampSeconds);
      expect(verifyAtNow({ header })).toEqual({ ok: false, reason: 'expired' });
    }
  });

  it('respects a custom toleranceSeconds value', () => {
    const insideHeader = makeHeader(NOW_SECONDS - 10);
    const outsideHeader = makeHeader(NOW_SECONDS - 11);

    expect(verifyAtNow({ header: insideHeader, toleranceSeconds: 10 })).toEqual({
      ok: true,
      timestamp: NOW_SECONDS - 10,
    });
    expect(verifyAtNow({ header: outsideHeader, toleranceSeconds: 10 })).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('uses current Unix time when nowSeconds is omitted', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_SECONDS * 1000));

    expect(
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: JSON_BODY,
        header: makeHeader(),
      }),
    ).toEqual({ ok: true, timestamp: TIMESTAMP_SECONDS });
  });

  it('returns invalid for a wrong secret', () => {
    expect(verifyAtNow({ secret: OTHER_SECRET })).toEqual({ ok: false, reason: 'invalid' });
  });

  it('returns invalid when the raw body has been tampered with', () => {
    expect(verifyAtNow({ rawBody: `${JSON_BODY} ` })).toEqual({ ok: false, reason: 'invalid' });
  });

  it('returns invalid for a raw byte body changed by one byte', () => {
    const bytes = new TextEncoder().encode(JSON_BODY);
    const header = makeHeader(TIMESTAMP_SECONDS, bytes);
    const tampered = bytes.slice();
    tampered[0] = 0x5b;

    expect(
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: tampered,
        header,
        nowSeconds: NOW_SECONDS,
      }),
    ).toEqual({ ok: false, reason: 'invalid' });
  });

  it('returns invalid when the signature has been tampered with', () => {
    const tamperedHeader = `t=${TIMESTAMP_SECONDS},v1=b${JSON_BODY_DIGEST.slice(1)}`;

    expect(verifyAtNow({ header: tamperedHeader })).toEqual({ ok: false, reason: 'invalid' });
  });

  it.each([
    { name: 'an empty header', header: '' },
    { name: 'random text', header: 'not-a-signature' },
    { name: 'a missing v1 field', header: `t=${TIMESTAMP_SECONDS}` },
    { name: 'a missing t field', header: `v1=${JSON_BODY_DIGEST}` },
    { name: 'an empty t value', header: `t=,v1=${JSON_BODY_DIGEST}` },
    { name: 'an empty v1 value', header: `t=${TIMESTAMP_SECONDS},v1=` },
    {
      name: 'a duplicate t field',
      header: `t=${TIMESTAMP_SECONDS},t=${TIMESTAMP_SECONDS},v1=${JSON_BODY_DIGEST}`,
    },
    {
      name: 'a duplicate v1 field',
      header: `t=${TIMESTAMP_SECONDS},v1=${JSON_BODY_DIGEST},v1=${JSON_BODY_DIGEST}`,
    },
    {
      name: 'an unknown field',
      header: `t=${TIMESTAMP_SECONDS},v1=${JSON_BODY_DIGEST},v2=abc`,
    },
    {
      name: 'an unknown version prefix',
      header: `t=${TIMESTAMP_SECONDS},v0=${JSON_BODY_DIGEST}`,
    },
    { name: 'a non-numeric timestamp', header: `t=abc,v1=${JSON_BODY_DIGEST}` },
    { name: 'a negative timestamp', header: `t=-1,v1=${JSON_BODY_DIGEST}` },
    { name: 'a fractional timestamp', header: `t=1700000000.5,v1=${JSON_BODY_DIGEST}` },
    { name: 'a leading-zero timestamp', header: `t=01700000000,v1=${JSON_BODY_DIGEST}` },
    {
      name: 'an oversized timestamp',
      header: `t=99999999999999999999,v1=${JSON_BODY_DIGEST}`,
    },
    {
      name: 'a too-short signature',
      header: `t=${TIMESTAMP_SECONDS},v1=${'a'.repeat(63)}`,
    },
    {
      name: 'a too-long signature',
      header: `t=${TIMESTAMP_SECONDS},v1=${'a'.repeat(65)}`,
    },
    {
      name: 'a non-hex signature',
      header: `t=${TIMESTAMP_SECONDS},v1=${'g'.repeat(64)}`,
    },
    {
      name: 'an uppercase signature',
      header: `t=${TIMESTAMP_SECONDS},v1=${JSON_BODY_DIGEST.toUpperCase()}`,
    },
    { name: 'a missing equals sign', header: `t=${TIMESTAMP_SECONDS},${JSON_BODY_DIGEST}` },
    { name: 'a trailing comma', header: `t=${TIMESTAMP_SECONDS},v1=${JSON_BODY_DIGEST},` },
  ])('returns malformed for $name', ({ header }) => {
    expect(verifyAtNow({ header })).toEqual({ ok: false, reason: 'malformed' });
  });

  it('rejects invalid verification configuration', () => {
    const header = makeHeader();

    expect(() =>
      verifyWebhookSignature({
        secret: '',
        rawBody: JSON_BODY,
        header,
        nowSeconds: NOW_SECONDS,
      }),
    ).toThrow(RangeError);
    expect(() =>
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: JSON_BODY,
        header,
        nowSeconds: -1,
      }),
    ).toThrow(RangeError);
    expect(() =>
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: JSON_BODY,
        header,
        nowSeconds: NOW_SECONDS,
        toleranceSeconds: -1,
      }),
    ).toThrow(RangeError);
    expect(() =>
      verifyWebhookSignature({
        secret: SECRET,
        rawBody: JSON_BODY,
        header,
        nowSeconds: NOW_SECONDS,
        toleranceSeconds: 0.5,
      }),
    ).toThrow(RangeError);
  });
});
