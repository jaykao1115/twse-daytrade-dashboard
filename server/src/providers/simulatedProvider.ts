import {
  calculateDailyLimits,
  snapToTick,
  stepPriceByTicks,
  type FugleStatus,
  type IntradayCandle,
  type OrderBookLevel,
  type QuoteSnapshot,
  type SimSpeed,
} from '@twse/shared';
import type {
  CandleListener,
  ProviderStatusEvent,
  QuoteListener,
  SimulatedMarketController,
  StatusListener,
} from './types.js';

export interface StockSeedInfo {
  symbol: string;
  name: string;
  referencePrice: number;
  volatilityTicks: number;
  baseLotVolume: number;
}

export const DEFAULT_TWSE_CATALOG: Readonly<Record<string, StockSeedInfo>> = {
  '2330': { symbol: '2330', name: '台積電', referencePrice: 1050, volatilityTicks: 1, baseLotVolume: 18500 },
  '2317': { symbol: '2317', name: '鴻海', referencePrice: 198.5, volatilityTicks: 2, baseLotVolume: 42000 },
  '2454': { symbol: '2454', name: '聯發科', referencePrice: 1320, volatilityTicks: 1, baseLotVolume: 5400 },
  '2603': { symbol: '2603', name: '長榮', referencePrice: 218.5, volatilityTicks: 2, baseLotVolume: 26500 },
  '2382': { symbol: '2382', name: '廣達', referencePrice: 286, volatilityTicks: 2, baseLotVolume: 21000 },
  '3231': { symbol: '3231', name: '緯創', referencePrice: 112.5, volatilityTicks: 2, baseLotVolume: 35000 },
  '2303': { symbol: '2303', name: '聯電', referencePrice: 46.8, volatilityTicks: 2, baseLotVolume: 48000 },
  '3017': { symbol: '3017', name: '奇鋐', referencePrice: 642, volatilityTicks: 2, baseLotVolume: 9200 },
  '2609': { symbol: '2609', name: '陽明', referencePrice: 72.5, volatilityTicks: 2, baseLotVolume: 31000 },
  '2615': { symbol: '2615', name: '萬海', referencePrice: 88.6, volatilityTicks: 2, baseLotVolume: 19000 },
  '2881': { symbol: '2881', name: '富邦金', referencePrice: 91.2, volatilityTicks: 2, baseLotVolume: 22000 },
  '2882': { symbol: '2882', name: '國泰金', referencePrice: 68.4, volatilityTicks: 2, baseLotVolume: 24000 },
  '2308': { symbol: '2308', name: '台達電', referencePrice: 395, volatilityTicks: 2, baseLotVolume: 8500 },
  '3008': { symbol: '3008', name: '大立光', referencePrice: 2560, volatilityTicks: 1, baseLotVolume: 750 },
  '2376': { symbol: '2376', name: '技嘉', referencePrice: 274, volatilityTicks: 2, baseLotVolume: 11200 },
  '2356': { symbol: '2356', name: '英業達', referencePrice: 49.5, volatilityTicks: 2, baseLotVolume: 29000 },
  '3661': { symbol: '3661', name: '世芯-KY', referencePrice: 2420, volatilityTicks: 1, baseLotVolume: 1400 },
  '0050': { symbol: '0050', name: '元大台灣50', referencePrice: 192.4, volatilityTicks: 2, baseLotVolume: 15000 },
};

export const DEFAULT_WATCHLIST_SYMBOLS: readonly string[] = [
  '2330',
  '2317',
  '2454',
  '2603',
  '2382',
  '3231',
  '2303',
  '3017',
];

export interface SimulatedProviderOptions {
  seed?: number;
  baseTickIntervalMs?: number;
  initialCandlesCount?: number;
  nowFn?: () => number;
}

interface InternalSymbolState {
  symbol: string;
  name: string;
  referencePrice: number;
  limitUpPrice: number;
  limitDownPrice: number;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  lastPrice: number;
  cumValue: number; // sum(price * lots)
  cumVolume: number; // lots
  volatilityTicks: number;
  baseLotVolume: number;
  candles: IntradayCandle[];
  quote: QuoteSnapshot;
}

