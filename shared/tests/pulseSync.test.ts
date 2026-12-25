import { describe, expect, it } from 'vitest';
import {
  buildPulseTargetRules,
  buildPulseWatchlistSnapshot,
  calculateDailyLimits,
  computeStockScore,
  isCommonStockCode,
  isValidPulseSnapshot,
  isValidTick,
  normalizePulseTradingDate,
  parseT86Raw,
  resolvePulseGeneratedAt,
  selectPulsePotentialStocks,
  type PulseStockCandidateInput,
  type PulseStockEntry,
  type TwsePulseLatestJson,
  type TwsePulseTdccJson,
} from '../src/index.js';

function makeBaseCandidate(
  overrides: Partial<PulseStockCandidateInput> = {},
): PulseStockCandidateInput {
  return {
    code: '2851',
    name: '中再保',
    open: 44.5,
    high: 46.1,
    low: 44.2,
    close: 46.1,
    change: 2.1,
    changePct: 4.77,
    volumeLots: 8689,
    monthlyAvg: 43.2,
    monthlyBias: 6.71,
    yield: 5.2,
    pe: 11.5,
    pb: 1.5,
    foreignLots: 1500,
    trustLots: 200,
    dealerLots: 50,
    instTotalLots: 1750,
    instVolRatio: 20.1,
    hasMainForce: true,
    mainForce5dLots: 10132,
    mainForce10dLots: 12000,
    mainForce5dConcPct: 16.5,
    mainForceBuyDays5d: 5,
    mainForceStreakDays: 4,
    margin5dDiffLots: -120,
    foreign5dLots: 8500,
    trust5dLots: 1600,
    whale400CumDiffPp: 1.8,
    whale1000CumDiffPp: 0.9,
    whaleStreakWeeks: 3,
    retailLt50CumDiffPp: -0.7,
    holdersCumDiff: -350,
    tdccAnomaly: false,
    ...overrides,
  };
}

