import { countTicksBetween, fromCents, toCents } from './twseRules.js';
import type {
  AlertEvent,
  AlertTransitionOptions,
  AlertTransitionResult,
  OutOfLimitCheckResult,
  PriceLimits,
  QuoteSnapshot,
  TargetCondition,
  TargetEvaluation,
  TargetEvaluationOptions,
  TargetPriceRule,
  TargetStatus,
  TargetType,
} from './types.js';

export const DEFAULT_NEAR_PCT_THRESHOLD = 0.5;
export const DEFAULT_NEAR_TICKS_THRESHOLD = 3;

const EPSILON = 1e-12;

function roundToCents(diff: number): number {
  return fromCents(toCents(diff));
}

/**
 * Checks whether a target price falls within today's ±10% daily price limits.
 */
export function checkTargetWithinLimits(
  targetPrice: number,
  limitDownPrice: number,
  limitUpPrice: number,
): OutOfLimitCheckResult {
  if (
    typeof targetPrice !== 'number' ||
    !Number.isFinite(targetPrice) ||
    targetPrice <= 0
  ) {
    return {
      withinLimits: false,
      reason: 'invalid_price',
      limitDownPrice,
      limitUpPrice,
    };
  }
  if (
    typeof limitDownPrice !== 'number' ||
    typeof limitUpPrice !== 'number' ||
    !Number.isFinite(limitDownPrice) ||
    !Number.isFinite(limitUpPrice) ||
    limitDownPrice <= 0 ||
    limitUpPrice < limitDownPrice
  ) {
    return {
      withinLimits: false,
      reason: 'invalid_limits',
      limitDownPrice,
      limitUpPrice,
    };
  }

  const targetCents = toCents(targetPrice);
  const upCents = toCents(limitUpPrice);
  const downCents = toCents(limitDownPrice);

  if (targetCents > upCents) {
    return {
      withinLimits: false,
      reason: 'above_limit_up',
      limitDownPrice,
      limitUpPrice,
    };
  }
  if (targetCents < downCents) {
    return {
      withinLimits: false,
      reason: 'below_limit_down',
      limitDownPrice,
      limitUpPrice,
    };
  }

  return {
    withinLimits: true,
    limitDownPrice,
    limitUpPrice,
  };
}

/**
 * Evaluates a single target rule against `lastPrice`, returning exact TWD, percentage,
 * and cross-tier TWSE tick distances plus proximity status (`TRIGGERED` | `NEAR` | `WATCHING`).
 */
export function evaluateTarget(
  rule: TargetPriceRule,
  lastPrice: number,
  options?: TargetEvaluationOptions,
  limits?: PriceLimits,
): TargetEvaluation {
  const isOutOfLimits = limits
    ? !checkTargetWithinLimits(
        rule.targetPrice,
        limits.limitDownPrice,
        limits.limitUpPrice,
      ).withinLimits
    : undefined;

  const invalidPrice =
    typeof lastPrice !== 'number' ||
    !Number.isFinite(lastPrice) ||
    lastPrice <= 0 ||
    typeof rule.targetPrice !== 'number' ||
    !Number.isFinite(rule.targetPrice) ||
    rule.targetPrice <= 0;

  if (invalidPrice) {
    return {
      rule,
      distanceTwd: 0,
      distancePct: 0,
      distanceTicks: 0,
      absDistanceTicks: 0,
      status: 'WATCHING',
      isConditionMet: false,
      ...(isOutOfLimits !== undefined ? { isOutOfLimits } : {}),
    };
  }

  const distanceTwd = roundToCents(rule.targetPrice - lastPrice);
  const distancePct = ((rule.targetPrice - lastPrice) / lastPrice) * 100;
  const distanceTicks = countTicksBetween(lastPrice, rule.targetPrice);
  const absDistanceTicks = Math.abs(distanceTicks);

  if (!rule.enabled) {
    return {
      rule,
      distanceTwd,
      distancePct,
      distanceTicks,
      absDistanceTicks,
      status: 'WATCHING',
      isConditionMet: false,
      ...(isOutOfLimits !== undefined ? { isOutOfLimits } : {}),
    };
  }

  const nearPct = Math.max(0, options?.nearPctThreshold ?? DEFAULT_NEAR_PCT_THRESHOLD);
  const nearTicks = Math.max(
    0,
    options?.nearTicksThreshold ?? DEFAULT_NEAR_TICKS_THRESHOLD,
  );

  const lastCents = toCents(lastPrice);
  const targetCents = toCents(rule.targetPrice);

  let isConditionMet: boolean;
  let status: TargetStatus;

  if (rule.condition === 'gte') {
    isConditionMet = lastCents >= targetCents;
    if (isConditionMet) {
      status = 'TRIGGERED';
    } else if (distancePct <= nearPct + EPSILON || distanceTicks <= nearTicks) {
      status = 'NEAR';
    } else {
      status = 'WATCHING';
    }
  } else {
    isConditionMet = lastCents <= targetCents;
    if (isConditionMet) {
      status = 'TRIGGERED';
    } else if (
      Math.abs(distancePct) <= nearPct + EPSILON ||
      Math.abs(distanceTicks) <= nearTicks
    ) {
      status = 'NEAR';
    } else {
      status = 'WATCHING';
    }
  }

  return {
    rule,
    distanceTwd,
    distancePct,
    distanceTicks,
    absDistanceTicks,
    status,
    isConditionMet,
    ...(isOutOfLimits !== undefined ? { isOutOfLimits } : {}),
  };
}

