import { describe, expect, it } from 'vitest';
import {
  checkTargetWithinLimits,
  detectAlertTransitions,
  evaluateTarget,
  evaluateTargetsForQuote,
  getDefaultConditionForTargetType,
  type TargetPriceRule,
  type TargetType,
} from '@twse/shared';

function makeRule(overrides: Partial<TargetPriceRule> = {}): TargetPriceRule {
  return {
    id: 'rule-1',
    symbol: '2330',
    type: 'breakout',
    condition: 'gte',
    targetPrice: 100,
    enabled: true,
    triggeredAt: null,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('F3: targetEngine — Multi-Target Evaluation & Edge-Triggered Alerts', () => {
  describe('getDefaultConditionForTargetType (all 7 target types)', () => {
    it('maps all 7 TargetTypes to their conventional trigger condition', () => {
      const expected: Record<TargetType, 'gte' | 'lte'> = {
        entry_long: 'gte',
        entry_short: 'lte',
        take_profit: 'gte',
        stop_loss: 'lte',
        breakout: 'gte',
        breakdown: 'lte',
        custom: 'gte',
      };
      for (const [type, cond] of Object.entries(expected) as Array<[TargetType, 'gte' | 'lte']>) {
        expect(getDefaultConditionForTargetType(type)).toBe(cond);
      }
    });
  });

  describe('evaluateTarget — distance, proximity states, cross-tier ticks', () => {
    it('evaluates gte TRIGGERED (exact and above), NEAR (by % and by ticks), and WATCHING', () => {
      const rule100 = makeRule({ targetPrice: 100, condition: 'gte' });

      const exact = evaluateTarget(rule100, 100);
      expect(exact.status).toBe('TRIGGERED');
      expect(exact.isConditionMet).toBe(true);
      expect(exact.distanceTwd).toBe(0);
      expect(exact.distancePct).toBe(0);
      expect(exact.distanceTicks).toBe(0);

      const above = evaluateTarget(rule100, 102);
      expect(above.status).toBe('TRIGGERED');
      expect(above.isConditionMet).toBe(true);
      expect(above.distanceTwd).toBe(-2);
      expect(above.distanceTicks).toBe(-4);
      expect(above.absDistanceTicks).toBe(4);

      // NEAR by % only (0.5% at 1000 -> 1005 is 1 tick & 0.5%)
      const nearPct = evaluateTarget(makeRule({ targetPrice: 1005, condition: 'gte' }), 1000);
      expect(nearPct.status).toBe('NEAR');
      expect(nearPct.distancePct).toBeCloseTo(0.5, 6);
      expect(nearPct.distanceTicks).toBe(1);

      // NEAR by ticks only: 10.00 -> 10.15 is +1.5% (>0.5%) but 3 ticks (<=3)
      const nearTicks = evaluateTarget(makeRule({ targetPrice: 10.15, condition: 'gte' }), 10.0);
      expect(nearTicks.status).toBe('NEAR');
      expect(nearTicks.distancePct).toBeCloseTo(1.5, 6);
      expect(nearTicks.distanceTicks).toBe(3);

      // WATCHING: 100 -> 105 is +5% and 10 ticks
      const watching = evaluateTarget(makeRule({ targetPrice: 105, condition: 'gte' }), 100);
      expect(watching.status).toBe('WATCHING');
      expect(watching.isConditionMet).toBe(false);
      expect(watching.distanceTicks).toBe(10);
    });

    it('evaluates lte TRIGGERED, NEAR, and WATCHING accurately', () => {
      const rule95 = makeRule({ type: 'stop_loss', condition: 'lte', targetPrice: 95 });

      expect(evaluateTarget(rule95, 95).status).toBe('TRIGGERED');
      expect(evaluateTarget(rule95, 94).status).toBe('TRIGGERED');
      expect(evaluateTarget(rule95, 94).isConditionMet).toBe(true);

      const near = evaluateTarget(makeRule({ condition: 'lte', targetPrice: 99.5 }), 100);
      expect(near.status).toBe('NEAR');
      expect(near.distanceTwd).toBe(-0.5);
      expect(near.distancePct).toBeCloseTo(-0.5, 6);
      expect(near.distanceTicks).toBe(-5); // 100 -> 99.5 crosses 100.00 boundary (0.10 tick): 5 ticks!

      const watching = evaluateTarget(makeRule({ condition: 'lte', targetPrice: 90 }), 100);
      expect(watching.status).toBe('WATCHING');
      expect(watching.isConditionMet).toBe(false);
    });

    it('counts exact cross-tier tick distance (99.90 -> 100.50 = +2 ticks)', () => {
      const ev = evaluateTarget(makeRule({ targetPrice: 100.5, condition: 'gte' }), 99.9);
      expect(ev.distanceTwd).toBe(0.6);
      expect(ev.distanceTicks).toBe(2);
      expect(ev.status).toBe('NEAR');
    });

    it('forces disabled rules to WATCHING with isConditionMet=false while preserving distances', () => {
      const disabled = makeRule({ targetPrice: 100, condition: 'gte', enabled: false });
      const ev = evaluateTarget(disabled, 105);
      expect(ev.status).toBe('WATCHING');
      expect(ev.isConditionMet).toBe(false);
      expect(ev.distanceTwd).toBe(-5);
    });

    it('safely handles lastPrice <= 0 or NaN without throwing or producing NaN', () => {
      const rule = makeRule({ targetPrice: 100, condition: 'lte' });
      for (const badPrice of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
        const ev = evaluateTarget(rule, badPrice);
        expect(ev.status).toBe('WATCHING');
        expect(ev.isConditionMet).toBe(false);
        expect(ev.distanceTwd).toBe(0);
        expect(ev.distancePct).toBe(0);
        expect(ev.distanceTicks).toBe(0);
        expect(ev.absDistanceTicks).toBe(0);
      }
    });
  });

  describe('checkTargetWithinLimits & evaluateTargetsForQuote', () => {
    it('validates target price against daily ±10% limits', () => {
      expect(checkTargetWithinLimits(110, 90, 110).withinLimits).toBe(true);
      expect(checkTargetWithinLimits(90, 90, 110).withinLimits).toBe(true);
      expect(checkTargetWithinLimits(110.5, 90, 110)).toMatchObject({
        withinLimits: false,
        reason: 'above_limit_up',
      });
      expect(checkTargetWithinLimits(89.5, 90, 110)).toMatchObject({
        withinLimits: false,
        reason: 'below_limit_down',
      });
      expect(checkTargetWithinLimits(0, 90, 110).reason).toBe('invalid_price');
      expect(checkTargetWithinLimits(100, 110, 90).reason).toBe('invalid_limits');
    });

    it('filters rules by symbol and populates isOutOfLimits', () => {
      const rules = [
        makeRule({ id: 'r1', symbol: '2330', targetPrice: 105 }),
        makeRule({ id: 'r2', symbol: '2330', targetPrice: 115 }),
        makeRule({ id: 'r3', symbol: '2317', targetPrice: 105 }),
      ];
      const evals = evaluateTargetsForQuote(rules, {
        symbol: '2330',
        lastPrice: 100,
        limitDownPrice: 90,
        limitUpPrice: 110,
      });
      expect(evals).toHaveLength(2);
      expect(evals[0]?.isOutOfLimits).toBe(false);
      expect(evals[1]?.isOutOfLimits).toBe(true);
    });
  });

  describe('detectAlertTransitions — edge triggering, dedup, cooldown, re-arm, trial, immutability', () => {
    const baseQuote = {
      symbol: '2330',
      name: '台積電',
      lastPrice: 105,
      isTrial: false,
      timestamp: 10_000,
    };

    it('fires once on rising edge and does not spam while staying triggered', () => {
      const initialRules = [makeRule({ id: 'r1', targetPrice: 105, condition: 'gte' })];
      const frozenCopy = structuredClone(initialRules);

      const t1 = detectAlertTransitions(initialRules, { ...baseQuote, lastPrice: 105, timestamp: 1000 });
      expect(t1.newAlerts).toHaveLength(1);
      expect(t1.newAlerts[0]).toMatchObject({
        id: 'r1_1000',
        ruleId: 'r1',
        symbol: '2330',
        name: '台積電',
        triggerPrice: 105,
        acknowledged: false,
      });
      expect(t1.updatedRules[0]?.triggeredAt).toBe(1000);
      // Immutability check: input rules were NOT mutated
      expect(initialRules).toEqual(frozenCopy);

      // Tick 2 & 3 remain above target -> no duplicate alerts
      const t2 = detectAlertTransitions(t1.updatedRules, { ...baseQuote, lastPrice: 106, timestamp: 2000 }, {
        previousMetByRuleId: t1.nextMetByRuleId,
        lastAlertAtByRuleId: t1.nextLastAlertAtByRuleId,
      });
      expect(t2.newAlerts).toHaveLength(0);

      const t3 = detectAlertTransitions(t2.updatedRules, { ...baseQuote, lastPrice: 107, timestamp: 3000 }, {
        previousMetByRuleId: t2.nextMetByRuleId,
        lastAlertAtByRuleId: t2.nextLastAlertAtByRuleId,
      });
      expect(t3.newAlerts).toHaveLength(0);
    });

    it('enforces cooldownMs after manual re-arm', () => {
      const rule = makeRule({ id: 'r1', targetPrice: 105, condition: 'gte' });
      const t1 = detectAlertTransitions([rule], { ...baseQuote, lastPrice: 105, timestamp: 1000 }, {
        cooldownMs: 5000,
      });
      expect(t1.newAlerts).toHaveLength(1);

      // Manual re-arm (triggeredAt -> null) while cooldown hasn't elapsed
      const rearmed = [{ ...t1.updatedRules[0]!, triggeredAt: null }];
      const t2 = detectAlertTransitions(rearmed, { ...baseQuote, lastPrice: 106, timestamp: 2000 }, {
        cooldownMs: 5000,
        lastAlertAtByRuleId: t1.nextLastAlertAtByRuleId,
      });
      expect(t2.newAlerts).toHaveLength(0);

      // After cooldown elapsed (>= 6000) -> fires again
      const t3 = detectAlertTransitions(rearmed, { ...baseQuote, lastPrice: 106, timestamp: 6000 }, {
        cooldownMs: 5000,
        lastAlertAtByRuleId: t2.nextLastAlertAtByRuleId,
      });
      expect(t3.newAlerts).toHaveLength(1);
    });

    it('supports autoRearmOnRetreat when price retreats and re-crosses target', () => {
      const rule = makeRule({ id: 'r1', targetPrice: 105, condition: 'gte' });

      const t1 = detectAlertTransitions([rule], { ...baseQuote, lastPrice: 105, timestamp: 1000 }, {
        autoRearmOnRetreat: true,
      });
      expect(t1.newAlerts).toHaveLength(1);
      expect(t1.updatedRules[0]?.triggeredAt).toBe(1000);

      // Retreat below target -> auto-clears triggeredAt
      const t2 = detectAlertTransitions(t1.updatedRules, { ...baseQuote, lastPrice: 104, timestamp: 2000 }, {
        autoRearmOnRetreat: true,
        previousMetByRuleId: t1.nextMetByRuleId,
        lastAlertAtByRuleId: t1.nextLastAlertAtByRuleId,
      });
      expect(t2.newAlerts).toHaveLength(0);
      expect(t2.updatedRules[0]?.triggeredAt).toBeNull();

      // Re-cross -> triggers again
      const t3 = detectAlertTransitions(t2.updatedRules, { ...baseQuote, lastPrice: 105.5, timestamp: 3000 }, {
        autoRearmOnRetreat: true,
        previousMetByRuleId: t2.nextMetByRuleId,
        lastAlertAtByRuleId: t2.nextLastAlertAtByRuleId,
      });
      expect(t3.newAlerts).toHaveLength(1);
      expect(t3.updatedRules[0]?.triggeredAt).toBe(3000);
    });

    it('suppresses alerts during trial quotes when ignoreTrialQuotes is true', () => {
      const rule = makeRule({ id: 'r1', targetPrice: 105, condition: 'gte' });
      const trialRes = detectAlertTransitions(
        [rule],
        { ...baseQuote, lastPrice: 106, isTrial: true, timestamp: 1000 },
        { ignoreTrialQuotes: true },
      );
      expect(trialRes.newAlerts).toHaveLength(0);
      expect(trialRes.updatedRules[0]?.triggeredAt).toBeNull();

      const liveRes = detectAlertTransitions(
        trialRes.updatedRules,
        { ...baseQuote, lastPrice: 106, isTrial: false, timestamp: 2000 },
        { ignoreTrialQuotes: true },
      );
      expect(liveRes.newAlerts).toHaveLength(1);
    });

    it('ignores disabled rules and non-matching symbols', () => {
      const rules = [
        makeRule({ id: 'disabled', symbol: '2330', enabled: false, targetPrice: 100 }),
        makeRule({ id: 'other', symbol: '2317', enabled: true, targetPrice: 100 }),
      ];
      const res = detectAlertTransitions(rules, { ...baseQuote, lastPrice: 110, timestamp: 1000 });
      expect(res.newAlerts).toHaveLength(0);
      expect(res.updatedRules).toHaveLength(2);
    });

    it('handles prototype-key rule IDs (toString, constructor) without suppressing alerts', () => {
      const rules = [
        makeRule({ id: 'toString', symbol: '2330', targetPrice: 100, condition: 'gte' }),
        makeRule({ id: 'constructor', symbol: '2330', targetPrice: 100, condition: 'gte' }),
      ];

      const t1 = detectAlertTransitions(
        rules,
        { ...baseQuote, lastPrice: 100, timestamp: 2000 },
        {
          cooldownMs: 5000,
          lastAlertAtByRuleId: {},
          previousMetByRuleId: {},
        },
      );
      expect(t1.newAlerts).toHaveLength(2);
      expect(t1.newAlerts.map((a) => a.ruleId)).toEqual(['toString', 'constructor']);
      expect(t1.nextLastAlertAtByRuleId['toString']).toBe(2000);
      expect(t1.nextLastAlertAtByRuleId['constructor']).toBe(2000);

      // Next tick still met -> properly deduplicated
      const t2 = detectAlertTransitions(
        t1.updatedRules,
        { ...baseQuote, lastPrice: 101, timestamp: 3000 },
        {
          cooldownMs: 5000,
          lastAlertAtByRuleId: t1.nextLastAlertAtByRuleId,
          previousMetByRuleId: t1.nextMetByRuleId,
        },
      );
      expect(t2.newAlerts).toHaveLength(0);
    });

    it('sanitizes NaN or non-finite cooldownMs to 0 so alerts are not permanently suppressed', () => {
      const rule = makeRule({ id: 'r1', targetPrice: 105, condition: 'gte' });
      const t1 = detectAlertTransitions(
        [rule],
        { ...baseQuote, lastPrice: 105, timestamp: 1000 },
        { cooldownMs: Number.NaN },
      );
      expect(t1.newAlerts).toHaveLength(1);

      // Re-arm manually and trigger again with NaN cooldownMs
      const rearmed = [{ ...t1.updatedRules[0]!, triggeredAt: null }];
      const t2 = detectAlertTransitions(
        rearmed,
        { ...baseQuote, lastPrice: 106, timestamp: 1500 },
        {
          cooldownMs: Number.NaN,
          lastAlertAtByRuleId: t1.nextLastAlertAtByRuleId,
        },
      );
      expect(t2.newAlerts).toHaveLength(1);
    });
  });
});
