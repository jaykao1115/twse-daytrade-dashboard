import { MIN_TWSE_PRICE, snapToTick, stepPriceByTicks } from './twseRules.js';
import {
  DEFAULT_V6_GUARDRAILS,
  type DayTradePnLInput,
  type DayTradePnLResult,
  type GuardrailIssue,
  type NetRiskRewardInput,
  type NetRiskRewardResult,
  type TradeDirection,
  type V6GuardrailCheckInput,
  type V6GuardrailResult,
  type V6Guardrails,
} from './types.js';

export const SHARES_PER_LOT = 1000;
export const COMMISSION_RATE = 0.001425;   // 0.1425% per side
export const DEFAULT_FEE_DISCOUNT = 0.28;  // 2.8折
export const DEFAULT_MIN_FEE_TWD = 20;     // 20 TWD minimum commission per side
export const STT_DAYTRADE_RATE = 0.0015;   // 0.15% sell-side day-trade STT
export const STT_REGULAR_RATE = 0.003;     // 0.30% sell-side regular stock STT
export const STT_ETF_RATE = 0.001;         // 0.10% sell-side ETF STT

const FLOAT_EPS = 1e-9;
const MAX_BREAKEVEN_STEPS = 20;

function assertPositivePrice(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number, got ${String(value)}`);
  }
}

function assertPositiveLots(lots: number): void {
  if (
    typeof lots !== 'number' ||
    !Number.isFinite(lots) ||
    !Number.isInteger(lots) ||
    lots < 1
  ) {
    throw new RangeError(`lots must be a positive integer >= 1, got ${String(lots)}`);
  }
}

function assertNonNegative(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number, got ${String(value)}`);
  }
}

function resolveTaxRate(isDayTrade: boolean, isEtf: boolean): number {
  if (isEtf) return STT_ETF_RATE;
  return isDayTrade ? STT_DAYTRADE_RATE : STT_REGULAR_RATE;
}

function computeRawNetPnL(
  direction: TradeDirection,
  entryPrice: number,
  exitPrice: number,
  shares: number,
  feeDiscount: number,
  minFee: number,
  taxRate: number,
): number {
  const buyPrice = direction === 'long' ? entryPrice : exitPrice;
  const sellPrice = direction === 'long' ? exitPrice : entryPrice;
  const buyValue = Math.round(buyPrice * shares);
  const sellValue = Math.round(sellPrice * shares);
  const buyFee = Math.max(
    minFee,
    Math.floor(buyValue * COMMISSION_RATE * feeDiscount + FLOAT_EPS),
  );
  const sellFee = Math.max(
    minFee,
    Math.floor(sellValue * COMMISSION_RATE * feeDiscount + FLOAT_EPS),
  );
  const tax = Math.floor(sellValue * taxRate + FLOAT_EPS);
  return sellValue - buyValue - (buyFee + sellFee + tax);
}

/**
 * Computes both the raw analytical breakeven price and the exact tightest valid TWSE
 * tick-snapped breakeven price where `netPnL(tickSnapped) >= 0` and 1 tick worse is `< 0`.
 */