/**
 * Evaluates all rules belonging to `quote.symbol` against the quote snapshot.
 */
export function evaluateTargetsForQuote(
  rules: readonly TargetPriceRule[],
  quote: Pick<QuoteSnapshot, 'symbol' | 'lastPrice' | 'limitDownPrice' | 'limitUpPrice'>,
  options?: TargetEvaluationOptions,
): TargetEvaluation[] {
  const limits: PriceLimits = {
    limitDownPrice: quote.limitDownPrice,
    limitUpPrice: quote.limitUpPrice,
  };
  const results: TargetEvaluation[] = [];
  for (const rule of rules) {
    if (rule.symbol === quote.symbol) {
      results.push(evaluateTarget(rule, quote.lastPrice, options, limits));
    }
  }
  return results;
}

function setOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

/**
 * Pure, immutable edge-triggered alert detector.
 * Emits an AlertEvent only on rising transitions (respecting triggeredAt latch,
 * optional previousMetByRuleId edge state, cooldownMs, autoRearmOnRetreat,
 * and ignoreTrialQuotes).
 */
export function detectAlertTransitions(
  rules: readonly TargetPriceRule[],
  quote: Pick<QuoteSnapshot, 'symbol' | 'name' | 'lastPrice' | 'isTrial' | 'timestamp'>,
  options?: AlertTransitionOptions,
): AlertTransitionResult {
  const nextMetByRuleId: Record<string, boolean> = {
    ...(options?.previousMetByRuleId ?? {}),
  };
  const nextLastAlertAtByRuleId: Record<string, number> = {
    ...(options?.lastAlertAtByRuleId ?? {}),
  };

  const nowMs = options?.nowMs ?? quote.timestamp;
  const cooldownMs =
    typeof options?.cooldownMs === 'number' && Number.isFinite(options.cooldownMs)
      ? Math.max(0, options.cooldownMs)
      : 0;
  const idGen =
    options?.idGenerator ??
    ((rule: TargetPriceRule, ts: number) => `${rule.id}_${ts}`);

  if (
    (options?.ignoreTrialQuotes && quote.isTrial) ||
    typeof quote.lastPrice !== 'number' ||
    !Number.isFinite(quote.lastPrice) ||
    quote.lastPrice <= 0
  ) {
    return {
      newAlerts: [],
      updatedRules: [...rules],
      nextMetByRuleId,
      nextLastAlertAtByRuleId,
    };
  }

  const prevMetMap = options?.previousMetByRuleId;
  const lastAlertMap = options?.lastAlertAtByRuleId;
  const newAlerts: AlertEvent[] = [];
  const updatedRules: TargetPriceRule[] = [];

  for (const rule of rules) {
    if (rule.symbol !== quote.symbol) {
      updatedRules.push(rule);
      continue;
    }

    if (!rule.enabled) {
      setOwnProperty(nextMetByRuleId, rule.id, false);
      updatedRules.push(rule);
      continue;
    }

    const evaluation = evaluateTarget(rule, quote.lastPrice);
    const { isConditionMet } = evaluation;
    const wasMet =
      prevMetMap !== undefined &&
      Object.hasOwn(prevMetMap, rule.id) &&
      prevMetMap[rule.id] === true;
    const rawLastAlertAt =
      lastAlertMap !== undefined && Object.hasOwn(lastAlertMap, rule.id)
        ? lastAlertMap[rule.id]
        : undefined;
    const lastAlertAt =
      typeof rawLastAlertAt === 'number' && Number.isFinite(rawLastAlertAt)
        ? rawLastAlertAt
        : undefined;
    const cooldownElapsed =
      lastAlertAt === undefined || nowMs - lastAlertAt >= cooldownMs;

    if (rule.triggeredAt != null) {
      if (!isConditionMet && options?.autoRearmOnRetreat) {
        updatedRules.push({ ...rule, triggeredAt: null });
      } else {
        updatedRules.push(rule);
      }
    } else {
      const edgeOk = prevMetMap === undefined || !wasMet;
      if (isConditionMet && cooldownElapsed && edgeOk) {
        newAlerts.push({
          id: idGen(rule, nowMs),
          ruleId: rule.id,
          symbol: quote.symbol,
          name: quote.name,
          type: rule.type,
          condition: rule.condition,
          targetPrice: rule.targetPrice,
          triggerPrice: quote.lastPrice,
          timestamp: nowMs,
          acknowledged: false,
          ...(rule.note !== undefined ? { note: rule.note } : {}),
        });
        updatedRules.push({ ...rule, triggeredAt: nowMs });
        setOwnProperty(nextLastAlertAtByRuleId, rule.id, nowMs);
      } else {
        updatedRules.push(rule);
      }
    }

    setOwnProperty(nextMetByRuleId, rule.id, isConditionMet);
  }

  return {
    newAlerts,
    updatedRules,
    nextMetByRuleId,
    nextLastAlertAtByRuleId,
  };
}

/**
 * Returns the conventional trigger condition ('gte' or 'lte') for a given TargetType.
 */
export function getDefaultConditionForTargetType(type: TargetType): TargetCondition {
  switch (type) {
    case 'stop_loss':
    case 'breakdown':
    case 'entry_short':
      return 'lte';
    case 'entry_long':
    case 'take_profit':
    case 'breakout':
    case 'custom':
      return 'gte';
  }
}
