import { describe, expect, it } from 'vitest';
import { computeBackoffDelayMs } from './backoff.js';

describe('computeBackoffDelayMs', () => {
  it('doubles the delay after each failed attempt starting at baseDelayMs', () => {
    const delays = [1, 2, 3, 4].map((attempt) => computeBackoffDelayMs(attempt, 1000));

    expect(delays).toEqual([1000, 2000, 4000, 8000]);
  });

  it('supports base delays other than 1000ms', () => {
    expect(computeBackoffDelayMs(1, 250)).toBe(250);
    expect(computeBackoffDelayMs(3, 250)).toBe(1000);
  });

  it('clamps to maxDelayMs once doubling reaches the cap', () => {
    expect(computeBackoffDelayMs(1, 1000, { maxDelayMs: 5000 })).toBe(1000);
    expect(computeBackoffDelayMs(2, 1000, { maxDelayMs: 5000 })).toBe(2000);
    expect(computeBackoffDelayMs(3, 1000, { maxDelayMs: 5000 })).toBe(4000);
    expect(computeBackoffDelayMs(4, 1000, { maxDelayMs: 5000 })).toBe(5000);
    expect(computeBackoffDelayMs(100, 1000, { maxDelayMs: 5000 })).toBe(5000);
    expect(computeBackoffDelayMs(Number.MAX_SAFE_INTEGER, 1000, { maxDelayMs: 5000 })).toBe(5000);
  });

  it('returns maxDelayMs when baseDelayMs is already above the cap', () => {
    expect(computeBackoffDelayMs(1, 10_000, { maxDelayMs: 5000 })).toBe(5000);
  });

  it('returns the largest safe power-of-two delay and rejects overflow without a cap', () => {
    expect(computeBackoffDelayMs(53, 1)).toBe(4_503_599_627_370_496);
    expect(() => computeBackoffDelayMs(54, 1)).toThrow(RangeError);
    expect(() => computeBackoffDelayMs(2, Number.MAX_SAFE_INTEGER)).toThrow(RangeError);
  });

  it.each([
    { name: 'a zero attempt', attempt: 0, base: 1000, max: undefined },
    { name: 'a negative attempt', attempt: -1, base: 1000, max: undefined },
    { name: 'a fractional attempt', attempt: 1.5, base: 1000, max: undefined },
    { name: 'a NaN attempt', attempt: Number.NaN, base: 1000, max: undefined },
    {
      name: 'an infinite attempt',
      attempt: Number.POSITIVE_INFINITY,
      base: 1000,
      max: undefined,
    },
    {
      name: 'an unsafe integer attempt',
      attempt: Number.MAX_SAFE_INTEGER + 1,
      base: 1000,
      max: undefined,
    },
    { name: 'a zero base delay', attempt: 1, base: 0, max: undefined },
    { name: 'a negative base delay', attempt: 1, base: -100, max: undefined },
    { name: 'a fractional base delay', attempt: 1, base: 10.5, max: undefined },
    { name: 'a NaN base delay', attempt: 1, base: Number.NaN, max: undefined },
    { name: 'a zero max delay', attempt: 1, base: 1000, max: 0 },
    { name: 'a negative max delay', attempt: 1, base: 1000, max: -1 },
    { name: 'a fractional max delay', attempt: 1, base: 1000, max: 10.5 },
    { name: 'a NaN max delay', attempt: 1, base: 1000, max: Number.NaN },
    {
      name: 'an unsafe max delay',
      attempt: 1,
      base: 1000,
      max: Number.MAX_SAFE_INTEGER + 1,
    },
  ])('rejects $name', ({ attempt, base, max }) => {
    const call = (): number =>
      max === undefined
        ? computeBackoffDelayMs(attempt, base)
        : computeBackoffDelayMs(attempt, base, { maxDelayMs: max });

    expect(call).toThrow(RangeError);
  });
});