export function calculateBreakevenPrice(params: {
  direction: TradeDirection;
  entryPrice: number;
  lots: number;
  feeDiscount?: number;
  minFee?: number;
  isDayTrade?: boolean;
  isEtf?: boolean;
}): { raw: number; tickSnapped: number } {
  const {
    direction,
    entryPrice,
    lots,
    feeDiscount = DEFAULT_FEE_DISCOUNT,
    minFee = DEFAULT_MIN_FEE_TWD,
    isDayTrade = true,
    isEtf = false,
  } = params;

  assertPositivePrice(entryPrice, 'entryPrice');
  assertPositiveLots(lots);
  assertNonNegative(feeDiscount, 'feeDiscount');
  assertNonNegative(minFee, 'minFee');

  const shares = lots * SHARES_PER_LOT;
  const rC = COMMISSION_RATE * feeDiscount;
  const taxRate = resolveTaxRate(isDayTrade, isEtf);

  const netAt = (exitPrice: number): number =>
    computeRawNetPnL(direction, entryPrice, exitPrice, shares, feeDiscount, minFee, taxRate);

  if (direction === 'long') {
    const buyValue = Math.round(entryPrice * shares);
    const buyFee = Math.max(minFee, Math.floor(buyValue * rC + FLOAT_EPS));
    const sellValueProp = (buyValue + buyFee) / (1 - rC - taxRate);
    const sellValueMin = (buyValue + buyFee + minFee) / (1 - taxRate);
    const raw = Math.max(sellValueProp, sellValueMin) / shares;

    let p = snapToTick(raw, 'ceil');
    for (let i = 0; i < MAX_BREAKEVEN_STEPS && netAt(p) < 0; i += 1) {
      p = stepPriceByTicks(p, 1);
    }
    for (let i = 0; i < MAX_BREAKEVEN_STEPS && p > MIN_TWSE_PRICE; i += 1) {
      const lower = stepPriceByTicks(p, -1);
      if (lower === p || netAt(lower) < 0) break;
      p = lower;
    }
    return { raw, tickSnapped: p };
  }

  // Short: entry is sell, exit is buy
  const sellValue = Math.round(entryPrice * shares);
  const sellFee = Math.max(minFee, Math.floor(sellValue * rC + FLOAT_EPS));
  const tax = Math.floor(sellValue * taxRate + FLOAT_EPS);
  const available = sellValue - sellFee - tax;
  const buyValueProp = available / (1 + rC);
  const buyValueMin = available - minFee;
  const raw = Math.max(MIN_TWSE_PRICE, Math.min(buyValueProp, buyValueMin) / shares);

  let p = snapToTick(raw, 'floor');
  for (let i = 0; i < MAX_BREAKEVEN_STEPS && netAt(p) < 0 && p > MIN_TWSE_PRICE; i += 1) {
    const lower = stepPriceByTicks(p, -1);
    if (lower === p) break;
    p = lower;
  }
  for (let i = 0; i < MAX_BREAKEVEN_STEPS; i += 1) {
    const higher = stepPriceByTicks(p, 1);
    if (netAt(higher) < 0) break;
    p = higher;
  }
  return { raw, tickSnapped: p };
}

/**
 * Calculates whole-lot (張) Taiwan stock day-trade P&L including buy/sell commission
 * (with discount & 20 TWD floor), sell-side STT (0.15% day-trade / 0.30% regular / 0.10% ETF),
 * ROI %, and exact breakeven price.
 */
export function calculateDayTradePnL(input: DayTradePnLInput): DayTradePnLResult {
  const {
    direction,
    entryPrice,
    exitPrice,
    lots,
    feeDiscount = DEFAULT_FEE_DISCOUNT,
    minFee = DEFAULT_MIN_FEE_TWD,
    isDayTrade = true,
    isEtf = false,
  } = input;

  assertPositivePrice(entryPrice, 'entryPrice');
  assertPositivePrice(exitPrice, 'exitPrice');
  assertPositiveLots(lots);
  assertNonNegative(feeDiscount, 'feeDiscount');
  assertNonNegative(minFee, 'minFee');

  const shares = lots * SHARES_PER_LOT;
  const buyPrice = direction === 'long' ? entryPrice : exitPrice;
  const sellPrice = direction === 'long' ? exitPrice : entryPrice;

  const buyValue = Math.round(buyPrice * shares);
  const sellValue = Math.round(sellPrice * shares);
  const entryNotional = Math.round(entryPrice * shares);

  const buyFee = Math.max(
    minFee,
    Math.floor(buyValue * COMMISSION_RATE * feeDiscount + FLOAT_EPS),
  );
  const sellFee = Math.max(
    minFee,
    Math.floor(sellValue * COMMISSION_RATE * feeDiscount + FLOAT_EPS),
  );

  const taxRate = resolveTaxRate(isDayTrade, isEtf);
  const tax = Math.floor(sellValue * taxRate + FLOAT_EPS);

  const grossPnL = sellValue - buyValue;
  const totalCost = buyFee + sellFee + tax;
  const netPnL = grossPnL - totalCost;

  const grossRoiPct = (grossPnL / entryNotional) * 100;
  const netRoiPct = (netPnL / entryNotional) * 100;

  const breakeven = calculateBreakevenPrice({
    direction,
    entryPrice,
    lots,
    feeDiscount,
    minFee,
    isDayTrade,
    isEtf,
  });

  return {
    direction,
    lots,
    shares,
    buyPrice,
    sellPrice,
    buyValue,
    sellValue,
    entryNotional,
    buyFee,
    sellFee,
    taxRate,
    tax,
    grossPnL,
    totalCost,
    netPnL,
    grossRoiPct,
    netRoiPct,
    breakevenPriceRaw: breakeven.raw,
    breakevenPrice: breakeven.tickSnapped,
  };
}