/** Deterministic Mulberry32 PRNG */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSymbol(symbol: string): number {
  let h = 2166136261;
  for (let i = 0; i < symbol.length; i++) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function getKnownStockName(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  return DEFAULT_TWSE_CATALOG[upper]?.name ?? `台股 ${upper}`;
}

export class SimulatedMarketProvider implements SimulatedMarketController {
  readonly mode = 'demo' as const;

  private readonly seed: number;
  private readonly baseTickIntervalMs: number;
  private readonly initialCandlesCount: number;
  private readonly nowFn: () => number;

  private rng: () => number;
  private started = false;
  private simRunning = true;
  private simSpeed: SimSpeed = 1;
  private timer: ReturnType<typeof setInterval> | null = null;

  private symbolOrder: string[] = [];
  private states = new Map<string, InternalSymbolState>();
  private customNames = new Map<string, string>();
  private dynamicCatalog = new Map<string, StockSeedInfo>();

  private quoteListeners = new Set<QuoteListener>();
  private candleListeners = new Set<CandleListener>();
  private statusListeners = new Set<StatusListener>();

  constructor(options: SimulatedProviderOptions = {}) {
    this.seed = options.seed ?? 20261208;
    this.baseTickIntervalMs = options.baseTickIntervalMs ?? 1_000;
    this.initialCandlesCount = options.initialCandlesCount ?? 30;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.rng = createRng(this.seed);
  }

  registerCatalogEntries(
    entries: Array<{
      symbol: string;
      name: string;
      referencePrice: number;
      baseLotVolume?: number;
      volatilityTicks?: number;
    }>,
  ): void {
    for (const entry of entries) {
      const sym = entry.symbol.trim().toUpperCase();
      if (!sym || !Number.isFinite(entry.referencePrice) || entry.referencePrice <= 0) {
        continue;
      }
      this.dynamicCatalog.set(sym, {
        symbol: sym,
        name: entry.name.trim() || `台股 ${sym}`,
        referencePrice: snapToTick(entry.referencePrice, 'nearest'),
        volatilityTicks: entry.volatilityTicks ?? 2,
        baseLotVolume: Math.max(500, Math.round(entry.baseLotVolume ?? 12000)),
      });
      this.customNames.set(sym, entry.name.trim() || `台股 ${sym}`);
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.ensureTimer();
    this.emitStatus();
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    this.clearTimer();
    this.emitStatus();
  }

  isRunning(): boolean {
    return this.started;
  }

  isConnected(): boolean {
    return this.started;
  }

  getSimState(): { simRunning: boolean; simSpeed: SimSpeed } {
    return { simRunning: this.simRunning, simSpeed: this.simSpeed };
  }

  setSimRunning(running: boolean): void {
    this.simRunning = running;
    this.ensureTimer();
    this.emitStatus();
  }

  setSimSpeed(speed: SimSpeed): void {
    if (speed !== 1 && speed !== 2 && speed !== 5) return;
    this.simSpeed = speed;
    this.ensureTimer();
    this.emitStatus();
  }

  reset(): void {
    this.rng = createRng(this.seed);
    const symbols = [...this.symbolOrder];
    this.states.clear();
    for (const sym of symbols) {
      this.initSymbolState(sym, this.customNames.get(sym));
    }
    for (const sym of symbols) {
      const st = this.states.get(sym);
      if (st) this.emitQuote(st.quote);
    }
    this.emitStatus();
  }

  async setSymbols(symbols: string[]): Promise<void> {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of symbols) {
      const sym = raw.trim().toUpperCase();
      if (!sym || seen.has(sym)) continue;
      seen.add(sym);
      unique.push(sym);
    }
    this.symbolOrder = unique;
    for (const existing of Array.from(this.states.keys())) {
      if (!seen.has(existing)) {
        this.states.delete(existing);
      }
    }
    for (const sym of unique) {
      if (!this.states.has(sym)) {
        this.initSymbolState(sym, this.customNames.get(sym));
      }
    }
  }

  async addSymbol(symbol: string, name?: string): Promise<void> {
    const sym = symbol.trim().toUpperCase();
    if (!sym) return;
    if (name && name.trim()) {
      this.customNames.set(sym, name.trim());
    }
    if (!this.symbolOrder.includes(sym)) {
      this.symbolOrder.push(sym);
    }
    if (!this.states.has(sym)) {
      const st = this.initSymbolState(sym, name);
      if (this.started) {
        this.emitQuote(st.quote);
      }
    }
  }

  async removeSymbol(symbol: string): Promise<void> {
    const sym = symbol.trim().toUpperCase();
    this.symbolOrder = this.symbolOrder.filter((s) => s !== sym);
    this.states.delete(sym);
  }

  getSymbols(): string[] {
    return [...this.symbolOrder];
  }

  getQuotes(): Record<string, QuoteSnapshot> {
    const out: Record<string, QuoteSnapshot> = {};
    for (const sym of this.symbolOrder) {
      const st = this.states.get(sym);
      if (st) out[sym] = st.quote;
    }
    return out;
  }

  getQuote(symbol: string): QuoteSnapshot | undefined {
    return this.states.get(symbol.trim().toUpperCase())?.quote;
  }

  getCandles(symbol: string): IntradayCandle[] {
    const st = this.states.get(symbol.trim().toUpperCase());
    return st ? [...st.candles] : [];
  }

  getAllCandles(): Record<string, IntradayCandle[]> {
    const out: Record<string, IntradayCandle[]> = {};
    for (const sym of this.symbolOrder) {
      const st = this.states.get(sym);
      if (st) out[sym] = [...st.candles];
    }
    return out;
  }

  getFugleStatus(): FugleStatus {
    return {
      configured: false,
      wsSlotsUsed: 0,
      wsSlotsMax: 5,
      rateLimitRemaining: null,
      lastError: null,
    };
  }

  onQuote(listener: QuoteListener): () => void {
    this.quoteListeners.add(listener);
    return () => this.quoteListeners.delete(listener);
  }

  onCandle(listener: CandleListener): () => void {
    this.candleListeners.add(listener);
    return () => this.candleListeners.delete(listener);
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /**
   * Deterministic scenario trigger: immediately set a watched symbol's price
   * to the tick-snapped, ±10%-clamped target price, update candles/book, and emit quote.
   */
  triggerPrice(symbol: string, rawPrice: number): QuoteSnapshot | null {
    const sym = symbol.trim().toUpperCase();
    const st = this.states.get(sym);
    if (!st || !Number.isFinite(rawPrice) || rawPrice <= 0) return null;

    const snapped = snapToTick(rawPrice, 'nearest');
    const clamped = Math.min(st.limitUpPrice, Math.max(st.limitDownPrice, snapped));
    const lotDelta = Math.max(5, Math.round(10 + this.rng() * 40));

    this.applyTrade(st, clamped, lotDelta, this.nowFn(), true);
    return st.quote;
  }

  /** Advance one simulation tick across tracked symbols (exposed for unit tests too). */
  stepOnce(): void {
    const now = this.nowFn();
    for (const sym of this.symbolOrder) {
      const st = this.states.get(sym);
      if (!st) continue;
      // Gentle mean-reverting tick-accurate walk within daily ±10% limits
      const devPct = (st.lastPrice - st.referencePrice) / st.referencePrice;
      const r = this.rng();
      const bias = -devPct * 2.2;
      let deltaTicks = 0;
      if (r < 0.34 - bias * 0.12) {
        deltaTicks = -1;
      } else if (r > 0.66 - bias * 0.12) {
        deltaTicks = 1;
      } else if (r > 0.94) {
        deltaTicks = st.volatilityTicks;
      } else if (r < 0.06) {
        deltaTicks = -st.volatilityTicks;
      }

      const candidate =
        deltaTicks === 0 ? st.lastPrice : stepPriceByTicks(st.lastPrice, deltaTicks);
      const nextPrice = Math.min(st.limitUpPrice, Math.max(st.limitDownPrice, candidate));
      const lotDelta = Math.max(1, Math.round(1 + this.rng() * Math.max(8, st.baseLotVolume / 600)));

      this.applyTrade(st, nextPrice, lotDelta, now, true);
    }
  }

  private ensureTimer(): void {
    this.clearTimer();
    if (!this.started || !this.simRunning) return;
    const interval = Math.max(150, Math.round(this.baseTickIntervalMs / this.simSpeed));
    this.timer = setInterval(() => {
      this.stepOnce();
    }, interval);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private initSymbolState(symbol: string, customName?: string): InternalSymbolState {
    const known = this.dynamicCatalog.get(symbol) ?? DEFAULT_TWSE_CATALOG[symbol];
    const symHash = hashSymbol(symbol);
    const localRng = createRng(this.seed ^ symHash);

    const rawRef = known
      ? known.referencePrice
      : snapToTick(25 + (symHash % 240) + (localRng() > 0.5 ? 0.5 : 0), 'nearest');
    const referencePrice = snapToTick(rawRef, 'nearest');
    const limits = calculateDailyLimits(referencePrice);
    const name = customName?.trim() || known?.name || `台股 ${symbol}`;
    const volatilityTicks = known?.volatilityTicks ?? 2;
    const baseLotVolume = known?.baseLotVolume ?? 12000;

    // Generate initial intraday 1m candle history
    const now = this.nowFn();
    const minuteMs = 60_000;
    const currentBucket = Math.floor(now / minuteMs) * minuteMs;
    const candles: IntradayCandle[] = [];

    const openGapTicks = Math.round((localRng() - 0.48) * 4);
    let price = Math.min(
      limits.limitUp,
      Math.max(limits.limitDown, stepPriceByTicks(referencePrice, openGapTicks)),
    );
    const openPrice = price;
    let highPrice = price;
    let lowPrice = price;
    let cumValue = 0;
    let cumVolume = 0;

    for (let i = this.initialCandlesCount - 1; i >= 0; i--) {
      const bucketTime = currentBucket - i * minuteMs;
      const cOpen = price;
      let cHigh = price;
      let cLow = price;
      let cVol = 0;
      for (let sub = 0; sub < 3; sub++) {
        const u = localRng();
        const step = u < 0.36 ? -1 : u > 0.62 ? 1 : 0;
        if (step !== 0) {
          price = Math.min(
            limits.limitUp,
            Math.max(limits.limitDown, stepPriceByTicks(price, step)),
          );
        }
        if (price > cHigh) cHigh = price;
        if (price < cLow) cLow = price;
        const lots = Math.max(5, Math.round((baseLotVolume / 180) * (0.4 + localRng() * 1.2)));
        cVol += lots;
        cumVolume += lots;
        cumValue += price * lots;
      }
      if (cHigh > highPrice) highPrice = cHigh;
      if (cLow < lowPrice) lowPrice = cLow;
      const vwap = round2(cumValue / Math.max(1, cumVolume));
      candles.push({
        time: bucketTime,
        open: cOpen,
        high: cHigh,
        low: cLow,
        close: price,
        volume: cVol,
        average: vwap,
      });
    }

    const state: InternalSymbolState = {
      symbol,
      name,
      referencePrice,
      limitUpPrice: limits.limitUp,
      limitDownPrice: limits.limitDown,
      openPrice,
      highPrice,
      lowPrice,
      lastPrice: price,
      cumValue,
      cumVolume,
      volatilityTicks,
      baseLotVolume,
      candles,
      quote: this.buildQuote(
        symbol,
        name,
        referencePrice,
        limits.limitUp,
        limits.limitDown,
        openPrice,
        highPrice,
        lowPrice,
        price,
        round2(cumValue / Math.max(1, cumVolume)),
        cumVolume,
        Math.max(1, Math.round(5 + localRng() * 25)),
        now,
        localRng,
      ),
    };

    this.states.set(symbol, state);
    return state;
  }

  private applyTrade(
    st: InternalSymbolState,
    price: number,
    lotDelta: number,
    now: number,
    emit: boolean,
  ): void {
    st.lastPrice = price;
    if (price > st.highPrice) st.highPrice = price;
    if (price < st.lowPrice) st.lowPrice = price;
    st.cumVolume += lotDelta;
    st.cumValue += price * lotDelta;
    const avgPrice = round2(st.cumValue / Math.max(1, st.cumVolume));

    // Roll 1-minute candle
    const bucket = Math.floor(now / 60_000) * 60_000;
    const lastCandle = st.candles[st.candles.length - 1];
    let updatedCandle: IntradayCandle;
    if (lastCandle && lastCandle.time === bucket) {
      lastCandle.high = Math.max(lastCandle.high, price);
      lastCandle.low = Math.min(lastCandle.low, price);
      lastCandle.close = price;
      lastCandle.volume += lotDelta;
      lastCandle.average = avgPrice;
      updatedCandle = { ...lastCandle };
    } else {
      updatedCandle = {
        time: bucket,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: lotDelta,
        average: avgPrice,
      };
      st.candles.push(updatedCandle);
      if (st.candles.length > 270) {
        st.candles.shift();
      }
    }

    st.quote = this.buildQuote(
      st.symbol,
      st.name,
      st.referencePrice,
      st.limitUpPrice,
      st.limitDownPrice,
      st.openPrice,
      st.highPrice,
      st.lowPrice,
      st.lastPrice,
      avgPrice,
      st.cumVolume,
      lotDelta,
      now,
      this.rng,
    );

    if (emit) {
      this.emitQuote(st.quote);
      this.emitCandle(st.symbol, updatedCandle);
    }
  }

  private buildQuote(
    symbol: string,
    name: string,
    referencePrice: number,
    limitUpPrice: number,
    limitDownPrice: number,
    openPrice: number,
    highPrice: number,
    lowPrice: number,
    lastPrice: number,
    avgPrice: number,
    volume: number,
    lastSize: number,
    timestamp: number,
    rng: () => number,
  ): QuoteSnapshot {
    const change = round2(lastPrice - referencePrice);
    const changePercent =
      referencePrice > 0 ? round2((change / referencePrice) * 100) : 0;
    const isLimitUp = lastPrice >= limitUpPrice;
    const isLimitDown = lastPrice <= limitDownPrice;

    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];

    // Realistic TWSE 1-tick spread: best bid sits at lastPrice (unless limit-down),
    // best ask sits 1 tick above (or at limit-down when locked limit-down).
    for (let i = 0; i < 5; i++) {
      const bidPrice = isLimitDown
        ? -1
        : stepPriceByTicks(lastPrice, -i);
      if (bidPrice >= limitDownPrice && bidPrice <= limitUpPrice) {
        bids.push({
          price: bidPrice,
          size: Math.max(1, Math.round(12 + rng() * 140 * (1.2 - i * 0.15))),
        });
      }
      const askPrice = isLimitUp
        ? -1
        : stepPriceByTicks(lastPrice, isLimitDown ? i : i + 1);
      if (askPrice >= limitDownPrice && askPrice <= limitUpPrice) {
        asks.push({
          price: askPrice,
          size: Math.max(1, Math.round(12 + rng() * 140 * (1.2 - i * 0.15))),
        });
      }
    }

    const totalBidVolume = bids.reduce((acc, b) => acc + b.size, 0);
    const totalAskVolume = asks.reduce((acc, a) => acc + a.size, 0);

    return {
      symbol,
      name,
      referencePrice,
      limitUpPrice,
      limitDownPrice,
      openPrice,
      highPrice,
      lowPrice,
      lastPrice,
      closePrice: lastPrice,
      avgPrice,
      change,
      changePercent,
      volume,
      lastSize,
      bids,
      asks,
      totalBidVolume,
      totalAskVolume,
      isTrial: false,
      isLimitUp,
      isLimitDown,
      isHalted: false,
      canDayTrade: true,
      source: 'demo',
      timestamp,
    };
  }

  private emitQuote(quote: QuoteSnapshot): void {
    for (const listener of this.quoteListeners) {
      listener(quote);
    }
  }

  private emitCandle(symbol: string, candle: IntradayCandle): void {
    for (const listener of this.candleListeners) {
      listener(symbol, candle);
    }
  }

  private emitStatus(): void {
    const status: ProviderStatusEvent = {
      mode: 'demo',
      wsConnected: this.started,
      fugleStatus: this.getFugleStatus(),
    };
    for (const listener of this.statusListeners) {
      listener(status);
    }
  }
}
