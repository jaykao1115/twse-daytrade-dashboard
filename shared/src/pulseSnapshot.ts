import type { TargetPriceRule } from './types.js';
import {
  calculateDailyLimits,
  isValidTick,
  snapToTick,
  stepPriceByTicks,
} from './twseRules.js';
import { isValidTwseSymbol } from './watchlistImport.js';

// ============================================================================
// TWSE Pulse Live v2 Potential Stock Scoring & Snapshot Builder
// ============================================================================

export const DEFAULT_PULSE_LATEST_URL =
  'https://jaykao1115.github.io/twse-pulse/data/latest.json';
export const DEFAULT_PULSE_TDCC_URL =
  'https://jaykao1115.github.io/twse-pulse/data/tdcc/latest.json';

export interface PulseScoreBreakdownItem {
  key: 'mf' | 'whale' | 't86' | 'momentum' | 'liq' | 'val';
  label: string;
  val: number;
  max: number;
}

export interface PulseScoreResult {
  total: number;
  breakdown: PulseScoreBreakdownItem[];
}

export interface PulseStockCandidateInput {
  code: string;
  name: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  change: number | null;
  changePct: number | null;
  volumeLots: number;
  monthlyAvg: number | null;
  monthlyBias: number | null;
  yield: number | null;
  pe: number | null;
  pb: number | null;
  // T86 single-day institutional flow (in lots)
  foreignLots: number | null;
  trustLots: number | null;
  dealerLots: number | null;
  instTotalLots: number | null;
  instVolRatio: number | null;
  // CHIP_ACCUM 5D/10D main force
  hasMainForce?: boolean;
  mainForce5dLots: number | null;
  mainForce10dLots: number | null;
  mainForce5dConcPct: number | null;
  mainForceBuyDays5d: number | null;
  mainForceStreakDays: number | null;
  margin5dDiffLots: number | null;
  foreign5dLots: number | null;
  trust5dLots: number | null;
  // TDCC weekly whale accumulation
  whale400CumDiffPp: number | null;
  whale1000CumDiffPp: number | null;
  whaleStreakWeeks: number | null;
  retailLt50CumDiffPp: number | null;
  holdersCumDiff: number | null;
  tdccAnomaly: boolean;
}

export interface T86ParsedEntry {
  code: string;
  foreignLots: number;
  trustLots: number;
  dealerLots: number;
  instTotalLots: number;
}

export interface PulseStockEntry {
  symbol: string;
  name: string;
  referencePrice: number;
  prevHigh: number;
  prevLow: number;
  prevOpen: number | null;
  changePct: number;
  volumeLots: number;
  score: number;
  scoreBreakdown: PulseScoreBreakdownItem[];
  monthlyBias: number | null;
  mainForce5dLots: number | null;
  whale400CumDiffPp: number | null;
  badges: string[];
  rank: number;
  note: string;
}

export interface PulseWatchlistSnapshot {
  version: 1;
  source: 'twse-pulse';
  tradingDate: string;
  rocTradeDate: string;
  session: string;
  generatedAt: string;
  sourceUrl: string;
  watchlist: PulseStockEntry[];
  targets: TargetPriceRule[];
}

export interface PulseSyncMeta {
  tradingDate: string | null;
  syncedAt: number | null;
  source: string | null;
}

export interface TwsePulseLatestJson {
  meta?: {
    session?: string;
    trade_date?: string;
    t86_date?: string;
    updated_at_taipei?: string;
  };
  raw?: {
    STOCK_DAY_ALL?: Array<Record<string, unknown>>;
    BWIBBU_ALL?: Array<Record<string, unknown>>;
    STOCK_DAY_AVG_ALL?: Array<Record<string, unknown>>;
    T86?: {
      stat?: string;
      date?: string;
      fields?: string[];
      data?: unknown[][];
    };
    CHIP_ACCUM?: {
      window_days?: number;
      as_of_date?: string;
      by_code?: Record<string, Record<string, unknown>>;
    };
  };
}

export interface TwsePulseTdccJson {
  data_date?: string;
  data_date_iso?: string;
  weeks_window?: number;
  by_code?: Record<string, Record<string, unknown>>;
}

export interface SelectPulseOptions {
  topN?: number;
  minVolumeLots?: number;
  fallbackMinVolumeLots?: number;
}

export interface BuildPulseTargetOptions {
  targetStockCount?: number;
  createdAt?: number;
}