/**
 * Calculates net Risk-Reward ratio after fees and STT for a Long or Short trade plan.
 */
export function calculateNetRiskReward(input: NetRiskRewardInput): NetRiskRewardResult {
  const {
    direction,
    entryPrice,
    takeProfitPrice,
    stopLossPrice,
    lots,
    feeDiscount = DEFAULT_FEE_DISCOUNT,
    minFee = DEFAULT_MIN_FEE_TWD,
    isDayTrade = true,
    isEtf = false,
  } = input;

  assertPositivePrice(entryPrice, 'entryPrice');
  assertPositivePrice(takeProfitPrice, 'takeProfitPrice');
  assertPositivePrice(stopLossPrice, 'stopLossPrice');
  assertPositiveLots(lots);

  const takeProfitPnL = calculateDayTradePnL({
    direction,
    entryPrice,
    exitPrice: takeProfitPrice,
    lots,
    feeDiscount,
    minFee,
    isDayTrade,
    isEtf,
  });

  const stopLossPnL = calculateDayTradePnL({
    direction,
    entryPrice,
    exitPrice: stopLossPrice,
    lots,
    feeDiscount,
    minFee,
    isDayTrade,
    isEtf,
  });

  const stopLossPct = (Math.abs(stopLossPrice - entryPrice) / entryPrice) * 100;
  const takeProfitPct = (Math.abs(takeProfitPrice - entryPrice) / entryPrice) * 100;
  const rewardNet = takeProfitPnL.netPnL;
  const riskNet = Math.max(0, -stopLossPnL.netPnL);

  let valid = true;
  let invalidReason: string | undefined;

  if (direction === 'long') {
    if (takeProfitPrice <= entryPrice) {
      valid = false;
      invalidReason = 'Long takeProfitPrice must be greater than entryPrice';
    } else if (stopLossPrice >= entryPrice) {
      valid = false;
      invalidReason = 'Long stopLossPrice must be less than entryPrice';
    }
  } else {
    if (takeProfitPrice >= entryPrice) {
      valid = false;
      invalidReason = 'Short takeProfitPrice must be less than entryPrice';
    } else if (stopLossPrice <= entryPrice) {
      valid = false;
      invalidReason = 'Short stopLossPrice must be greater than entryPrice';
    }
  }

  const netRR = valid && riskNet > 0 ? rewardNet / riskNet : null;

  return {
    valid,
    ...(invalidReason !== undefined ? { invalidReason } : {}),
    rewardNet,
    riskNet,
    netRR,
    stopLossPct,
    takeProfitPct,
    takeProfitPnL,
    stopLossPnL,
  };
}

const WARNING_WINDOW_SECONDS = 10 * 60;

