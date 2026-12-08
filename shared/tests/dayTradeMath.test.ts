import { describe, expect, it } from 'vitest';
import {
  DEFAULT_V6_GUARDRAILS,
  STT_DAYTRADE_RATE,
  STT_ETF_RATE,
  STT_REGULAR_RATE,
  calculateBreakevenPrice,
  calculateDayTradePnL,
  calculateNetRiskReward,
  evaluateV6Guardrails,
  isValidTick,
  stepPriceByTicks,
} from '@twse/shared';

describe('F4: dayTradeMath — Whole-Lot P&L, Breakeven, Net R:R & v6 Guardrails', () => {
  describe('calculateDayTradePnL', () => {
    it('matches exact worked example: 1 lot Long 100 -> 102 @ 0.28 discount, min 20 fee, 0.15% STT = +1,768 TWD', () => {
      const res = calculateDayTradePnL({
        direction: 'long',
        entryPrice: 100,
        exitPrice: 102,
        lots: 1,
        feeDiscount: 0.28,
        minFee: 20,
        isDayTrade: true,
      });

      expect(res.shares).toBe(1000);
      expect(res.buyValue).toBe(100_000);
      expect(res.sellValue).toBe(102_000);
      expect(res.buyFee).toBe(39);
      expect(res.sellFee).toBe(40);
      expect(res.tax).toBe(153);
      expect(res.grossPnL).toBe(2000);
      expect(res.totalCost).toBe(232);
      expect(res.netPnL).toBe(1768);
      expect(res.netRoiPct).toBeCloseTo(1.768, 6);
    });

    it('calculates Long and Short whole-lot P&L symmetrically with correct entryNotional', () => {
      const longRes = calculateDayTradePnL({
        direction: 'long',
        entryPrice: 100,
        exitPrice: 105,
        lots: 1,
        feeDiscount: 0.28,
        isDayTrade: true,
      });
      expect(longRes.buyValue).toBe(100_000);
      expect(longRes.sellValue).toBe(105_000);
      expect(longRes.buyFee).toBe(39);
      expect(longRes.sellFee).toBe(41);
      expect(longRes.tax).toBe(157);
      expect(longRes.grossPnL).toBe(5000);
      expect(longRes.totalCost).toBe(237);
      expect(longRes.netPnL).toBe(4763);

      const shortRes = calculateDayTradePnL({
        direction: 'short',
        entryPrice: 105,
        exitPrice: 100,
        lots: 1,
        feeDiscount: 0.28,
        isDayTrade: true,
      });
      expect(shortRes.buyValue).toBe(100_000);
      expect(shortRes.sellValue).toBe(105_000);
      expect(shortRes.buyFee).toBe(39);
      expect(shortRes.sellFee).toBe(41);
      expect(shortRes.tax).toBe(157);
      expect(shortRes.netPnL).toBe(4763);
      expect(shortRes.entryNotional).toBe(105_000);
      expect(shortRes.netRoiPct).toBeCloseTo((4763 / 105_000) * 100, 6);
    });

    it('enforces the 20 TWD minimum commission floor on small notionals', () => {
      const res = calculateDayTradePnL({
        direction: 'long',
        entryPrice: 10,
        exitPrice: 10.5,
        lots: 1,
        feeDiscount: 0.28,
        minFee: 20,
        isDayTrade: true,
      });
      expect(res.buyFee).toBe(20);
      expect(res.sellFee).toBe(20);
      expect(res.tax).toBe(15);
      expect(res.totalCost).toBe(55);
      expect(res.netPnL).toBe(445);
    });

    it('applies exact STT rates for day-trade (0.15%), regular stock (0.30%), and ETF (0.10%)', () => {
      const dt = calculateDayTradePnL({
        direction: 'long',
        entryPrice: 100,
        exitPrice: 100,
        lots: 1,
        isDayTrade: true,
      });
      expect(dt.taxRate).toBe(STT_DAYTRADE_RATE);
      expect(dt.tax).toBe(150);

      const reg = calculateDayTradePnL({
        direction: 'long',
        entryPrice: 100,
        exitPrice: 100,
        lots: 1,
        isDayTrade: false,
      });
      expect(reg.taxRate).toBe(STT_REGULAR_RATE);
      expect(reg.tax).toBe(300);

      const etf = calculateDayTradePnL({
        direction: 'long',
        entryPrice: 100,
        exitPrice: 100,
        lots: 1,
        isDayTrade: true,
        isEtf: true,
      });
      expect(etf.taxRate).toBe(STT_ETF_RATE);
      expect(etf.tax).toBe(100);
    });

    it('throws RangeError on invalid prices, non-integer/zero lots, or negative fees', () => {
      expect(() =>
        calculateDayTradePnL({ direction: 'long', entryPrice: 0, exitPrice: 10, lots: 1 }),
      ).toThrow(RangeError);
      expect(() =>
        calculateDayTradePnL({ direction: 'long', entryPrice: 10, exitPrice: 11, lots: 0 }),
      ).toThrow(RangeError);
      expect(() =>
        calculateDayTradePnL({ direction: 'long', entryPrice: 10, exitPrice: 11, lots: 1.5 }),
      ).toThrow(RangeError);
      expect(() =>
        calculateDayTradePnL({
          direction: 'long',
          entryPrice: 10,
          exitPrice: 11,
          lots: 1,
          feeDiscount: -0.1,
        }),
      ).toThrow(RangeError);
    });
  });

  describe('calculateBreakevenPrice — exact tightest tick invariant across all 6 tiers', () => {
    const sweepPrices = [8.5, 25.0, 75.0, 100.0, 200.0, 650.0, 1050.0];

    it('satisfies netPnL(breakeven) >= 0 and netPnL(1 tick worse) < 0 for Long across all tiers', () => {
      for (const entryPrice of sweepPrices) {
        for (const isDayTrade of [true, false]) {
          const { tickSnapped } = calculateBreakevenPrice({
            direction: 'long',
            entryPrice,
            lots: 1,
            feeDiscount: 0.28,
            isDayTrade,
          });
          expect(isValidTick(tickSnapped)).toBe(true);

          const atBe = calculateDayTradePnL({
            direction: 'long',
            entryPrice,
            exitPrice: tickSnapped,
            lots: 1,
            feeDiscount: 0.28,
            isDayTrade,
          });
          expect(atBe.netPnL).toBeGreaterThanOrEqual(0);

          const oneTickWorse = stepPriceByTicks(tickSnapped, -1);
          const worse = calculateDayTradePnL({
            direction: 'long',
            entryPrice,
            exitPrice: oneTickWorse,
            lots: 1,
            feeDiscount: 0.28,
            isDayTrade,
          });
          expect(worse.netPnL).toBeLessThan(0);
        }
      }
    });

    it('satisfies netPnL(breakeven) >= 0 and netPnL(1 tick worse) < 0 for Short across all tiers', () => {
      for (const entryPrice of sweepPrices) {
        for (const isDayTrade of [true, false]) {
          const { tickSnapped } = calculateBreakevenPrice({
            direction: 'short',
            entryPrice,
            lots: 1,
            feeDiscount: 0.28,
            isDayTrade,
          });
          expect(isValidTick(tickSnapped)).toBe(true);

          const atBe = calculateDayTradePnL({
            direction: 'short',
            entryPrice,
            exitPrice: tickSnapped,
            lots: 1,
            feeDiscount: 0.28,
            isDayTrade,
          });
          expect(atBe.netPnL).toBeGreaterThanOrEqual(0);

          const oneTickWorse = stepPriceByTicks(tickSnapped, 1);
          const worse = calculateDayTradePnL({
            direction: 'short',
            entryPrice,
            exitPrice: oneTickWorse,
            lots: 1,
            feeDiscount: 0.28,
            isDayTrade,
          });
          expect(worse.netPnL).toBeLessThan(0);
        }
      }
    });
  });

  describe('calculateNetRiskReward', () => {
    it('computes net R:R after costs for valid Long and Short plans', () => {
      const longRR = calculateNetRiskReward({
        direction: 'long',
        entryPrice: 100,
        takeProfitPrice: 106,
        stopLossPrice: 97,
        lots: 1,
      });
      expect(longRR.valid).toBe(true);
      expect(longRR.stopLossPct).toBeCloseTo(3.0, 6);
      expect(longRR.takeProfitPct).toBeCloseTo(6.0, 6);
      expect(longRR.netRR).not.toBeNull();
      // Gross R:R is 2.0; transaction costs strictly reduce net R:R below 2.0
      expect(longRR.netRR!).toBeLessThan(2.0);
      expect(longRR.netRR!).toBeGreaterThan(1.7);

      const shortRR = calculateNetRiskReward({
        direction: 'short',
        entryPrice: 100,
        takeProfitPrice: 94,
        stopLossPrice: 103,
        lots: 1,
      });
      expect(shortRR.valid).toBe(true);
      expect(shortRR.netRR!).toBeLessThan(2.0);
      expect(shortRR.netRR!).toBeGreaterThan(1.7);
    });

    it('marks invalid geometry with valid=false and netRR=null', () => {
      const badLong = calculateNetRiskReward({
        direction: 'long',
        entryPrice: 100,
        takeProfitPrice: 99,
        stopLossPrice: 97,
        lots: 1,
      });
      expect(badLong.valid).toBe(false);
      expect(badLong.netRR).toBeNull();

      const badShort = calculateNetRiskReward({
        direction: 'short',
        entryPrice: 100,
        takeProfitPrice: 105,
        stopLossPrice: 97,
        lots: 1,
      });
      expect(badShort.valid).toBe(false);
      expect(badShort.netRR).toBeNull();
    });
  });

  describe('evaluateV6Guardrails', () => {
    it('passes cleanly at exact v6 boundary values and emits approaching-cutoff warning at 10:29', () => {
      expect(DEFAULT_V6_GUARDRAILS.maxPriceTwd).toBe(300);
      const res = evaluateV6Guardrails({
        entryPrice: 300,
        lots: 1,
        stopLossPct: 3.0,
        netRR: 1.5,
        taipeiTimeHHMM: '10:29',
        intradayDrawdownPct: 1.49,
        consecutiveStopLosses: 1,
      });
      expect(res.passed).toBe(true);
      expect(res.buyBlocked).toBe(false);
      expect(res.circuitBreakerTriggered).toBe(false);
      expect(res.forceExitActive).toBe(false);
      expect(res.violations).toHaveLength(0);
      expect(res.warnings.map((w) => w.code)).toContain('ENTRY_CUTOFF');
    });

    it('catches price, lots, buy limit, stop loss, and net R:R violations', () => {
      const res = evaluateV6Guardrails({
        entryPrice: 300.5,
        lots: 2,
        stopLossPct: 3.5,
        netRR: 1.2,
      });
      expect(res.passed).toBe(false);
      const codes = res.violations.map((v) => v.code);
      expect(codes).toEqual(
        expect.arrayContaining([
          'MAX_PRICE',
          'MAX_LOTS',
          'BUY_LIMIT',
          'STOP_LOSS_PCT',
          'MIN_NET_RR',
        ]),
      );
    });

    it('blocks buys after 10:30 entry cutoff and activates force-exit at 13:20', () => {
      const afterCutoff = evaluateV6Guardrails({
        entryPrice: 100,
        lots: 1,
        taipeiTimeHHMM: '10:30',
      });
      expect(afterCutoff.passed).toBe(false);
      expect(afterCutoff.buyBlocked).toBe(true);
      expect(afterCutoff.forceExitActive).toBe(false);
      expect(afterCutoff.violations.map((v) => v.code)).toContain('ENTRY_CUTOFF');

      const forceExit = evaluateV6Guardrails({
        entryPrice: 100,
        lots: 1,
        taipeiTimeHHMM: '13:20',
      });
      expect(forceExit.passed).toBe(false);
      expect(forceExit.buyBlocked).toBe(true);
      expect(forceExit.forceExitActive).toBe(true);
      expect(forceExit.violations.map((v) => v.code)).toEqual(
        expect.arrayContaining(['ENTRY_CUTOFF', 'FORCE_EXIT_WINDOW']),
      );
    });

    it('trips circuit breakers on >= 1.5% intraday drawdown or >= 2 consecutive stop losses', () => {
      const dd = evaluateV6Guardrails({
        entryPrice: 100,
        lots: 1,
        intradayDrawdownPct: 1.5,
      });
      expect(dd.passed).toBe(false);
      expect(dd.buyBlocked).toBe(true);
      expect(dd.circuitBreakerTriggered).toBe(true);
      expect(dd.violations.map((v) => v.code)).toContain('CIRCUIT_BREAKER_DRAWDOWN');

      const sl = evaluateV6Guardrails({
        entryPrice: 100,
        lots: 1,
        consecutiveStopLosses: 2,
      });
      expect(sl.passed).toBe(false);
      expect(sl.buyBlocked).toBe(true);
      expect(sl.circuitBreakerTriggered).toBe(true);
      expect(sl.violations.map((v) => v.code)).toContain('CIRCUIT_BREAKER_CONSECUTIVE_SL');
    });

    it('evaluates HH:MM:SS timestamps at second resolution for entry cutoff and force-exit windows', () => {
      const base = {
        entryPrice: 300,
        lots: 1,
        stopLossPct: 3.0,
        netRR: 1.5,
        intradayDrawdownPct: 1.49,
        consecutiveStopLosses: 1,
      };

      const justBeforeCutoff = evaluateV6Guardrails({
        ...base,
        taipeiTimeHHMM: '10:29:59',
      });
      expect(justBeforeCutoff.passed).toBe(true);
      expect(justBeforeCutoff.buyBlocked).toBe(false);
      expect(justBeforeCutoff.forceExitActive).toBe(false);
      expect(justBeforeCutoff.warnings.map((w) => w.code)).toContain('ENTRY_CUTOFF');

      const atCutoff = evaluateV6Guardrails({
        ...base,
        taipeiTimeHHMM: '10:30:00',
      });
      expect(atCutoff.passed).toBe(false);
      expect(atCutoff.buyBlocked).toBe(true);
      expect(atCutoff.forceExitActive).toBe(false);
      expect(atCutoff.violations.map((v) => v.code)).toContain('ENTRY_CUTOFF');

      const justBeforeForceExit = evaluateV6Guardrails({
        ...base,
        taipeiTimeHHMM: '13:19:59',
      });
      expect(justBeforeForceExit.passed).toBe(false);
      expect(justBeforeForceExit.buyBlocked).toBe(true);
      expect(justBeforeForceExit.forceExitActive).toBe(false);
      expect(justBeforeForceExit.violations.map((v) => v.code)).toContain('ENTRY_CUTOFF');
      expect(justBeforeForceExit.warnings.map((w) => w.code)).toContain('FORCE_EXIT_WINDOW');

      const atForceExit = evaluateV6Guardrails({
        ...base,
        taipeiTimeHHMM: '13:20:00',
      });
      expect(atForceExit.passed).toBe(false);
      expect(atForceExit.buyBlocked).toBe(true);
      expect(atForceExit.forceExitActive).toBe(true);
      expect(atForceExit.violations.map((v) => v.code)).toEqual(
        expect.arrayContaining(['ENTRY_CUTOFF', 'FORCE_EXIT_WINDOW']),
      );
    });

    it('fails closed on NaN, Infinity, -Infinity, and non-positive numeric inputs', () => {
      const allNaN = evaluateV6Guardrails({
        entryPrice: Number.NaN,
        lots: Number.NaN,
        stopLossPct: Number.NaN,
        netRR: Number.NaN,
        intradayDrawdownPct: Number.NaN,
        consecutiveStopLosses: Number.NaN,
      });
      expect(allNaN.passed).toBe(false);
      expect(allNaN.buyBlocked).toBe(true);
      expect(allNaN.circuitBreakerTriggered).toBe(true);
      expect(allNaN.violations.map((v) => v.code)).toEqual(
        expect.arrayContaining([
          'MAX_PRICE',
          'MAX_LOTS',
          'BUY_LIMIT',
          'STOP_LOSS_PCT',
          'MIN_NET_RR',
          'CIRCUIT_BREAKER_DRAWDOWN',
          'CIRCUIT_BREAKER_CONSECUTIVE_SL',
        ]),
      );

      for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(evaluateV6Guardrails({ entryPrice: badVal, lots: 1 }).passed).toBe(false);
        expect(evaluateV6Guardrails({ entryPrice: 100, lots: badVal }).passed).toBe(false);
        expect(
          evaluateV6Guardrails({ entryPrice: 100, lots: 1, stopLossPct: badVal }).passed,
        ).toBe(false);
        expect(evaluateV6Guardrails({ entryPrice: 100, lots: 1, netRR: badVal }).passed).toBe(
          false,
        );
        const ddRes = evaluateV6Guardrails({
          entryPrice: 100,
          lots: 1,
          intradayDrawdownPct: badVal,
        });
        expect(ddRes.passed).toBe(false);
        expect(ddRes.circuitBreakerTriggered).toBe(true);
        const slRes = evaluateV6Guardrails({
          entryPrice: 100,
          lots: 1,
          consecutiveStopLosses: badVal,
        });
        expect(slRes.passed).toBe(false);
        expect(slRes.circuitBreakerTriggered).toBe(true);
      }

      expect(evaluateV6Guardrails({ entryPrice: 0, lots: 1 }).passed).toBe(false);
      expect(evaluateV6Guardrails({ entryPrice: -50, lots: 1 }).passed).toBe(false);
      expect(evaluateV6Guardrails({ entryPrice: 100, lots: 0 }).passed).toBe(false);
      expect(evaluateV6Guardrails({ entryPrice: 100, lots: -1 }).passed).toBe(false);
    });
  });
});