export interface BuildPulseSnapshotOptions
  extends SelectPulseOptions,
    BuildPulseTargetOptions {
  sourceUrl?: string;
  generatedAt?: string;
}

// ============================================================================
// Parsing Helpers
// ============================================================================

export function isCommonStockCode(code: string): boolean {
  return /^[1-9]\d{3}$/.test(code.trim());
}

export function parseTwseNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val !== 'string') return null;
  const cleaned = val.trim().replace(/,/g, '').replace(/^\+/, '');
  if (!cleaned || cleaned === '--' || cleaned === '-' || cleaned === 'N/A') {
    return null;
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Converts ROC date `115/12/24` or compact AD `20261224` into ISO `YYYY-MM-DD`.
 */
export function normalizePulseTradingDate(
  t86Date?: string | null,
  rocTradeDate?: string | null,
): string {
  const t86 = typeof t86Date === 'string' ? t86Date.trim() : '';
  if (/^\d{8}$/.test(t86)) {
    return `${t86.slice(0, 4)}-${t86.slice(4, 6)}-${t86.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(t86)) {
    return t86;
  }

  const roc = typeof rocTradeDate === 'string' ? rocTradeDate.trim() : '';
  const rocMatch = roc.match(/^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/);
  if (rocMatch) {
    const year = Number(rocMatch[1]) + 1911;
    const month = rocMatch[2]!.padStart(2, '0');
    const day = rocMatch[3]!.padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(roc)) {
    return roc;
  }

  return new Date().toISOString().slice(0, 10);
}

/**
 * Dynamically parses TWSE T86 raw payload by matching header column names.
 * Shares are converted to lots (/ 1000).
 */
export function parseT86Raw(
  t86Raw: TwsePulseLatestJson['raw'] extends infer R
    ? R extends { T86?: infer T }
      ? T
      : unknown
    : unknown,
): Record<string, T86ParsedEntry> {
  const result: Record<string, T86ParsedEntry> = {};
  if (!t86Raw || typeof t86Raw !== 'object') return result;
  const rawObj = t86Raw as { fields?: unknown; data?: unknown };
  if (!Array.isArray(rawObj.fields) || !Array.isArray(rawObj.data)) {
    return result;
  }

  const fields = rawObj.fields.map((f) => String(f ?? '').trim());
  const codeIdx = Math.max(
    0,
    fields.findIndex((f) => f.includes('證券代號')),
  );
  const foreignExclIdx = fields.findIndex(
    (f) => f.includes('外陸資買賣超股數') || (f.includes('外資') && f.includes('不含') && f.includes('買賣超')),
  );
  const foreignDealerIdx = fields.findIndex(
    (f) => f.includes('外資自營商買賣超股數'),
  );
  const trustIdx = fields.findIndex((f) => f.includes('投信買賣超股數'));
  const dealerIdx = fields.findIndex(
    (f) =>
      f.includes('自營商買賣超股數') &&
      !f.includes('外資') &&
      !f.includes('外陸資') &&
      !f.includes('自行') &&
      !f.includes('避險'),
  );
  const totalIdx = fields.findIndex((f) => f.includes('三大法人買賣超股數'));

  for (const row of rawObj.data) {
    if (!Array.isArray(row)) continue;
    const code = String(row[codeIdx] ?? '').trim();
    if (!code) continue;

    const foreignExcl =
      foreignExclIdx >= 0 ? (parseTwseNumber(row[foreignExclIdx]) ?? 0) : 0;
    const foreignDealer =
      foreignDealerIdx >= 0 ? (parseTwseNumber(row[foreignDealerIdx]) ?? 0) : 0;
    const trust = trustIdx >= 0 ? (parseTwseNumber(row[trustIdx]) ?? 0) : 0;
    const dealer = dealerIdx >= 0 ? (parseTwseNumber(row[dealerIdx]) ?? 0) : 0;
    const total =
      totalIdx >= 0
        ? (parseTwseNumber(row[totalIdx]) ??
          foreignExcl + foreignDealer + trust + dealer)
        : foreignExcl + foreignDealer + trust + dealer;

    result[code] = {
      code,
      foreignLots: Math.round((foreignExcl + foreignDealer) / 1000),
      trustLots: Math.round(trust / 1000),
      dealerLots: Math.round(dealer / 1000),
      instTotalLots: Math.round(total / 1000),
    };
  }

  return result;
}

// ============================================================================
// Live v2 6-Dimension computeStockScore with Largest Remainder Dynamic Scaling
// ============================================================================

export function computeStockScore(
  s: PulseStockCandidateInput,
  hasT86 = false,
  hasMainForce = false,
  hasTdcc = false,
): PulseScoreResult {
  // 1. 主力累積買進 (5D) — base max 25
  let mfScore = 0;
  if (hasMainForce) {
    const mf5 = s.mainForce5dLots ?? 0;
    if (mf5 > 0) {
      if (mf5 >= 2500) mfScore += 10;
      else if (mf5 >= 1000) mfScore += 8;
      else if (mf5 >= 300) mfScore += 5;
      else mfScore += 3;

      const conc = s.mainForce5dConcPct ?? 0;
      if (conc >= 15) mfScore += 6;
      else if (conc >= 10) mfScore += 4;
      else if (conc >= 5) mfScore += 2;
    }

    const streak = s.mainForceStreakDays ?? 0;
    const buyDays = s.mainForceBuyDays5d ?? 0;
    if (streak >= 4 || buyDays >= 5) mfScore += 5;
    else if (streak >= 3 || buyDays >= 4) mfScore += 4;
    else if (streak >= 2 || buyDays >= 3) mfScore += 2;

    if (mf5 > 0) {
      let bonus = 0;
      if (s.margin5dDiffLots !== null && s.margin5dDiffLots <= 0) {
        bonus += 2;
      }
      if ((s.foreign5dLots ?? 0) > 0 && (s.trust5dLots ?? 0) > 0) {
        bonus += 2;
      } else if (
        bonus === 0 &&
        (s.mainForce10dLots ?? 0) > 0 &&
        (s.mainForce10dLots ?? 0) >= mf5 * 0.8
      ) {
        bonus += 2;
      }
      mfScore += Math.min(4, bonus);
    }

    mfScore = Math.min(25, Math.max(0, mfScore));
  }

  // 2. 大戶累積買進 (TDCC) — base max 20
  let whaleScore = 0;
  if (hasTdcc && !s.tdccAnomaly) {
    const w400 = s.whale400CumDiffPp ?? 0;
    if (w400 >= 1.5) whaleScore += 10;
    else if (w400 >= 0.5) whaleScore += 7;
    else if (w400 > 0) whaleScore += 4;

    if ((s.whale1000CumDiffPp ?? 0) > 0) whaleScore += 4;
    if ((s.whaleStreakWeeks ?? 0) >= 2) whaleScore += 3;
    if (
      (s.retailLt50CumDiffPp !== null && s.retailLt50CumDiffPp < 0) ||
      (s.holdersCumDiff !== null && s.holdersCumDiff < 0)
    ) {
      whaleScore += 3;
    }

    whaleScore = Math.min(20, Math.max(0, whaleScore));
  }

  // 3. 單日法人動能 (T86) — base max 10 (or 20 when !hasMainForce && !hasTdcc)
  let dailyInst = 0;
  const dailyInstBaseMax = !hasMainForce && !hasTdcc ? 20 : 10;
  if (hasT86) {
    if ((s.foreignLots ?? 0) > 0 && (s.trustLots ?? 0) > 0) {
      dailyInst += 4;
    }
    if ((s.instTotalLots ?? 0) > 0) {
      let volAndLots = 0;
      const ratio = s.instVolRatio ?? 0;
      if (ratio >= 15) volAndLots += 4;
      else if (ratio >= 8) volAndLots += 2;

      const lots = s.instTotalLots ?? 0;
      if (lots >= 1000) volAndLots += 2;
      else if (lots >= 300) volAndLots += 1;

      dailyInst += Math.min(6, volAndLots);
    }

    // Anti-trap cap: single-day institutional buying while 5D main-force is dumping
    const effectiveHasMf = s.hasMainForce ?? hasMainForce;
    if (
      effectiveHasMf &&
      (s.instTotalLots ?? 0) > 0 &&
      s.mainForce5dLots !== null &&
      s.mainForce5dLots < -500
    ) {
      dailyInst = Math.min(dailyInst, 2);
    }

    dailyInst = Math.min(10, Math.max(0, dailyInst));
    if (dailyInstBaseMax === 20) {
      dailyInst *= 2;
    }
  }

  // 4. 價量與均線動能 — base max 20
  let momentum = 0;
  const chg = s.changePct;
  if (chg !== null) {
    if (chg >= 5) momentum += 10;
    else if (chg >= 2) momentum += 8;
    else if (chg > 0) momentum += 6;
    else if (chg === 0) momentum += 3;
    else if (chg > -2) momentum += 1;
  }
  const bias = s.monthlyBias;
  if (bias !== null) {
    if (bias > 0 && bias <= 8) momentum += 8;
    else if (bias > 8 && bias <= 12) momentum += 5;
    else if (bias > 12) momentum += 2;
    else if (bias >= -3) momentum += 3;
  }
  if (s.open !== null && s.close > s.open) {
    momentum += 2;
  }
  momentum = Math.min(20, Math.max(0, momentum));

  // 5. 市場流動性 — base max 10
  let liq = 0;
  const vol = s.volumeLots;
  if (vol >= 20000) liq = 10;
  else if (vol >= 8000) liq = 8;
  else if (vol >= 3000) liq = 7;
  else if (vol >= 1000) liq = 5;
  else if (vol >= 300) liq = 3;

  // 6. 估值與殖利率 — base max 15
  let val = 0;
  if (s.yield !== null) {
    if (s.yield >= 6) val += 7;
    else if (s.yield >= 4.5) val += 5;
    else if (s.yield >= 3) val += 4;
    else if (s.yield >= 1.5) val += 2;
  }
  if (s.pe !== null && s.pe > 0) {
    if (s.pe <= 12) val += 5;
    else if (s.pe <= 18) val += 4;
    else if (s.pe <= 25) val += 2;
  }
  if (s.pb !== null && s.pb > 0) {
    if (s.pb <= 1.2) val += 3;
    else if (s.pb <= 2.2) val += 2;
  }
  val = Math.min(15, Math.max(0, val));

  // Assemble active dimensions
  const activeDims: Array<{
    key: PulseScoreBreakdownItem['key'];
    label: string;
    rawVal: number;
    baseMax: number;
  }> = [];

  if (hasMainForce) {
    activeDims.push({ key: 'mf', label: '主力累積', rawVal: mfScore, baseMax: 25 });
  }
  if (hasTdcc) {
    activeDims.push({ key: 'whale', label: '大戶籌碼', rawVal: whaleScore, baseMax: 20 });
  }
  if (hasT86) {
    activeDims.push({
      key: 't86',
      label: '單日法人',
      rawVal: dailyInst,
      baseMax: dailyInstBaseMax,
    });
  }
  activeDims.push({ key: 'momentum', label: '價量動能', rawVal: momentum, baseMax: 20 });
  activeDims.push({ key: 'liq', label: '流動性', rawVal: liq, baseMax: 10 });
  activeDims.push({ key: 'val', label: '估值殖利率', rawVal: val, baseMax: 15 });

  // Dynamic scaling to 100 via Largest Remainder Method
  const baseSum = activeDims.reduce((acc, d) => acc + d.baseMax, 0);
  let scaledMaxes: number[];

  if (baseSum === 100) {
    scaledMaxes = activeDims.map((d) => d.baseMax);
  } else {
    const quotas = activeDims.map((d, idx) => {
      const exact = (d.baseMax / baseSum) * 100;
      const floored = Math.floor(exact);
      return { idx, floored, rem: exact - floored };
    });
    const flooredSum = quotas.reduce((acc, q) => acc + q.floored, 0);
    let remaining = 100 - flooredSum;
    const sortedByRem = [...quotas].sort((a, b) =>
      b.rem !== a.rem ? b.rem - a.rem : a.idx - b.idx,
    );
    scaledMaxes = quotas.map((q) => q.floored);
    for (let i = 0; i < sortedByRem.length && remaining > 0; i++) {
      scaledMaxes[sortedByRem[i]!.idx]! += 1;
      remaining -= 1;
    }
  }

  const breakdown: PulseScoreBreakdownItem[] = activeDims.map((d, idx) => {
    const max = scaledMaxes[idx]!;
    const scaledVal =
      baseSum === 100
        ? Math.min(max, Math.max(0, Math.round(d.rawVal)))
        : Math.min(max, Math.max(0, Math.round((d.rawVal / d.baseMax) * max)));
    return {
      key: d.key,
      label: d.label,
      val: scaledVal,
      max,
    };
  });

  const total = Math.min(
    100,
    Math.max(
      0,
      breakdown.reduce((acc, item) => acc + item.val, 0),
    ),
  );

  return { total, breakdown };
}

export function buildPulseBadges(s: PulseStockCandidateInput): string[] {
  const badges: string[] = [];
  if (
    (s.mainForce5dLots ?? 0) >= 300 &&
    !s.tdccAnomaly &&
    (s.whale400CumDiffPp ?? 0) > 0
  ) {
    badges.push('主力大戶共振');
  }
  if ((s.mainForce5dLots ?? 0) > 0 && s.margin5dDiffLots !== null && s.margin5dDiffLots < 0) {
    badges.push('主力吸籌融資減');
  }
  if (
    !s.tdccAnomaly &&
    (s.whale400CumDiffPp ?? 0) >= 0.5 &&
    ((s.retailLt50CumDiffPp !== null && s.retailLt50CumDiffPp < 0) ||
      (s.holdersCumDiff !== null && s.holdersCumDiff < 0))
  ) {
    badges.push('大戶增持散戶減');
  }
  if ((s.foreignLots ?? 0) > 0 && (s.trustLots ?? 0) > 0) {
    badges.push('土洋合買');
  }
  if ((s.instVolRatio ?? 0) >= 15) {
    badges.push('法人主導');
  }
  if (s.monthlyBias !== null && s.monthlyBias > 0) {
    badges.push('站上月均');
  }
  if ((s.yield ?? 0) >= 5) {
    badges.push('高殖利率');
  }
  return badges;
}

// ============================================================================
// Candidate Selection (Top N = 8)
// ============================================================================

export function selectPulsePotentialStocks(
  latestJson: TwsePulseLatestJson,
  tdccJson?: TwsePulseTdccJson | null,
  options: SelectPulseOptions = {},
): PulseStockEntry[] {
  const topN = options.topN ?? 8;
  const minVolumeLots = options.minVolumeLots ?? 1000;
  const fallbackMinVolumeLots = options.fallbackMinVolumeLots ?? 300;

  const raw = latestJson.raw ?? {};
  const dayRows = Array.isArray(raw.STOCK_DAY_ALL) ? raw.STOCK_DAY_ALL : [];
  const valRows = Array.isArray(raw.BWIBBU_ALL) ? raw.BWIBBU_ALL : [];
  const avgRows = Array.isArray(raw.STOCK_DAY_AVG_ALL) ? raw.STOCK_DAY_AVG_ALL : [];

  // Index valuation rows by Code
  const valByCode = new Map<string, { yield: number | null; pe: number | null; pb: number | null }>();
  for (const r of valRows) {
    const code = String(r['Code'] ?? '').trim();
    if (!code) continue;
    valByCode.set(code, {
      yield: parseTwseNumber(r['DividendYield']),
      pe: parseTwseNumber(r['PEratio']),
      pb: parseTwseNumber(r['PBratio']),
    });
  }

  // Index latest monthly average per Code (last occurrence wins as rows are chronological)
  const avgByCode = new Map<string, number>();
  for (const r of avgRows) {
    const code = String(r['Code'] ?? '').trim();
    const avg = parseTwseNumber(r['MonthlyAveragePrice']);
    if (code && avg !== null && avg > 0) {
      avgByCode.set(code, avg);
    }
  }

  // Parse T86, CHIP_ACCUM, TDCC
  const t86Map = parseT86Raw(raw.T86);
  const hasT86 = Object.keys(t86Map).length > 0;

  const chipByCode =
    raw.CHIP_ACCUM && typeof raw.CHIP_ACCUM.by_code === 'object' && raw.CHIP_ACCUM.by_code !== null
      ? raw.CHIP_ACCUM.by_code
      : {};
  const hasMainForce = Object.keys(chipByCode).length > 0;

  const tdccByCode =
    tdccJson && typeof tdccJson.by_code === 'object' && tdccJson.by_code !== null
      ? tdccJson.by_code
      : {};
  const hasTdcc = Object.keys(tdccByCode).length > 0;

  const scoredCandidates: Array<{
    input: PulseStockCandidateInput;
    score: number;
    breakdown: PulseScoreBreakdownItem[];
  }> = [];

  for (const row of dayRows) {
    const code = String(row['Code'] ?? '').trim();
    if (!isCommonStockCode(code)) continue;

    const name = String(row['Name'] ?? '').trim() || code;
    const close = parseTwseNumber(row['ClosingPrice']);
    const high = parseTwseNumber(row['HighestPrice']);
    const low = parseTwseNumber(row['LowestPrice']);
    const open = parseTwseNumber(row['OpeningPrice']);
    const tradeVolumeShares = parseTwseNumber(row['TradeVolume']) ?? 0;
    const volumeLots = Math.round(tradeVolumeShares / 1000);

    if (close === null || close <= 0 || high === null || high <= 0 || low === null || low <= 0) {
      continue;
    }

    const changeStr = String(row['Change'] ?? '').trim();
    const isExDiv = /x/i.test(changeStr);
    const change = isExDiv ? null : parseTwseNumber(changeStr);
    const prevClose = change !== null ? close - change : null;
    const changePct =
      change !== null && prevClose !== null && prevClose > 0
        ? Number(((change / prevClose) * 100).toFixed(2))
        : null;

    const monthlyAvg = avgByCode.get(code) ?? null;
    const monthlyBias =
      monthlyAvg !== null && monthlyAvg > 0
        ? Number((((close - monthlyAvg) / monthlyAvg) * 100).toFixed(2))
        : null;

    const valuation = valByCode.get(code);
    const t86 = t86Map[code];
    const instTotalLots = t86 ? t86.instTotalLots : null;
    const instVolRatio =
      instTotalLots !== null && volumeLots > 0
        ? Number(((Math.abs(instTotalLots) / volumeLots) * 100).toFixed(2))
        : null;

    const chip = chipByCode[code];
    const mainForce5dLots = chip ? parseTwseNumber(chip['mf_5d_lots']) : null;

    // Anti-trap filter: exclude stocks where 5D main force is heavily distributing
    if (mainForce5dLots !== null && mainForce5dLots < -500) {
      continue;
    }

    const tdcc = tdccByCode[code];

    const input: PulseStockCandidateInput = {
      code,
      name,
      open,
      high,
      low,
      close,
      change,
      changePct,
      volumeLots,
      monthlyAvg,
      monthlyBias,
      yield: valuation?.yield ?? null,
      pe: valuation?.pe ?? null,
      pb: valuation?.pb ?? null,
      foreignLots: t86?.foreignLots ?? null,
      trustLots: t86?.trustLots ?? null,
      dealerLots: t86?.dealerLots ?? null,
      instTotalLots,
      instVolRatio,
      hasMainForce,
      mainForce5dLots,
      mainForce10dLots: chip ? parseTwseNumber(chip['mf_10d_lots']) : null,
      mainForce5dConcPct: chip ? parseTwseNumber(chip['mf_5d_conc_pct']) : null,
      mainForceBuyDays5d: chip ? parseTwseNumber(chip['mf_buy_days_5d']) : null,
      mainForceStreakDays: chip ? parseTwseNumber(chip['mf_streak_days']) : null,
      margin5dDiffLots: chip ? parseTwseNumber(chip['mg_5d_diff_lots']) : null,
      foreign5dLots: chip ? parseTwseNumber(chip['f_5d_lots']) : null,
      trust5dLots: chip ? parseTwseNumber(chip['t_5d_lots']) : null,
      whale400CumDiffPp: tdcc ? parseTwseNumber(tdcc['w400_cum_pp']) : null,
      whale1000CumDiffPp: tdcc ? parseTwseNumber(tdcc['w1000_cum_pp']) : null,
      whaleStreakWeeks: tdcc ? parseTwseNumber(tdcc['streak_w']) : null,
      retailLt50CumDiffPp: tdcc ? parseTwseNumber(tdcc['ret_lt50_cum_pp']) : null,
      holdersCumDiff: tdcc ? parseTwseNumber(tdcc['holders_cum_diff']) : null,
      tdccAnomaly: Boolean(tdcc?.['is_anomaly']),
    };

    const { total, breakdown } = computeStockScore(
      input,
      hasT86,
      hasMainForce,
      hasTdcc,
    );

    scoredCandidates.push({ input, score: total, breakdown });
  }

  // Liquidity filter with graceful fallback
  let pool = scoredCandidates.filter((c) => c.input.volumeLots >= minVolumeLots);
  if (pool.length < topN) {
    pool = scoredCandidates.filter((c) => c.input.volumeLots >= fallbackMinVolumeLots);
  }
  if (pool.length < topN) {
    pool = scoredCandidates;
  }

  // Deterministic sort: score DESC -> volumeLots DESC -> mainForce5dLots DESC -> code ASC
  pool.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.input.volumeLots !== a.input.volumeLots) {
      return b.input.volumeLots - a.input.volumeLots;
    }
    const mfA = a.input.mainForce5dLots ?? Number.NEGATIVE_INFINITY;
    const mfB = b.input.mainForce5dLots ?? Number.NEGATIVE_INFINITY;
    if (mfB !== mfA) return mfB - mfA;
    return a.input.code.localeCompare(b.input.code);
  });

  return pool.slice(0, topN).map((item, idx) => {
    const rank = idx + 1;
    const badges = buildPulseBadges(item.input);
    const badgeText = badges.slice(0, 2).join('・');
    const note = badgeText
      ? `Pulse #${rank} (${item.score}分) ${badgeText}`
      : `Pulse #${rank} (${item.score}分)`;

    return {
      symbol: item.input.code,
      name: item.input.name,
      referencePrice: snapToTick(item.input.close, 'nearest'),
      prevHigh: snapToTick(item.input.high!, 'nearest'),
      prevLow: snapToTick(item.input.low!, 'nearest'),
      prevOpen:
        item.input.open !== null && item.input.open > 0
          ? snapToTick(item.input.open, 'nearest')
          : null,
      changePct: item.input.changePct ?? 0,
      volumeLots: item.input.volumeLots,
      score: item.score,
      scoreBreakdown: item.breakdown,
      monthlyBias: item.input.monthlyBias,
      mainForce5dLots: item.input.mainForce5dLots,
      whale400CumDiffPp: item.input.whale400CumDiffPp,
      badges,
      rank,
      note,
    };
  });
}