describe('TWSE Pulse v2 scoring, selection & target rule generation', () => {
  it('validates common TWSE stock codes and normalizes ROC/AD trading dates', () => {
    expect(isCommonStockCode('2330')).toBe(true);
    expect(isCommonStockCode('8112')).toBe(true);
    expect(isCommonStockCode('0050')).toBe(false);
    expect(isCommonStockCode('00878')).toBe(false);
    expect(isCommonStockCode('2330A')).toBe(false);

    expect(normalizePulseTradingDate('20261224', '115/12/24')).toBe('2026-12-24');
    expect(normalizePulseTradingDate(null, '115/12/24')).toBe('2026-12-24');
    expect(normalizePulseTradingDate('', '115/01/05')).toBe('2026-01-05');
  });

  it('computes 6-dimension v2 score summing to exact max 100 and applies anti-trap cap', () => {
    const strong = makeBaseCandidate();
    const res = computeStockScore(strong, true, true, true);
    const maxSum = res.breakdown.reduce((acc, d) => acc + d.max, 0);
    expect(maxSum).toBe(100);
    expect(res.breakdown).toHaveLength(6);
    expect(res.total).toBeGreaterThanOrEqual(85);
    expect(res.total).toBeLessThanOrEqual(100);

    // Anti-trap: single-day institutional buying while 5D main-force < -500 caps dailyInst to <= 2
    const trap = makeBaseCandidate({
      mainForce5dLots: -1200,
      instTotalLots: 2500,
      instVolRatio: 22,
      foreignLots: 2000,
      trustLots: 500,
    });
    const trapRes = computeStockScore(trap, true, true, true);
    const t86Dim = trapRes.breakdown.find((d) => d.key === 't86');
    expect(t86Dim?.val).toBeLessThanOrEqual(2);
  });

  it('dynamically scales dimension weights to 100 via Largest Remainder Method when TDCC/CHIP_ACCUM are absent', () => {
    const stock = makeBaseCandidate();

    // Missing TDCC only (baseSum = 25 + 10 + 20 + 10 + 15 = 80)
    const noTdcc = computeStockScore(stock, true, true, false);
    expect(noTdcc.breakdown.reduce((acc, d) => acc + d.max, 0)).toBe(100);
    expect(noTdcc.breakdown.some((d) => d.key === 'whale')).toBe(false);

    // Missing both CHIP_ACCUM and TDCC (dailyInst baseMax doubles to 20 -> baseSum = 65)
    const t86Only = computeStockScore(stock, true, false, false);
    expect(t86Only.breakdown.reduce((acc, d) => acc + d.max, 0)).toBe(100);
    expect(t86Only.breakdown.some((d) => d.key === 'mf')).toBe(false);
    expect(t86Only.breakdown.some((d) => d.key === 'whale')).toBe(false);

    // Missing all chip dimensions (baseSum = 20 + 10 + 15 = 45)
    const priceOnly = computeStockScore(stock, false, false, false);
    expect(priceOnly.breakdown.reduce((acc, d) => acc + d.max, 0)).toBe(100);
    expect(priceOnly.breakdown).toHaveLength(3);
  });

  it('parses T86 raw rows dynamically by header column names', () => {
    const parsed = parseT86Raw({
      fields: [
        '證券代號',
        '證券名稱',
        '外陸資買賣超股數(不含外資自營商)',
        '外資自營商買賣超股數',
        '投信買賣超股數',
        '自營商買賣超股數',
        '三大法人買賣超股數',
      ],
      data: [['2851 ', '中再保', '1,200,000', '300,000', '200,000', '-50,000', '1,650,000']],
    });
    expect(parsed['2851']).toEqual({
      code: '2851',
      foreignLots: 1500,
      trustLots: 200,
      dealerLots: -50,
      instTotalLots: 1650,
    });
  });

  it('filters ETFs, anti-trap stocks, and illiquid stocks with deterministic tie-breaking', () => {
    const latest: TwsePulseLatestJson = {
      meta: { session: 'postmarket', trade_date: '115/12/24', t86_date: '20261224' },
      raw: {
        STOCK_DAY_ALL: [
          // ETF should be excluded
          { Code: '0050', Name: '元大台灣50', TradeVolume: '50,000,000', OpeningPrice: '190', HighestPrice: '195', LowestPrice: '189', ClosingPrice: '194', Change: '+4' },
          // Anti-trap (mf_5d_lots = -900) should be excluded
          { Code: '2330', Name: '台積電', TradeVolume: '25,000,000', OpeningPrice: '1040', HighestPrice: '1060', LowestPrice: '1035', ClosingPrice: '1055', Change: '+15' },
          // Illiquid (200 lots < 1000) should be excluded when enough >= 1000 exist
          { Code: '9999', Name: '低量股', TradeVolume: '200,000', OpeningPrice: '50', HighestPrice: '52', LowestPrice: '49', ClosingPrice: '51', Change: '+1' },
          // Two tied-score stocks -> higher volumeLots wins
          { Code: '2851', Name: '中再保', TradeVolume: '9,000,000', OpeningPrice: '45', HighestPrice: '46.1', LowestPrice: '44.5', ClosingPrice: '46.1', Change: '+1.5' },
          { Code: '2609', Name: '陽明', TradeVolume: '12,000,000', OpeningPrice: '59', HighestPrice: '60.8', LowestPrice: '58.5', ClosingPrice: '60.4', Change: '+2.0' },
        ],
        CHIP_ACCUM: {
          by_code: {
            '2330': { mf_5d_lots: -900 },
            '2851': { mf_5d_lots: 5000, mf_5d_conc_pct: 16, mf_buy_days_5d: 5, mf_streak_days: 4, mg_5d_diff_lots: -100, f_5d_lots: 3000, t_5d_lots: 2000 },
            '2609': { mf_5d_lots: 5000, mf_5d_conc_pct: 16, mf_buy_days_5d: 5, mf_streak_days: 4, mg_5d_diff_lots: -100, f_5d_lots: 3000, t_5d_lots: 2000 },
          },
        },
      },
    };
    const tdcc: TwsePulseTdccJson = {
      by_code: {
        '2851': { w400_cum_pp: 1.6, w1000_cum_pp: 0.5, streak_w: 2, ret_lt50_cum_pp: -0.4 },
        '2609': { w400_cum_pp: 1.6, w1000_cum_pp: 0.5, streak_w: 2, ret_lt50_cum_pp: -0.4 },
      },
    };

    const selected = selectPulsePotentialStocks(latest, tdcc, { topN: 2, minVolumeLots: 1000 });
    expect(selected.map((s) => s.symbol)).toEqual(['2609', '2851']);
    expect(selected[0]!.rank).toBe(1);
    expect(selected[1]!.rank).toBe(2);
    expect(selected[0]!.badges).toContain('主力大戶共振');
  });

  it('generates TWSE 6-tier tick & ±10% limit compliant target rules across all 6 price tiers and boundaries', () => {
    const tierPrices = [
      7.53, // < 10 (tick 0.01)
      9.99, // boundary 10
      28.45, // 10..50 (tick 0.05)
      49.95, // boundary 50
      75.1, // 50..100 (tick 0.1)
      99.9, // boundary 100
      214.5, // 100..500 (tick 0.5)
      499.5, // boundary 500
      752, // 500..1000 (tick 1.0)
      999, // boundary 1000
      1000, // >= 1000 (tick 5.0)
      2560, // >= 1000
    ];

    const entries: PulseStockEntry[] = tierPrices.map((price, idx) => ({
      symbol: String(2001 + idx),
      name: `測試股${idx + 1}`,
      referencePrice: price,
      prevHigh: Number((price * 1.15).toFixed(2)), // intentionally exceeds +10% limitUp to test clamping
      prevLow: Number((price * 0.85).toFixed(2)), // intentionally below -10% limitDown to test clamping
      prevOpen: price,
      changePct: 2.5,
      volumeLots: 15000,
      score: 80 - idx,
      scoreBreakdown: [],
      monthlyBias: 3,
      mainForce5dLots: 5000,
      whale400CumDiffPp: 1.0,
      badges: ['主力大戶共振'],
      rank: idx + 1,
      note: `Pulse #${idx + 1}`,
    }));

    const rules = buildPulseTargetRules(entries, '2026-12-24', {
      targetStockCount: entries.length,
    });
    expect(rules).toHaveLength(entries.length * 2);

    for (const rule of rules) {
      const entry = entries.find((e) => e.symbol === rule.symbol)!;
      const { limitUp, limitDown } = calculateDailyLimits(entry.referencePrice);
      expect(isValidTick(rule.targetPrice)).toBe(true);
      expect(rule.targetPrice).toBeGreaterThanOrEqual(limitDown);
      expect(rule.targetPrice).toBeLessThanOrEqual(limitUp);
      if (rule.condition === 'gte') {
        expect(rule.targetPrice).toBeGreaterThan(entry.referencePrice);
      } else {
        expect(rule.targetPrice).toBeLessThan(entry.referencePrice);
      }
    }
  });

  it('builds and validates canonical PulseWatchlistSnapshot and rejects malformed payloads', () => {
    const latest: TwsePulseLatestJson = {
      meta: { session: 'postmarket', trade_date: '115/12/24', t86_date: '20261224' },
      raw: {
        STOCK_DAY_ALL: [
          { Code: '2851', Name: '中再保', TradeVolume: '8,688,000', OpeningPrice: '44.5', HighestPrice: '46.1', LowestPrice: '44.2', ClosingPrice: '46.1', Change: '+2.1' },
        ],
      },
    };
    const snap = buildPulseWatchlistSnapshot(latest, null);
    expect(isValidPulseSnapshot(snap)).toBe(true);
    expect(snap.tradingDate).toBe('2026-12-24');
    expect(snap.watchlist).toHaveLength(1);
    expect(snap.targets).toHaveLength(2);

    // Malformed checks
    expect(isValidPulseSnapshot(null)).toBe(false);
    expect(isValidPulseSnapshot({ ...snap, version: 2 })).toBe(false);
    expect(isValidPulseSnapshot({ ...snap, watchlist: [] })).toBe(false);
    expect(
      isValidPulseSnapshot({
        ...snap,
        targets: [{ ...snap.targets[0]!, targetPrice: 46.13 }], // invalid tick for 10..50 tier
      }),
    ).toBe(false);
  });

  it('derives deterministic generatedAt and target createdAt for idempotent snapshot generation', () => {
    expect(
      resolvePulseGeneratedAt({ updated_at_taipei: '2026-12-25 08:59 Asia/Taipei' }, '2026-12-24'),
    ).toBe('2026-12-25T00:59:00.000Z');
    expect(
      resolvePulseGeneratedAt({ updated_at_taipei: '2026-12-25 17:48:30 Asia/Taipei' }, '2026-12-25'),
    ).toBe('2026-12-25T09:48:30.000Z');
    expect(
      resolvePulseGeneratedAt({ updated_at_taipei: 'unparseable-timestamp' }, '2026-12-24'),
    ).toBe('2026-12-24T10:00:00.000Z');
    expect(resolvePulseGeneratedAt(undefined, '2026-12-24')).toBe('2026-12-24T10:00:00.000Z');

    const latest: TwsePulseLatestJson = {
      meta: {
        session: 'postmarket',
        trade_date: '115/12/24',
        t86_date: '20261224',
        updated_at_taipei: '2026-12-25 08:59 Asia/Taipei',
      },
      raw: {
        STOCK_DAY_ALL: [
          { Code: '2851', Name: '中再保', TradeVolume: '8,688,000', OpeningPrice: '44.5', HighestPrice: '46.1', LowestPrice: '44.2', ClosingPrice: '46.1', Change: '+2.1' },
        ],
      },
    };

    const snap1 = buildPulseWatchlistSnapshot(latest, null);
    const snap2 = buildPulseWatchlistSnapshot(latest, null);
    expect(snap1.generatedAt).toBe('2026-12-25T00:59:00.000Z');
    expect(snap1.targets[0]!.createdAt).toBe(Date.parse('2026-12-25T00:59:00.000Z'));
    expect(JSON.stringify(snap1)).toBe(JSON.stringify(snap2));
  });
});