function parseTaipeiTimeToSeconds(timeStr: string): number | null {
  if (typeof timeStr !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = m[3] !== undefined ? Number(m[3]) : 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
  return hh * 3600 + mm * 60 + ss;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Evaluates a trade plan and intraday account state against v6 day-trading discipline guardrails
 * and circuit breakers. Fails closed on non-finite or invalid numeric inputs.
 */
export function evaluateV6Guardrails(input: V6GuardrailCheckInput): V6GuardrailResult {
  const g: V6Guardrails = {
    ...DEFAULT_V6_GUARDRAILS,
    ...(input.guardrails ?? {}),
  };

  const violations: GuardrailIssue[] = [];
  const warnings: GuardrailIssue[] = [];
  let buyBlocked = false;
  let circuitBreakerTriggered = false;
  let forceExitActive = false;

  // 1. Max stock price (fail closed on non-finite or <= 0)
  const validPrice = isFiniteNumber(input.entryPrice) && input.entryPrice > 0;
  if (!validPrice) {
    buyBlocked = true;
    violations.push({
      code: 'MAX_PRICE',
      severity: 'violation',
      message: `股價無效 (${String(input.entryPrice)})，無法通過 v6 上限 ${g.maxPriceTwd} 元檢核`,
      actual: String(input.entryPrice),
      limit: g.maxPriceTwd,
    });
  } else if (input.entryPrice > g.maxPriceTwd + FLOAT_EPS) {
    violations.push({
      code: 'MAX_PRICE',
      severity: 'violation',
      message: `股價 ${input.entryPrice} 超過 v6 上限 ${g.maxPriceTwd} 元`,
      actual: input.entryPrice,
      limit: g.maxPriceTwd,
    });
  }

  // 2. Max lots per trade (fail closed on non-finite or <= 0)
  const validLots = isFiniteNumber(input.lots) && input.lots > 0;
  if (!validLots) {
    buyBlocked = true;
    violations.push({
      code: 'MAX_LOTS',
      severity: 'violation',
      message: `張數無效 (${String(input.lots)})，無法通過單筆上限 ${g.maxLotsPerTrade} 張檢核`,
      actual: String(input.lots),
      limit: g.maxLotsPerTrade,
    });
  } else if (input.lots > g.maxLotsPerTrade) {
    violations.push({
      code: 'MAX_LOTS',
      severity: 'violation',
      message: `張數 ${input.lots} 張超過單筆上限 ${g.maxLotsPerTrade} 張`,
      actual: input.lots,
      limit: g.maxLotsPerTrade,
    });
  }

  // 3. Max buy notional limit (fail closed on invalid price/lots or non-finite notional)
  const notional =
    validPrice && validLots
      ? Math.round(input.entryPrice * input.lots * SHARES_PER_LOT)
      : Number.NaN;
  if (!Number.isFinite(notional)) {
    buyBlocked = true;
    violations.push({
      code: 'BUY_LIMIT',
      severity: 'violation',
      message: `買進金額無效，無法通過單筆額度上限 ${g.buyLimitTwd} 元檢核`,
      actual: 'N/A',
      limit: g.buyLimitTwd,
    });
  } else if (notional > g.buyLimitTwd) {
    violations.push({
      code: 'BUY_LIMIT',
      severity: 'violation',
      message: `買進金額 ${notional} 元超過單筆額度上限 ${g.buyLimitTwd} 元`,
      actual: notional,
      limit: g.buyLimitTwd,
    });
  }

  // 4. Max stop-loss % (fail closed on non-finite or negative)
  if (input.stopLossPct != null) {
    if (!isFiniteNumber(input.stopLossPct) || input.stopLossPct < 0) {
      buyBlocked = true;
      violations.push({
        code: 'STOP_LOSS_PCT',
        severity: 'violation',
        message: `停損幅度無效 (${String(input.stopLossPct)})，無法通過上限 ${g.maxStopLossPct}% 檢核`,
        actual: String(input.stopLossPct),
        limit: g.maxStopLossPct,
      });
    } else if (input.stopLossPct > g.maxStopLossPct + FLOAT_EPS) {
      violations.push({
        code: 'STOP_LOSS_PCT',
        severity: 'violation',
        message: `停損幅度 ${input.stopLossPct.toFixed(2)}% 超過上限 ${g.maxStopLossPct}%`,
        actual: input.stopLossPct,
        limit: g.maxStopLossPct,
      });
    }
  }

  // 5. Minimum net Risk-Reward ratio (fail closed on null or non-finite)
  if (input.netRR !== undefined) {
    if (input.netRR === null || !isFiniteNumber(input.netRR)) {
      if (input.netRR !== null) {
        buyBlocked = true;
      }
      violations.push({
        code: 'MIN_NET_RR',
        severity: 'violation',
        message: `淨風報比無效，低於下限 ${g.minNetRR}`,
        actual: input.netRR === null ? 'N/A' : String(input.netRR),
        limit: g.minNetRR,
      });
    } else if (input.netRR < g.minNetRR - FLOAT_EPS) {
      violations.push({
        code: 'MIN_NET_RR',
        severity: 'violation',
        message: `淨風報比 ${input.netRR.toFixed(2)} 低於下限 ${g.minNetRR}`,
        actual: input.netRR,
        limit: g.minNetRR,
      });
    }
  }

  // 6. Taipei discipline time windows (supports both HH:MM and HH:MM:SS at second resolution)
  if (input.taipeiTimeHHMM !== undefined) {
    const nowSec = parseTaipeiTimeToSeconds(input.taipeiTimeHHMM);
    const entryCutoffSec = parseTaipeiTimeToSeconds(g.entryBeforeTaipei);
    const forceExitSec = parseTaipeiTimeToSeconds(g.forceExitFromTaipei);

    if (nowSec !== null && entryCutoffSec !== null) {
      if (nowSec >= entryCutoffSec) {
        buyBlocked = true;
        violations.push({
          code: 'ENTRY_CUTOFF',
          severity: 'violation',
          message: `已過 ${g.entryBeforeTaipei} 進場截止時間，禁止新進場`,
          actual: input.taipeiTimeHHMM,
          limit: g.entryBeforeTaipei,
        });
      } else if (entryCutoffSec - nowSec <= WARNING_WINDOW_SECONDS) {
        const remainingMin = Math.ceil((entryCutoffSec - nowSec) / 60);
        warnings.push({
          code: 'ENTRY_CUTOFF',
          severity: 'warning',
          message: `距離 ${g.entryBeforeTaipei} 進場截止剩餘 ${remainingMin} 分鐘`,
          actual: input.taipeiTimeHHMM,
          limit: g.entryBeforeTaipei,
        });
      }
    }

    if (nowSec !== null && forceExitSec !== null) {
      if (nowSec >= forceExitSec) {
        forceExitActive = true;
        buyBlocked = true;
        violations.push({
          code: 'FORCE_EXIT_WINDOW',
          severity: 'violation',
          message: `已進入 ${g.forceExitFromTaipei} 強制平倉時段，請盡速出清部位`,
          actual: input.taipeiTimeHHMM,
          limit: g.forceExitFromTaipei,
        });
      } else if (forceExitSec - nowSec <= WARNING_WINDOW_SECONDS) {
        const remainingMin = Math.ceil((forceExitSec - nowSec) / 60);
        warnings.push({
          code: 'FORCE_EXIT_WINDOW',
          severity: 'warning',
          message: `距離 ${g.forceExitFromTaipei} 強制平倉剩餘 ${remainingMin} 分鐘`,
          actual: input.taipeiTimeHHMM,
          limit: g.forceExitFromTaipei,
        });
      }
    }
  }

  // 7. Intraday drawdown circuit breaker (fail closed on non-finite or negative)
  if (
    input.intradayDrawdownPct !== undefined &&
    (!isFiniteNumber(input.intradayDrawdownPct) || input.intradayDrawdownPct < 0)
  ) {
    circuitBreakerTriggered = true;
    buyBlocked = true;
    violations.push({
      code: 'CIRCUIT_BREAKER_DRAWDOWN',
      severity: 'violation',
      message: `當日回撤數值無效 (${String(input.intradayDrawdownPct)})，觸發安全熔斷並停止買進`,
      actual: String(input.intradayDrawdownPct),
      limit: g.intradayDrawdownStopBuyPct,
    });
  } else {
    const drawdownPct = input.intradayDrawdownPct ?? 0;
    if (drawdownPct >= g.intradayDrawdownStopBuyPct - FLOAT_EPS) {
      circuitBreakerTriggered = true;
      buyBlocked = true;
      violations.push({
        code: 'CIRCUIT_BREAKER_DRAWDOWN',
        severity: 'violation',
        message: `當日回撤 ${drawdownPct.toFixed(2)}% 觸發熔斷上限 ${g.intradayDrawdownStopBuyPct}%，停止買進`,
        actual: drawdownPct,
        limit: g.intradayDrawdownStopBuyPct,
      });
    }
  }

  // 8. Consecutive stop-loss circuit breaker (fail closed on non-finite or negative)
  if (
    input.consecutiveStopLosses !== undefined &&
    (!isFiniteNumber(input.consecutiveStopLosses) || input.consecutiveStopLosses < 0)
  ) {
    circuitBreakerTriggered = true;
    buyBlocked = true;
    violations.push({
      code: 'CIRCUIT_BREAKER_CONSECUTIVE_SL',
      severity: 'violation',
      message: `連續停損次數無效 (${String(input.consecutiveStopLosses)})，觸發安全熔斷並停止買進`,
      actual: String(input.consecutiveStopLosses),
      limit: g.consecutiveStopLossStopBuyCount,
    });
  } else {
    const consecSL = input.consecutiveStopLosses ?? 0;
    if (consecSL >= g.consecutiveStopLossStopBuyCount) {
      circuitBreakerTriggered = true;
      buyBlocked = true;
      violations.push({
        code: 'CIRCUIT_BREAKER_CONSECUTIVE_SL',
        severity: 'violation',
        message: `連續停損 ${consecSL} 次觸發熔斷上限 ${g.consecutiveStopLossStopBuyCount} 次，停止買進`,
        actual: consecSL,
        limit: g.consecutiveStopLossStopBuyCount,
      });
    }
  }

  return {
    passed: violations.length === 0,
    buyBlocked,
    circuitBreakerTriggered,
    forceExitActive,
    violations,
    warnings,
  };
}