// ============================================================================
// TWSE-Compliant Target Price Rules Generation
// ============================================================================

function snapWithinDailyLimits(
  rawPrice: number,
  limitDown: number,
  limitUp: number,
  mode: 'ceil' | 'floor' | 'nearest',
): number {
  const clampedRaw = Math.min(limitUp, Math.max(limitDown, rawPrice));
  const snapped = snapToTick(clampedRaw, mode);
  if (snapped > limitUp) return limitUp;
  if (snapped < limitDown) return limitDown;
  return snapped;
}

/**
 * Generates TWSE 6-tier tick & ±10% daily-limit compliant target price rules
 * for the top potential stocks (default: Top 4 stocks × 2 rules = 8 rules:
 * Breakout `>=` above ref, Pullback/Support `<=` below ref).
 */
export function buildPulseTargetRules(
  entries: PulseStockEntry[],
  tradingDate: string,
  options: BuildPulseTargetOptions = {},
): TargetPriceRule[] {
  const targetStockCount = options.targetStockCount ?? 4;
  const createdAt = options.createdAt ?? Date.now();
  const rules: TargetPriceRule[] = [];

  for (const entry of entries.slice(0, targetStockCount)) {
    const ref = snapToTick(entry.referencePrice, 'nearest');
    const { limitUp, limitDown } = calculateDailyLimits(ref);

    // Rule A: Breakout (>=), strictly > ref and <= limitUp
    const rawBreakout = Math.min(
      Math.max(entry.prevHigh, ref * 1.02),
      ref * 1.05,
    );
    let breakoutPrice = snapWithinDailyLimits(
      rawBreakout,
      limitDown,
      limitUp,
      'ceil',
    );
    if (breakoutPrice <= ref) {
      const nextUp = stepPriceByTicks(ref, 1);
      breakoutPrice = Math.min(limitUp, nextUp);
    }
    if (breakoutPrice > ref && isValidTick(breakoutPrice)) {
      rules.push({
        id: `pulse-${tradingDate}-${entry.symbol}-breakout`,
        symbol: entry.symbol,
        type: 'breakout',
        condition: 'gte',
        targetPrice: breakoutPrice,
        enabled: true,
        note: `TWSE Pulse 潛力股 #${entry.rank}（評分 ${entry.score}）突破前高／轉強監控`,
        triggeredAt: null,
        acknowledged: false,
        createdAt,
      });
    }

    // Rule B: Pullback/Support (<=), strictly < ref and >= limitDown
    const rawSupport = Math.min(
      Math.max(entry.prevLow, ref * 0.97),
      ref * 0.985,
    );
    let supportPrice = snapWithinDailyLimits(
      rawSupport,
      limitDown,
      limitUp,
      'floor',
    );
    if (supportPrice >= ref) {
      const nextDown = stepPriceByTicks(ref, -1);
      supportPrice = Math.max(limitDown, nextDown);
    }
    if (supportPrice < ref && isValidTick(supportPrice)) {
      rules.push({
        id: `pulse-${tradingDate}-${entry.symbol}-support`,
        symbol: entry.symbol,
        type: 'entry_long',
        condition: 'lte',
        targetPrice: supportPrice,
        enabled: true,
        note: `TWSE Pulse 潛力股 #${entry.rank}（評分 ${entry.score}）回測支撐／拉回承接監控`,
        triggeredAt: null,
        acknowledged: false,
        createdAt: createdAt + 1,
      });
    }
  }

  return rules;
}

