import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_TOLERANCE_SECONDS = 300;
const SIGNATURE_VERSION = 'v1';
const UNIX_SECONDS_PATTERN = /^(0|[1-9]\d*)$/;
const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/;

export type RawBody = string | Uint8Array;

export type VerifyFailureReason = 'malformed' | 'expired' | 'invalid';

export type VerifyResult =
  { ok: true; timestamp: number } | { ok: false; reason: VerifyFailureReason };

export interface WebhookCredentials {
  secret: string;
  rawBody: RawBody;
}

export type SignInput = WebhookCredentials & {
  timestampSeconds?: number;
};

export type VerifyWebhookInput = WebhookCredentials & {
  header: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
};

function assertSecret(secret: string): void {
  if (secret.length === 0) {
    throw new RangeError('signing secret must not be empty');
  }
}

function assertNonNegativeSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
}

function toSigningMessage(timestampSeconds: number, rawBody: RawBody): Buffer {
  if (typeof rawBody === 'string') {
    return Buffer.from(`${timestampSeconds}.${rawBody}`, 'utf8');
  }

  return Buffer.concat([Buffer.from(`${timestampSeconds}.`, 'utf8'), rawBody]);
}

/**
 * Returns the lowercase hex HMAC-SHA256 digest for "<timestampSeconds>.<rawBody>".
 * Raw bytes are signed as-is; they are never decoded to a string.
 */
export const signRawBody = ({
  secret,
  rawBody,
  timestampSeconds = Math.floor(Date.now() / 1000),
}: SignInput): string => {
  assertSecret(secret);
  assertNonNegativeSafeInteger(timestampSeconds, 'timestampSeconds');

  return createHmac('sha256', secret)
    .update(toSigningMessage(timestampSeconds, rawBody))
    .digest('hex');
};

/**
 * Returns the full header value: "t=<unix-seconds>,v1=<hex digest>".
 */
export const signRawBodyHeader = ({
  secret,
  rawBody,
  timestampSeconds = Math.floor(Date.now() / 1000),
}: SignInput): string => {
  const digest = signRawBody({ secret, rawBody, timestampSeconds });
  return `t=${timestampSeconds},${SIGNATURE_VERSION}=${digest}`;
};

interface ParsedSignatureHeader {
  timestamp: number;
  signatureHex: string;
}

function parseSignatureHeader(header: string): ParsedSignatureHeader | null {
  const fields = new Map<string, string>();

  for (const rawPart of header.split(',')) {
    const part = rawPart.trim();
    const separatorIndex = part.indexOf('=');
    if (separatorIndex <= 0) {
      return null;
    }

    const key = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();

    if ((key !== 't' && key !== SIGNATURE_VERSION) || value.length === 0 || fields.has(key)) {
      return null;
    }

    fields.set(key, value);
  }

  const timestampText = fields.get('t');
  const signatureHex = fields.get(SIGNATURE_VERSION);

  if (timestampText === undefined || signatureHex === undefined) {
    return null;
  }

  if (!UNIX_SECONDS_PATTERN.test(timestampText) || !HEX_SHA256_PATTERN.test(signatureHex)) {
    return null;
  }

  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp)) {
    return null;
  }

  return { timestamp, signatureHex };
}

/**
 * Verifies a webhook signature header over the exact raw body.
 * The timestamp window defaults to ±300 seconds (inclusive: exactly 300 seconds is accepted).
 * Malformed, expired, or cryptographically invalid headers return a result instead of throwing.
 * Invalid configuration (empty secret, bad clock/tolerance values) throws RangeError.
 */
export const verifyWebhookSignature = ({
  secret,
  rawBody,
  header,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
}: VerifyWebhookInput): VerifyResult => {
  assertSecret(secret);
  assertNonNegativeSafeInteger(nowSeconds, 'nowSeconds');
  assertNonNegativeSafeInteger(toleranceSeconds, 'toleranceSeconds');

  const parsed = parseSignatureHeader(header);
  if (parsed === null) {
    return { ok: false, reason: 'malformed' };
  }

  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    return { ok: false, reason: 'expired' };
  }

  const expected = Buffer.from(
    signRawBody({ secret, rawBody, timestampSeconds: parsed.timestamp }),
    'hex',
  );
  const received = Buffer.from(parsed.signatureHex, 'hex');

  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { ok: false, reason: 'invalid' };
  }

  return { ok: true, timestamp: parsed.timestamp };
};
