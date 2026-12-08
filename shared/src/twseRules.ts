import type {
  DailyPriceLimits,
  PriceFormatMode,
  TickSnapMode,
  TwseTickTier,
} from './types.js';

export const MIN_TWSE_PRICE = 0.01;
export const MIN_TWSE_PRICE_CENTS = 1;

const MICRO_SCALE = 1_000_000;
const MICROS_PER_CENT = 10_000;

/**
 * Official 6-tier TWSE / TPEx stock tick-size schedule.
 * Every tier boundary (10, 50, 100, 500, 1000) is an exact integer multiple
 * of both adjacent tiers' tick sizes, giving a bijective O(1) tick index.
 */
export const TWSE_TICK_TIERS: readonly TwseTickTier[] = [
  {
    minPrice: 0,
    maxPrice: 10,
    tickSize: 0.01,
    minCents: 1,
    maxCents: 1_000,
    tickCents: 1,
    startIndex: 0,
  },
  {
    minPrice: 10,
    maxPrice: 50,
    tickSize: 0.05,
    minCents: 1_000,
    maxCents: 5_000,
    tickCents: 5,
    startIndex: 999,
  },
  {
    minPrice: 50,
    maxPrice: 100,
    tickSize: 0.1,
    minCents: 5_000,
    maxCents: 10_000,
    tickCents: 10,
    startIndex: 1_799,
  },
  {
    minPrice: 100,
    maxPrice: 500,
    tickSize: 0.5,
    minCents: 10_000,
    maxCents: 50_000,
    tickCents: 50,
    startIndex: 2_299,
  },
  {
    minPrice: 500,
    maxPrice: 1_000,
    tickSize: 1.0,
    minCents: 50_000,
    maxCents: 100_000,
    tickCents: 100,
    startIndex: 3_099,
  },
  {
    minPrice: 1_000,
    maxPrice: Number.POSITIVE_INFINITY,
    tickSize: 5.0,
    minCents: 100_000,
    maxCents: Number.POSITIVE_INFINITY,
    tickCents: 500,
    startIndex: 3_599,
  },
] as const;

function assertPositiveFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number, got ${String(value)}`);
  }
}

function getTickMicrosForMicros(micros: number): number {
  if (micros < 10_000_000) return 10_000;
  if (micros < 50_000_000) return 50_000;
  if (micros < 100_000_000) return 100_000;
  if (micros < 500_000_000) return 500_000;
  if (micros < 1_000_000_000) return 1_000_000;
  return 5_000_000;
}

function getTickCentsForCents(cents: number): number {
  if (cents < 1_000) return 1;
  if (cents < 5_000) return 5;
  if (cents < 10_000) return 10;
  if (cents < 50_000) return 50;
  if (cents < 100_000) return 100;
  return 500;
}

function priceCentsToTickIndex(cents: number): number {
  if (cents < 1_000) return cents - 1;
  if (cents < 5_000) return 999 + (cents - 1_000) / 5;
  if (cents < 10_000) return 1_799 + (cents - 5_000) / 10;
  if (cents < 50_000) return 2_299 + (cents - 10_000) / 50;
  if (cents < 100_000) return 3_099 + (cents - 50_000) / 100;
  return 3_599 + (cents - 100_000) / 500;
}

function tickIndexToPriceCents(index: number): number {
  const idx = Math.max(0, Math.trunc(index));
  if (idx < 999) return 1 + idx;
  if (idx < 1_799) return 1_000 + (idx - 999) * 5;
  if (idx < 2_299) return 5_000 + (idx - 1_799) * 10;
  if (idx < 3_099) return 10_000 + (idx - 2_299) * 50;
  if (idx < 3_599) return 50_000 + (idx - 3_099) * 100;
  return 100_000 + (idx - 3_599) * 500;
}

/**
 * Converts a finite TWD price to integer cents (0.01 TWD = 1 cent).
 */
export function toCents(price: number): number {
  if (typeof price !== 'number' || !Number.isFinite(price)) {
    throw new RangeError(`price must be a finite number, got ${String(price)}`);
  }
  const c = Math.round(price * 100);
  return c === 0 ? 0 : c;
}

/**
 * Converts integer cents back to an exact TWD decimal number.
 */
export function fromCents(cents: number): number {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) {
    throw new RangeError(`cents must be a finite number, got ${String(cents)}`);
  }
  const v = Math.round(cents) / 100;
  return v === 0 ? 0 : v;
}

/**
 * Returns the TWSE tick size at or stepping UP from `price`.
 */
export function getTickSize(price: number): number {
  assertPositiveFinite(price, 'price');
  const micros = Math.round(price * MICRO_SCALE);
  if (micros < 10_000_000) return 0.01;
  if (micros < 50_000_000) return 0.05;
  if (micros < 100_000_000) return 0.1;
  if (micros < 500_000_000) return 0.5;
  if (micros < 1_000_000_000) return 1.0;
  return 5.0;
}

/**
 * Returns the TWSE tick size when stepping DOWN from `price`.
 * At exact tier boundaries (10, 50, 100, 500, 1000), returns the lower tier's tick size.
 */
export function getTickSizeDown(price: number): number {
  assertPositiveFinite(price, 'price');
  const micros = Math.round(price * MICRO_SCALE);
  if (micros <= 10_000_000) return 0.01;
  if (micros <= 50_000_000) return 0.05;
  if (micros <= 100_000_000) return 0.1;
  if (micros <= 500_000_000) return 0.5;
  if (micros <= 1_000_000_000) return 1.0;
  return 5.0;
}

/**
 * Snaps a positive finite price to a valid TWSE tick using micro-TWD integer arithmetic.
 * Mode 'nearest' uses half-up tie breaking. Minimum returned price is 0.01 TWD.
 */
export function snapToTick(price: number, mode: TickSnapMode = 'nearest'): number {
  assertPositiveFinite(price, 'price');
  const micros = Math.round(price * MICRO_SCALE);
  const tickMicros = getTickMicrosForMicros(micros);

  let snappedMicros: number;
  if (mode === 'floor') {
    snappedMicros = Math.floor(micros / tickMicros) * tickMicros;
  } else if (mode === 'ceil') {
    snappedMicros = Math.ceil(micros / tickMicros) * tickMicros;
  } else {
    const rem = micros % tickMicros;
    snappedMicros = rem * 2 >= tickMicros ? micros - rem + tickMicros : micros - rem;
  }

  const clampedMicros = Math.max(MICROS_PER_CENT, snappedMicros);
  return fromCents(Math.round(clampedMicros / MICROS_PER_CENT));
}

/**
 * Returns true iff `price` is a positive finite number aligned to a valid TWSE tick.
 * Never throws on invalid inputs.
 */
export function isValidTick(price: number): boolean {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    return false;
  }
  const micros = Math.round(price * MICRO_SCALE);
  if (micros < MICROS_PER_CENT) {
    return false;
  }
  const tickMicros = getTickMicrosForMicros(micros);
  return micros % tickMicros === 0;
}

/**
 * Steps a price up or down by an integer number of TWSE ticks in O(1) time,
 * seamlessly crossing tier boundaries (10, 50, 100, 500, 1000).
 * Clamps at MIN_TWSE_PRICE (0.01 TWD).
 */
export function stepPriceByTicks(price: number, ticks: number): number {
  assertPositiveFinite(price, 'price');
  if (typeof ticks !== 'number' || !Number.isInteger(ticks)) {
    throw new RangeError(`ticks must be an integer, got ${String(ticks)}`);
  }
  const baseCents = toCents(snapToTick(price, 'nearest'));
  const targetIndex = Math.max(0, priceCentsToTickIndex(baseCents) + ticks);
  return fromCents(tickIndexToPriceCents(targetIndex));
}

/** Alias for `stepPriceByTicks`. */
export const stepTick = stepPriceByTicks;

/**
 * Counts the exact signed number of TWSE ticks from `fromPrice` to `toPrice` in O(1) time.
 * Positive when `toPrice > fromPrice`, negative when `toPrice < fromPrice`, 0 when equal.
 */
export function countTicksBetween(fromPrice: number, toPrice: number): number {
  assertPositiveFinite(fromPrice, 'fromPrice');
  assertPositiveFinite(toPrice, 'toPrice');
  const fromCentsVal = toCents(snapToTick(fromPrice, 'nearest'));
  const toCentsVal = toCents(snapToTick(toPrice, 'nearest'));
  return priceCentsToTickIndex(toCentsVal) - priceCentsToTickIndex(fromCentsVal);
}

/**
 * Computes official TWSE ±10% daily price limits using exact integer-cent arithmetic:
 * - limitUp: floor(referencePrice * 1.10) floored to the applicable TWSE tick.
 * - limitDown: ceil(referencePrice * 0.90) ceiled to the applicable TWSE tick.
 */
export function calculateDailyLimits(referencePrice: number): DailyPriceLimits {
  assertPositiveFinite(referencePrice, 'referencePrice');
  const refCents = Math.max(MIN_TWSE_PRICE_CENTS, toCents(referencePrice));

  const rawUpCents = Math.floor((refCents * 11) / 10);
  const upTickCents = getTickCentsForCents(rawUpCents);
  const limitUpCents = Math.max(
    MIN_TWSE_PRICE_CENTS,
    Math.floor(rawUpCents / upTickCents) * upTickCents,
  );

  const rawDownCents = Math.ceil((refCents * 9) / 10);
  const downTickCents = getTickCentsForCents(rawDownCents);
  const limitDownCents = Math.max(
    MIN_TWSE_PRICE_CENTS,
    Math.ceil(rawDownCents / downTickCents) * downTickCents,
  );

  return {
    referencePrice: fromCents(refCents),
    limitUp: fromCents(limitUpCents),
    limitDown: fromCents(limitDownCents),
  };
}

/**
 * Formats a TWSE price for display.
 * - 'fixed2': always 2 decimal places (default)
 * - 'tier': 2 decimals (< 100), 1 decimal (100..499.5), 0 decimals (>= 500)
 */
export function formatTwsePrice(price: number, mode: PriceFormatMode = 'fixed2'): string {
  if (typeof price !== 'number' || !Number.isFinite(price)) {
    return '--';
  }
  if (mode === 'fixed2') {
    return price.toFixed(2);
  }
  const abs = Math.abs(price);
  if (abs < 100) return price.toFixed(2);
  if (abs < 500) return price.toFixed(1);
  return price.toFixed(0);
}