export function resolvePulseGeneratedAt(
  meta: TwsePulseLatestJson['meta'] | undefined,
  tradingDate: string,
): string {
  const raw = typeof meta?.updated_at_taipei === 'string' ? meta.updated_at_taipei.trim() : '';
  if (raw) {
    const match = raw.match(
      /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\s*Asia\/Taipei)?$/i,
    );
    if (match) {
      const [, y, m, d, hh, mm, ss = '00'] = match;
      const ms = Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`);
      if (Number.isFinite(ms)) {
        return new Date(ms).toISOString();
      }
    }
  }
  return `${tradingDate}T10:00:00.000Z`;
}

export function buildPulseWatchlistSnapshot(
  latestJson: TwsePulseLatestJson,
  tdccJson?: TwsePulseTdccJson | null,
  options: BuildPulseSnapshotOptions = {},
): PulseWatchlistSnapshot {
  const meta = latestJson.meta ?? {};
  const tradingDate = normalizePulseTradingDate(meta.t86_date, meta.trade_date);
  const rocTradeDate =
    typeof meta.trade_date === 'string' && meta.trade_date.trim()
      ? meta.trade_date.trim()
      : tradingDate;
  const session =
    typeof meta.session === 'string' && meta.session.trim()
      ? meta.session.trim()
      : 'postmarket';
  const generatedAt = options.generatedAt ?? resolvePulseGeneratedAt(meta, tradingDate);
  const createdAtMs = options.createdAt ?? Date.parse(generatedAt);

  const watchlist = selectPulsePotentialStocks(latestJson, tdccJson, options);
  const targets = buildPulseTargetRules(watchlist, tradingDate, {
    targetStockCount: options.targetStockCount,
    createdAt: Number.isFinite(createdAtMs) ? createdAtMs : Date.parse(`${tradingDate}T10:00:00.000Z`),
  });

  return {
    version: 1,
    source: 'twse-pulse',
    tradingDate,
    rocTradeDate,
    session,
    generatedAt,
    sourceUrl: options.sourceUrl ?? DEFAULT_PULSE_LATEST_URL,
    watchlist,
    targets,
  };
}

// ============================================================================
// Runtime Schema Validator
// ============================================================================

export function isValidPulseSnapshot(raw: unknown): raw is PulseWatchlistSnapshot {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (obj['version'] !== 1) return false;
  if (obj['source'] !== 'twse-pulse') return false;
  if (
    typeof obj['tradingDate'] !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(obj['tradingDate'])
  ) {
    return false;
  }
  if (!Array.isArray(obj['watchlist']) || obj['watchlist'].length === 0) {
    return false;
  }
  for (const item of obj['watchlist']) {
    if (!item || typeof item !== 'object') return false;
    const e = item as Record<string, unknown>;
    if (typeof e['symbol'] !== 'string' || !isValidTwseSymbol(e['symbol'])) {
      return false;
    }
    if (typeof e['name'] !== 'string' || e['name'].trim().length === 0) {
      return false;
    }
    if (
      typeof e['referencePrice'] !== 'number' ||
      !Number.isFinite(e['referencePrice']) ||
      e['referencePrice'] <= 0
    ) {
      return false;
    }
  }
  if (!Array.isArray(obj['targets'])) return false;
  for (const rule of obj['targets']) {
    if (!rule || typeof rule !== 'object') return false;
    const r = rule as Record<string, unknown>;
    if (typeof r['id'] !== 'string' || r['id'].trim().length === 0) return false;
    if (typeof r['symbol'] !== 'string' || !isValidTwseSymbol(r['symbol'])) {
      return false;
    }
    if (r['condition'] !== 'gte' && r['condition'] !== 'lte') return false;
    if (typeof r['targetPrice'] !== 'number' || !isValidTick(r['targetPrice'])) {
      return false;
    }
  }
  return true;
}
