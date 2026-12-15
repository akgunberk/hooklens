export interface BackoffOptions {
  maxDelayMs?: number;
}

function assertPositiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

/**
 * Matches BullMQ's exponential backoff: after failed attempt N (1-based), the next
 * attempt waits baseDelayMs * 2^(N-1), optionally clamped to maxDelayMs. No jitter.
 */
export function computeBackoffDelayMs(
  failedAttempt: number,
  baseDelayMs: number,
  options: BackoffOptions = {},
): number {
  assertPositiveSafeInteger(failedAttempt, 'failedAttempt');
  assertPositiveSafeInteger(baseDelayMs, 'baseDelayMs');

  const { maxDelayMs } = options;
  if (maxDelayMs !== undefined) {
    assertPositiveSafeInteger(maxDelayMs, 'maxDelayMs');
  }

  const doublings = failedAttempt - 1;

  if (maxDelayMs !== undefined) {
    // Iterative doubling avoids overflow for huge attempt counts and stops as soon as the cap is reached.
    let delay = baseDelayMs;
    for (let step = 0; step < doublings; step += 1) {
      if (delay >= maxDelayMs) {
        return maxDelayMs;
      }
      delay = delay > Math.floor(maxDelayMs / 2) ? maxDelayMs : delay * 2;
    }
    return Math.min(delay, maxDelayMs);
  }

  const delay = baseDelayMs * 2 ** doublings;
  if (!Number.isSafeInteger(delay)) {
    throw new RangeError('backoff delay exceeds Number.MAX_SAFE_INTEGER');
  }

  return delay;
}
