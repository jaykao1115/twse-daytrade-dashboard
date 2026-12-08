import { describe, expect, it } from 'vitest';
import {
  TAIPEI_UTC_OFFSET_MS,
  formatCountdown,
  getMarketSession,
  getTaipeiTimeParts,
  isTradingDay,
} from '@twse/shared';

function utc(iso: string): Date {
  return new Date(iso);
}

describe('F2: marketSession — Deterministic Asia/Taipei (UTC+8) Clock & v6 Discipline', () => {
  it('exports exact UTC+8 offset constant', () => {
    expect(TAIPEI_UTC_OFFSET_MS).toBe(28_800_000);
  });

  describe('UTC-to-Taipei date rollover', () => {
    it('rolls UTC 16:00:00 over to next day 00:00:00 in Asia/Taipei', () => {
      // Sun 2026-12-06 16:00:00Z === Mon 2026-12-07 00:00:00 TST
      const parts = getTaipeiTimeParts(utc('2026-12-06T16:00:00Z'));
      expect(parts.taipeiDateStr).toBe('2026-12-07');
      expect(parts.taipeiTimeStr).toBe('00:00:00');
      expect(parts.dayOfWeek).toBe(1); // Monday
      expect(isTradingDay(utc('2026-12-06T16:00:00Z'))).toBe(true);
    });

    it('treats UTC 15:59:59 on Sunday as Sunday 23:59:59 TST (non-trading)', () => {
      const parts = getTaipeiTimeParts(utc('2026-12-06T15:59:59Z'));
      expect(parts.taipeiDateStr).toBe('2026-12-06');
      expect(parts.taipeiTimeStr).toBe('23:59:59');
      expect(parts.dayOfWeek).toBe(0); // Sunday
      expect(isTradingDay(utc('2026-12-06T15:59:59Z'))).toBe(false);
    });
  });

  describe('exact boundary seconds on a trading day (Mon 2026-12-07)', () => {
    it('08:29:59 TST -> CLOSED (休市), 1s until PRE_MARKET', () => {
      const s = getMarketSession(utc('2026-12-07T00:29:59Z'));
      expect(s.taipeiTimeStr).toBe('08:29:59');
      expect(s.phase).toBe('CLOSED');
      expect(s.label).toBe('休市');
      expect(s.v6Phase).toBe('BEFORE_OPEN');
      expect(s.isTradingDay).toBe(true);
      expect(s.isMarketOpen).toBe(false);
      expect(s.isEntryWindowOpen).toBe(false);
      expect(s.isPastEntryCutoff).toBe(false);
      expect(s.isForceExitWarning).toBe(false);
      expect(s.nextTransition.nextPhase).toBe('PRE_MARKET');
      expect(s.nextTransition.secondsUntil).toBe(1);
      expect(s.nextTransition.countdownStr).toBe('00:00:01');
    });

    it('08:30:00 TST -> PRE_MARKET (盤前試撮), 30m until CONTINUOUS', () => {
      const s = getMarketSession(utc('2026-12-07T00:30:00Z'));
      expect(s.phase).toBe('PRE_MARKET');
      expect(s.label).toBe('盤前試撮');
      expect(s.v6Phase).toBe('BEFORE_OPEN');
      expect(s.isMarketOpen).toBe(false);
      expect(s.nextTransition.nextPhase).toBe('CONTINUOUS');
      expect(s.nextTransition.countdownStr).toBe('00:30:00');
    });

    it('08:59:59 TST -> PRE_MARKET, 1s until CONTINUOUS', () => {
      const s = getMarketSession(utc('2026-12-07T00:59:59Z'));
      expect(s.phase).toBe('PRE_MARKET');
      expect(s.isEntryWindowOpen).toBe(false);
      expect(s.nextTransition.nextPhase).toBe('CONTINUOUS');
      expect(s.nextTransition.countdownStr).toBe('00:00:01');
    });

    it('09:00:00 TST -> CONTINUOUS (盤中交易), entry window open', () => {
      const s = getMarketSession(utc('2026-12-07T01:00:00Z'));
      expect(s.phase).toBe('CONTINUOUS');
      expect(s.label).toBe('盤中交易');
      expect(s.v6Phase).toBe('ENTRY_WINDOW');
      expect(s.isMarketOpen).toBe(true);
      expect(s.isEntryWindowOpen).toBe(true);
      expect(s.isPastEntryCutoff).toBe(false);
      expect(s.isForceExitWarning).toBe(false);
      expect(s.nextTransition.nextPhase).toBe('CLOSING_AUCTION');
    });

    it('10:29:59 TST -> still inside entry window', () => {
      const s = getMarketSession(utc('2026-12-07T02:29:59Z'));
      expect(s.phase).toBe('CONTINUOUS');
      expect(s.v6Phase).toBe('ENTRY_WINDOW');
      expect(s.isEntryWindowOpen).toBe(true);
      expect(s.isPastEntryCutoff).toBe(false);
    });

    it('10:30:00 TST -> entry window closes (v6 NO_NEW_ENTRY)', () => {
      const s = getMarketSession(utc('2026-12-07T02:30:00Z'));
      expect(s.phase).toBe('CONTINUOUS');
      expect(s.v6Phase).toBe('NO_NEW_ENTRY');
      expect(s.isEntryWindowOpen).toBe(false);
      expect(s.isPastEntryCutoff).toBe(true);
      expect(s.isForceExitWarning).toBe(false);
    });

    it('13:19:59 TST -> not yet in force exit warning', () => {
      const s = getMarketSession(utc('2026-12-07T05:19:59Z'));
      expect(s.phase).toBe('CONTINUOUS');
      expect(s.isPastEntryCutoff).toBe(true);
      expect(s.isForceExitWarning).toBe(false);
    });

    it('13:20:00 TST -> enters force exit warning window (v6 FORCE_EXIT_WARNING)', () => {
      const s = getMarketSession(utc('2026-12-07T05:20:00Z'));
      expect(s.phase).toBe('CONTINUOUS');
      expect(s.v6Phase).toBe('FORCE_EXIT_WARNING');
      expect(s.isForceExitWarning).toBe(true);
      expect(s.nextTransition.nextPhase).toBe('CLOSING_AUCTION');
      expect(s.nextTransition.countdownStr).toBe('00:05:00');
    });

    it('13:24:59 TST -> last second of CONTINUOUS before CLOSING_AUCTION', () => {
      const s = getMarketSession(utc('2026-12-07T05:24:59Z'));
      expect(s.phase).toBe('CONTINUOUS');
      expect(s.isForceExitWarning).toBe(true);
      expect(s.nextTransition.nextPhase).toBe('CLOSING_AUCTION');
      expect(s.nextTransition.countdownStr).toBe('00:00:01');
    });

    it('13:25:00 TST -> CLOSING_AUCTION (收盤試撮), force exit warning stays true', () => {
      const s = getMarketSession(utc('2026-12-07T05:25:00Z'));
      expect(s.phase).toBe('CLOSING_AUCTION');
      expect(s.label).toBe('收盤試撮');
      expect(s.v6Phase).toBe('FORCE_EXIT_WARNING');
      expect(s.isMarketOpen).toBe(true);
      expect(s.isForceExitWarning).toBe(true);
      expect(s.nextTransition.nextPhase).toBe('CLOSED');
      expect(s.nextTransition.countdownStr).toBe('00:05:00');
    });

    it('13:29:59 TST -> last second of CLOSING_AUCTION', () => {
      const s = getMarketSession(utc('2026-12-07T05:29:59Z'));
      expect(s.phase).toBe('CLOSING_AUCTION');
      expect(s.isMarketOpen).toBe(true);
      expect(s.isForceExitWarning).toBe(true);
      expect(s.nextTransition.nextPhase).toBe('CLOSED');
      expect(s.nextTransition.countdownStr).toBe('00:00:01');
    });

    it('13:30:00 TST -> CLOSED (已收盤), next transition is Tue 08:30:00 (19:00:00)', () => {
      const s = getMarketSession(utc('2026-12-07T05:30:00Z'));
      expect(s.phase).toBe('CLOSED');
      expect(s.label).toBe('已收盤');
      expect(s.v6Phase).toBe('MARKET_CLOSED');
      expect(s.isTradingDay).toBe(true);
      expect(s.isMarketOpen).toBe(false);
      expect(s.isEntryWindowOpen).toBe(false);
      expect(s.isPastEntryCutoff).toBe(false);
      expect(s.isForceExitWarning).toBe(false);
      expect(s.nextTransition.nextPhase).toBe('PRE_MARKET');
      expect(s.nextTransition.targetTaipeiDateStr).toBe('2026-12-08');
      expect(s.nextTransition.targetTaipeiTimeStr).toBe('08:30:00');
      expect(s.nextTransition.countdownStr).toBe('19:00:00');
    });

    it('rounds sub-second countdowns up with Math.ceil so 08:59:59.200 shows 00:00:01', () => {
      const s = getMarketSession(utc('2026-12-07T00:59:59.200Z'));
      expect(s.phase).toBe('PRE_MARKET');
      expect(s.nextTransition.secondsUntil).toBe(1);
      expect(s.nextTransition.countdownStr).toBe('00:00:01');
    });
  });

  describe('weekends, holidays, and cross-year transitions', () => {
    it('jumps from Friday afternoon across weekend to Monday 08:30:00', () => {
      const s = getMarketSession(utc('2026-12-11T06:00:00Z')); // Fri 14:00 TST
      expect(s.phase).toBe('CLOSED');
      expect(s.label).toBe('已收盤');
      expect(s.nextTransition.targetTaipeiDateStr).toBe('2026-12-14');
      expect(s.nextTransition.countdownStr).toBe('66:30:00');
    });

    it('marks Saturday and Sunday as non-trading CLOSED (休市)', () => {
      const sat = getMarketSession(utc('2026-12-12T02:00:00Z')); // Sat 10:00 TST
      expect(sat.phase).toBe('CLOSED');
      expect(sat.label).toBe('休市');
      expect(sat.isTradingDay).toBe(false);
      expect(sat.nextTransition.targetTaipeiDateStr).toBe('2026-12-14');
      expect(sat.nextTransition.countdownStr).toBe('46:30:00');

      const sun = getMarketSession(utc('2026-12-13T02:00:00Z')); // Sun 10:00 TST
      expect(sun.phase).toBe('CLOSED');
      expect(sun.label).toBe('休市');
      expect(sun.isTradingDay).toBe(false);
      expect(sun.nextTransition.targetTaipeiDateStr).toBe('2026-12-14');
      expect(sun.nextTransition.countdownStr).toBe('22:30:00');
    });

    it('respects custom holidays set and skips cross-year holiday + weekend', () => {
      const holidays = new Set(['2026-12-07']);
      const monHoliday = getMarketSession(utc('2026-12-07T02:00:00Z'), { holidays });
      expect(monHoliday.isTradingDay).toBe(false);
      expect(monHoliday.phase).toBe('CLOSED');
      expect(monHoliday.label).toBe('休市');
      expect(monHoliday.nextTransition.targetTaipeiDateStr).toBe('2026-12-08');
      expect(monHoliday.nextTransition.countdownStr).toBe('22:30:00');

      const newYearHolidays = new Set(['2027-01-01']); // Fri 2027-01-01
      const nyEve = getMarketSession(utc('2026-12-31T06:00:00Z'), {
        holidays: newYearHolidays,
      });
      expect(nyEve.nextTransition.targetTaipeiDateStr).toBe('2027-01-04');
      expect(nyEve.nextTransition.targetTaipeiTimeStr).toBe('08:30:00');
    });
  });

  describe('formatCountdown & defensive validation', () => {
    it('formats durations including zero, negative, non-finite, and >= 100 hours', () => {
      expect(formatCountdown(0)).toBe('00:00:00');
      expect(formatCountdown(-5)).toBe('00:00:00');
      expect(formatCountdown(Number.NaN)).toBe('00:00:00');
      expect(formatCountdown(3661)).toBe('01:01:01');
      expect(formatCountdown(360_000)).toBe('100:00:00');
    });

    it('throws RangeError for invalid Date or NaN timestamp', () => {
      expect(() => getMarketSession(Number.NaN)).toThrow(RangeError);
      expect(() => getMarketSession(new Date('invalid'))).toThrow(RangeError);
      expect(() => getTaipeiTimeParts(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    });
  });
});
