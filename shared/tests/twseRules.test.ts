import { describe, expect, it } from 'vitest';
import {
  MIN_TWSE_PRICE,
  TWSE_TICK_TIERS,
  calculateDailyLimits,
  countTicksBetween,
  formatTwsePrice,
  fromCents,
  getTickSize,
  getTickSizeDown,
  isValidTick,
  snapToTick,
  stepPriceByTicks,
  stepTick,
  toCents,
} from '@twse/shared';

describe('F1: twseRules — Official 6-Tier TWSE Tick & ±10% Daily Limit Math', () => {
  describe('TWSE_TICK_TIERS schedule & cent helpers', () => {
    it('defines all 6 official TWSE tick tiers in ascending order', () => {
      expect(TWSE_TICK_TIERS).toHaveLength(6);
      expect(TWSE_TICK_TIERS.map((t) => t.tickSize)).toEqual([
        0.01, 0.05, 0.1, 0.5, 1.0, 5.0,
      ]);
      expect(MIN_TWSE_PRICE).toBe(0.01);
    });

    it('converts cleanly between TWD and integer cents without -0 or drift', () => {
      expect(toCents(0)).toBe(0);
      expect(Object.is(toCents(-0), 0)).toBe(true);
      expect(toCents(10.15)).toBe(1015);
      expect(toCents(0.1 + 0.2)).toBe(30);
      expect(fromCents(1015)).toBe(10.15);
      expect(fromCents(0)).toBe(0);
      expect(Object.is(fromCents(-0), 0)).toBe(true);
    });

    it('throws RangeError on non-finite toCents/fromCents inputs', () => {
      expect(() => toCents(Number.NaN)).toThrow(RangeError);
      expect(() => toCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
      expect(() => fromCents(Number.NaN)).toThrow(RangeError);
      expect(() => fromCents(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    });
  });

  describe('getTickSize & getTickSizeDown', () => {
    it('returns exact tick sizes across all 6 tiers and exact lower boundaries', () => {
      const cases: Array<[number, number]> = [
        [0.01, 0.01],
        [9.99, 0.01],
        [10.0, 0.05],
        [49.95, 0.05],
        [50.0, 0.1],
        [99.9, 0.1],
        [100.0, 0.5],
        [499.5, 0.5],
        [500.0, 1.0],
        [999.0, 1.0],
        [1000.0, 5.0],
        [2500.0, 5.0],
      ];
      for (const [price, expected] of cases) {
        expect(getTickSize(price)).toBe(expected);
      }
    });

    it('returns lower-tier tick size when stepping down from exact tier boundaries', () => {
      expect(getTickSizeDown(10.0)).toBe(0.01);
      expect(getTickSizeDown(50.0)).toBe(0.05);
      expect(getTickSizeDown(100.0)).toBe(0.1);
      expect(getTickSizeDown(500.0)).toBe(0.5);
      expect(getTickSizeDown(1000.0)).toBe(1.0);
      expect(getTickSizeDown(1005.0)).toBe(5.0);
      expect(getTickSizeDown(0.01)).toBe(0.01);
    });

    it('throws RangeError for non-positive or non-finite prices', () => {
      for (const bad of [0, -1, -0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => getTickSize(bad)).toThrow(RangeError);
        expect(() => getTickSizeDown(bad)).toThrow(RangeError);
      }
    });
  });

  describe('stepPriceByTicks / stepTick', () => {
    it('steps down across every exact tier boundary (10/50/100/500/1000)', () => {
      expect(stepPriceByTicks(10.0, -1)).toBe(9.99);
      expect(stepPriceByTicks(50.0, -1)).toBe(49.95);
      expect(stepPriceByTicks(100.0, -1)).toBe(99.9);
      expect(stepPriceByTicks(500.0, -1)).toBe(499.5);
      expect(stepPriceByTicks(1000.0, -1)).toBe(999.0);
    });

    it('steps up across every exact tier boundary', () => {
      expect(stepPriceByTicks(9.99, 1)).toBe(10.0);
      expect(stepPriceByTicks(10.0, 1)).toBe(10.05);
      expect(stepPriceByTicks(49.95, 1)).toBe(50.0);
      expect(stepPriceByTicks(50.0, 1)).toBe(50.1);
      expect(stepPriceByTicks(99.9, 1)).toBe(100.0);
      expect(stepPriceByTicks(100.0, 1)).toBe(100.5);
      expect(stepPriceByTicks(499.5, 1)).toBe(500.0);
      expect(stepPriceByTicks(500.0, 1)).toBe(501.0);
      expect(stepPriceByTicks(999.0, 1)).toBe(1000.0);
      expect(stepPriceByTicks(1000.0, 1)).toBe(1005.0);
    });

    it('handles multi-tick cross-tier stepping and large tick counts in O(1)', () => {
      expect(stepPriceByTicks(9.99, 2)).toBe(10.05);
      expect(stepPriceByTicks(99.9, 2)).toBe(100.5);
      expect(stepPriceByTicks(100.5, -2)).toBe(99.9);
      expect(stepPriceByTicks(999.0, 2)).toBe(1005.0);
      expect(stepPriceByTicks(1005.0, -2)).toBe(999.0);
      expect(stepTick(0.01, 3599)).toBe(1000.0);
      expect(stepTick(1000.0, -3599)).toBe(0.01);
    });

    it('clamps at MIN_TWSE_PRICE (0.01) and preserves price on 0 steps', () => {
      expect(stepPriceByTicks(0.02, -10)).toBe(0.01);
      expect(stepPriceByTicks(10.0, 0)).toBe(10.0);
    });

    it('throws RangeError on non-integer ticks or invalid price', () => {
      expect(() => stepPriceByTicks(100, 1.5)).toThrow(RangeError);
      expect(() => stepPriceByTicks(100, Number.NaN)).toThrow(RangeError);
      expect(() => stepPriceByTicks(0, 1)).toThrow(RangeError);
    });
  });

  describe('snapToTick', () => {
    it('handles sub-cent inputs near 10.00 boundary without premature cent rounding', () => {
      expect(snapToTick(9.996, 'nearest')).toBe(10.0);
      expect(snapToTick(9.996, 'floor')).toBe(9.99);
      expect(snapToTick(9.996, 'ceil')).toBe(10.0);
    });

    it('handles half-up midpoint and tier-boundary snapping accurately', () => {
      expect(snapToTick(99.96, 'nearest')).toBe(100.0);
      expect(snapToTick(99.96, 'floor')).toBe(99.9);
      expect(snapToTick(99.96, 'ceil')).toBe(100.0);
      expect(snapToTick(100.24, 'nearest')).toBe(100.0);
      expect(snapToTick(100.249, 'nearest')).toBe(100.0);
      expect(snapToTick(100.25, 'nearest')).toBe(100.5);
      expect(snapToTick(100.25, 'floor')).toBe(100.0);
      expect(snapToTick(100.25, 'ceil')).toBe(100.5);
    });

    it('clamps tiny positive prices to 0.01 and absorbs IEEE-754 drift', () => {
      expect(snapToTick(0.004, 'floor')).toBe(0.01);
      expect(snapToTick(0.004, 'nearest')).toBe(0.01);
      expect(snapToTick(0.1 + 0.2, 'nearest')).toBe(0.3);
      expect(snapToTick(19.95 + 0.05, 'nearest')).toBe(20.0);
    });

    it('throws RangeError on invalid prices', () => {
      expect(() => snapToTick(0)).toThrow(RangeError);
      expect(() => snapToTick(-10)).toThrow(RangeError);
      expect(() => snapToTick(Number.NaN)).toThrow(RangeError);
    });
  });

  describe('isValidTick', () => {
    it('validates legal ticks including IEEE-754 float sums', () => {
      expect(isValidTick(0.01)).toBe(true);
      expect(isValidTick(0.1 + 0.2)).toBe(true);
      expect(isValidTick(19.95 + 0.05)).toBe(true);
      expect(isValidTick(50.1)).toBe(true);
      expect(isValidTick(100.5)).toBe(true);
      expect(isValidTick(501.0)).toBe(true);
      expect(isValidTick(1005.0)).toBe(true);
    });

    it('rejects off-tick prices and invalid values without throwing', () => {
      expect(isValidTick(9.996)).toBe(false);
      expect(isValidTick(10.01)).toBe(false);
      expect(isValidTick(50.05)).toBe(false);
      expect(isValidTick(100.25)).toBe(false);
      expect(isValidTick(500.5)).toBe(false);
      expect(isValidTick(1001.0)).toBe(false);
      expect(isValidTick(0.005)).toBe(false);
      expect(isValidTick(0)).toBe(false);
      expect(isValidTick(-5)).toBe(false);
      expect(isValidTick(Number.NaN)).toBe(false);
      expect(isValidTick(Number.POSITIVE_INFINITY)).toBe(false);
    });
  });

  describe('countTicksBetween', () => {
    it('is signed, antisymmetric, and exact across tier boundaries', () => {
      expect(countTicksBetween(99.9, 100.5)).toBe(2);
      expect(countTicksBetween(100.5, 99.9)).toBe(-2);
      expect(countTicksBetween(9.99, 10.05)).toBe(2);
      expect(countTicksBetween(10.05, 9.99)).toBe(-2);
      expect(countTicksBetween(499.5, 501.0)).toBe(2);
      expect(countTicksBetween(999.0, 1005.0)).toBe(2);
      expect(countTicksBetween(100.0, 100.0)).toBe(0);
    });

    it('matches stepPriceByTicks as an exact inverse across all tiers', () => {
      const anchors = [0.01, 9.99, 10.0, 49.95, 50.0, 99.9, 100.0, 499.5, 500.0, 999.0, 1000.0];
      for (const a of anchors) {
        const stepped = stepPriceByTicks(a, 15);
        expect(countTicksBetween(a, stepped)).toBe(15);
        expect(countTicksBetween(stepped, a)).toBe(-15);
      }
    });
  });

  describe('calculateDailyLimits', () => {
    it('computes exact ±10% limits across all tiers without float drift', () => {
      const cases: Array<[number, number, number]> = [
        [10.0, 11.0, 9.0],
        [50.0, 55.0, 45.0],
        [53.3, 58.6, 48.0],
        [99.9, 109.5, 90.0],
        [100.0, 110.0, 90.0],
        [910.0, 1000.0, 819.0],
        [1000.0, 1100.0, 900.0],
        [0.5, 0.55, 0.45],
        [0.05, 0.05, 0.05],
        [0.01, 0.01, 0.01],
      ];

      for (const [ref, expectedUp, expectedDown] of cases) {
        const result = calculateDailyLimits(ref);
        expect(result.referencePrice).toBe(ref);
        expect(result.limitUp).toBe(expectedUp);
        expect(result.limitDown).toBe(expectedDown);
        expect(isValidTick(result.limitUp)).toBe(true);
        expect(isValidTick(result.limitDown)).toBe(true);
      }
    });

    it('throws RangeError on non-positive or non-finite referencePrice', () => {
      expect(() => calculateDailyLimits(0)).toThrow(RangeError);
      expect(() => calculateDailyLimits(-100)).toThrow(RangeError);
      expect(() => calculateDailyLimits(Number.NaN)).toThrow(RangeError);
    });
  });

  describe('formatTwsePrice', () => {
    it('formats fixed2 and tier modes cleanly and handles non-finite inputs', () => {
      expect(formatTwsePrice(53.3)).toBe('53.30');
      expect(formatTwsePrice(1000)).toBe('1000.00');
      expect(formatTwsePrice(99.9, 'tier')).toBe('99.90');
      expect(formatTwsePrice(100.5, 'tier')).toBe('100.5');
      expect(formatTwsePrice(500, 'tier')).toBe('500');
      expect(formatTwsePrice(1050, 'tier')).toBe('1050');
      expect(formatTwsePrice(Number.NaN)).toBe('--');
      expect(formatTwsePrice(Number.POSITIVE_INFINITY, 'tier')).toBe('--');
    });
  });
});
