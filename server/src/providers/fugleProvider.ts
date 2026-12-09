import WebSocket from 'ws';
import {
  calculateDailyLimits,
  getTaipeiTimeParts,
  type FugleStatus,
  type IntradayCandle,
  type OrderBookLevel,
  type QuoteSnapshot,
} from '@twse/shared';
import type {
  CandleListener,
  MarketDataProvider,
  ProviderStatusEvent,
  QuoteListener,
  StatusListener,
} from './types.js';
import { getKnownStockName } from './simulatedProvider.js';

export const DEFAULT_FUGLE_REST_BASE_URL = 'https://api.fugle.tw/marketdata/v1.0/stock';
export const DEFAULT_FUGLE_WS_URL = 'wss://api.fugle.tw/marketdata/v1.0/stock/streaming';
export const DEFAULT_MAX_WS_SLOTS = 5;
export const DEFAULT_POLL_INTERVAL_MS = 5_000;
export const DEFAULT_BACKOFF_BASE_MS = 1_000;
export const DEFAULT_BACKOFF_MAX_MS = 60_000;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 60_000;
const WS_OPEN = 1;

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  on(event: 'open', listener: () => void): unknown;
  on(event: 'message', listener: (data: unknown) => void): unknown;
  on(event: 'close', listener: (code: number, reason: Buffer | string) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'ping', listener: (data: Buffer) => void): unknown;
  removeAllListeners?(): unknown;
}

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface FugleProviderOptions {
  apiKey?: string;
  fetchImpl?: FetchLike;
  wsFactory?: (url: string) => WebSocketLike;
  restBaseUrl?: string;
  wsUrl?: string;
  maxWsSlots?: number;
  pollIntervalMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  backoffJitterRatio?: number;
  heartbeatTimeoutMs?: number;
  nowFn?: () => number;
  randomFn?: () => number;
}

export interface FugleTickerMeta {
  symbol: string;
  name: string;
  referencePrice?: number;
  previousClose?: number;
  limitUpPrice?: number;
  limitDownPrice?: number;
  canDayTrade?: boolean;
  canBuyDayTrade?: boolean;
  isAttention?: boolean;
  isDisposition?: boolean;
  securityStatus?: string;
  boardLot?: number;
}

interface RawBookLevel {
  price?: number;
  size?: number;
}

interface RawFugleQuote {
  symbol?: string;
  name?: string;
  referencePrice?: number;
  previousClose?: number;
  limitUpPrice?: number;
  limitDownPrice?: number;
  openPrice?: number | null;
  highPrice?: number | null;
  lowPrice?: number | null;
  lastPrice?: number;
  closePrice?: number | null;
  avgPrice?: number;
  change?: number;
  changePercent?: number;
  total?: {
    tradeVolume?: number;
    tradeValue?: number;
    transaction?: number;
    time?: number;
  };
  lastTrade?: {
    price?: number;
    size?: number;
    time?: number;
  };
  lastTrial?: {
    price?: number;
    size?: number;
    time?: number;
  };
  bids?: RawBookLevel[];
  asks?: RawBookLevel[];
  isTrial?: boolean;
  isLimitUpPrice?: boolean;
  isLimitDownPrice?: boolean;
  isLimitUpBid?: boolean;
  isLimitDownAsk?: boolean;
  isHalted?: boolean;
  isDelayedOpen?: boolean;
  isDelayedClose?: boolean;
  canDayTrade?: boolean;
  lastUpdated?: number;
  time?: number;
}

interface RawFugleCandle {
  date?: string;
  time?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
  average?: number;
}

function toFiniteNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

/**
 * Convert Fugle timestamp (often microseconds, e.g. 1.7e15, or seconds/ms) into Unix milliseconds.
 */
export function normalizeFugleTimestamp(raw: unknown, fallbackMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    if (raw >= 1e14) return Math.floor(raw / 1000); // microseconds -> ms
    if (raw >= 1e11) return Math.floor(raw); // already ms
    return Math.floor(raw * 1000); // seconds -> ms
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function normalizeBookLevels(raw: RawBookLevel[] | undefined): OrderBookLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: OrderBookLevel[] = [];
  for (const item of raw.slice(0, 5)) {
    const price = toFiniteNumber(item?.price);
    const size = toFiniteNumber(item?.size);
    if (price === null || size === null || size < 0) continue;
    levels.push({
      price,
      size,
      ...(price === 0 ? { isMarketOrder: true } : {}),
    });
  }
  return levels;
}

export function normalizeFugleQuote(
  raw: RawFugleQuote,
  meta: FugleTickerMeta | undefined,
  fallbackNowMs: number,
  prevQuote?: QuoteSnapshot,
): QuoteSnapshot | null {
  const symbol = (raw.symbol ?? meta?.symbol ?? prevQuote?.symbol ?? '').trim().toUpperCase();
  if (!symbol) return null;

  const name = raw.name ?? meta?.name ?? prevQuote?.name ?? getKnownStockName(symbol);
  const referencePrice =
    toFiniteNumber(raw.referencePrice) ??
    toFiniteNumber(raw.previousClose) ??
    toFiniteNumber(meta?.referencePrice) ??
    toFiniteNumber(meta?.previousClose) ??
    prevQuote?.referencePrice ??
    0;

  const computedLimits =
    referencePrice > 0 ? calculateDailyLimits(referencePrice) : { limitUp: 0, limitDown: 0 };

  const limitUpPrice =
    toFiniteNumber(raw.limitUpPrice) ??
    toFiniteNumber(meta?.limitUpPrice) ??
    prevQuote?.limitUpPrice ??
    computedLimits.limitUp;
  const limitDownPrice =
    toFiniteNumber(raw.limitDownPrice) ??
    toFiniteNumber(meta?.limitDownPrice) ??
    prevQuote?.limitDownPrice ??
    computedLimits.limitDown;

  // Omitted booleans in Fugle mean false!
  const isTrial = Boolean(raw.isTrial);
  const lastPrice =
    (isTrial ? toFiniteNumber(raw.lastTrial?.price) : null) ??
    toFiniteNumber(raw.lastPrice) ??
    toFiniteNumber(raw.lastTrade?.price) ??
    toFiniteNumber(raw.closePrice) ??
    prevQuote?.lastPrice ??
    referencePrice;

  if (!Number.isFinite(lastPrice) || lastPrice <= 0) return null;

  const openPrice = toFiniteNumber(raw.openPrice) ?? prevQuote?.openPrice ?? null;
  const highPrice = toFiniteNumber(raw.highPrice) ?? prevQuote?.highPrice ?? null;
  const lowPrice = toFiniteNumber(raw.lowPrice) ?? prevQuote?.lowPrice ?? null;
  const closePrice = toFiniteNumber(raw.closePrice) ?? lastPrice;
  const avgPrice = toFiniteNumber(raw.avgPrice) ?? prevQuote?.avgPrice ?? lastPrice;

  const change =
    toFiniteNumber(raw.change) ??
    (referencePrice > 0 ? Math.round((lastPrice - referencePrice) * 100) / 100 : 0);
  const changePercent =
    toFiniteNumber(raw.changePercent) ??
    (referencePrice > 0 ? Math.round(((lastPrice - referencePrice) / referencePrice) * 10000) / 100 : 0);

  const volume =
    toFiniteNumber(raw.total?.tradeVolume) ??
    prevQuote?.volume ??
    0;
  const lastSize =
    (isTrial ? toFiniteNumber(raw.lastTrial?.size) : null) ??
    toFiniteNumber(raw.lastTrade?.size) ??
    prevQuote?.lastSize ??
    0;

  const bids = Array.isArray(raw.bids) ? normalizeBookLevels(raw.bids) : (prevQuote?.bids ?? []);
  const asks = Array.isArray(raw.asks) ? normalizeBookLevels(raw.asks) : (prevQuote?.asks ?? []);
  const totalBidVolume = bids.reduce((acc, b) => acc + b.size, 0);
  const totalAskVolume = asks.reduce((acc, a) => acc + a.size, 0);

  const isLimitUp =
    Boolean(raw.isLimitUpPrice) ||
    Boolean(raw.isLimitUpBid) ||
    (limitUpPrice > 0 && lastPrice >= limitUpPrice);
  const isLimitDown =
    Boolean(raw.isLimitDownPrice) ||
    Boolean(raw.isLimitDownAsk) ||
    (limitDownPrice > 0 && lastPrice <= limitDownPrice);
  const isHalted = Boolean(raw.isHalted);
  const canDayTrade =
    raw.canDayTrade ?? meta?.canDayTrade ?? meta?.canBuyDayTrade ?? prevQuote?.canDayTrade ?? true;

  const timestamp = normalizeFugleTimestamp(
    raw.lastUpdated ?? raw.lastTrade?.time ?? raw.lastTrial?.time ?? raw.total?.time ?? raw.time,
    fallbackNowMs,
  );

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
    closePrice,
    avgPrice,
    change,
    changePercent,
    volume,
    lastSize,
    bids,
    asks,
    totalBidVolume,
    totalAskVolume,
    isTrial,
    isLimitUp,
    isLimitDown,
    isHalted,
    canDayTrade,
    source: 'live',
    timestamp,
  };
}

export function normalizeFugleCandles(rawList: RawFugleCandle[] | undefined, fallbackNowMs: number): IntradayCandle[] {
  if (!Array.isArray(rawList)) return [];
  const candles: IntradayCandle[] = [];
  for (const item of rawList) {
    const open = toFiniteNumber(item?.open);
    const high = toFiniteNumber(item?.high);
    const low = toFiniteNumber(item?.low);
    const close = toFiniteNumber(item?.close);
    if (open === null || high === null || low === null || close === null) continue;
    const volume = toFiniteNumber(item?.volume) ?? 0;
    const average = toFiniteNumber(item?.average) ?? close;
    const time = normalizeFugleTimestamp(item?.time ?? item?.date, fallbackNowMs);
    candles.push({ time, open, high, low, close, volume, average });
  }
  candles.sort((a, b) => a.time - b.time);
  return candles;
}

export class FugleLiveProvider implements MarketDataProvider {
  readonly mode = 'live' as const;

  #apiKey = '';
  private readonly fetchImpl: FetchLike;
  private readonly wsFactory: (url: string) => WebSocketLike;
  private readonly restBaseUrl: string;
  private readonly wsUrl: string;
  private readonly maxWsSlots: number;
  private readonly pollIntervalMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly backoffJitterRatio: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  private running = false;
  private ws: WebSocketLike | null = null;
  private wsAuthenticated = false;
  private authFailed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastWsActivityAt = 0;

  private rateLimitRemaining: number | null = null;
  private rateLimitedUntil = 0;
  private lastError: string | null = null;

  private symbolOrder: string[] = [];
  private wsSubIds = new Map<string, string>(); // symbol -> Fugle subscription id
  private pendingWsSymbols = new Set<string>();
  private tickerCache = new Map<string, { taipeiDate: string; meta: FugleTickerMeta }>();
  private quotes = new Map<string, QuoteSnapshot>();
  private candles = new Map<string, IntradayCandle[]>();

  private quoteListeners = new Set<QuoteListener>();
  private candleListeners = new Set<CandleListener>();
  private statusListeners = new Set<StatusListener>();

  constructor(options: FugleProviderOptions = {}) {
    this.#apiKey = (options.apiKey ?? '').trim();
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.wsFactory =
      options.wsFactory ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.restBaseUrl = (options.restBaseUrl ?? DEFAULT_FUGLE_REST_BASE_URL).replace(/\/+$/, '');
    this.wsUrl = options.wsUrl ?? DEFAULT_FUGLE_WS_URL;
    this.maxWsSlots = options.maxWsSlots ?? DEFAULT_MAX_WS_SLOTS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.backoffMaxMs = options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS;
    this.backoffJitterRatio = options.backoffJitterRatio ?? 0.25;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.randomFn = options.randomFn ?? (() => Math.random());
  }

  hasApiKey(): boolean {
    return this.#apiKey.length > 0;
  }

  async setApiKey(apiKey: string): Promise<void> {
    const next = apiKey.trim();
    const changed = next !== this.#apiKey;
    this.#apiKey = next;
    this.authFailed = false;
    this.rateLimitedUntil = 0;
    this.lastError = null;

    if (!this.running) {
      this.emitStatus();
      return;
    }

    if (!this.#apiKey) {
      this.teardownWs();
      this.stopPoller();
      this.lastError = '尚未設定 Fugle API Key';
      this.emitStatus();
      return;
    }

    if (changed || !this.wsAuthenticated) {
      this.teardownWs();
      this.reconnectAttempts = 0;
      this.connectWs();
      this.ensurePoller();
      await this.bootstrapSnapshots();
    }
    this.emitStatus();
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.reconnectAttempts = 0;

    if (!this.#apiKey) {
      this.lastError = '尚未設定 Fugle API Key，請於設定中輸入';
      this.emitStatus();
      return;
    }

    this.connectWs();
    this.ensurePoller();
    void this.bootstrapSnapshots();
    this.emitStatus();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.teardownWs();
    this.stopPoller();
    this.emitStatus();
  }

  isRunning(): boolean {
    return this.running;
  }

  isConnected(): boolean {
    return this.running && this.wsAuthenticated && this.ws?.readyState === WS_OPEN;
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
    for (const sym of Array.from(this.quotes.keys())) {
      if (!seen.has(sym)) {
        this.quotes.delete(sym);
        this.candles.delete(sym);
      }
    }
    this.reconcileWsSubscriptions();
    if (this.running && this.#apiKey && !this.authFailed) {
      void this.bootstrapSnapshots();
    }
    this.emitStatus();
  }

  async addSymbol(symbol: string): Promise<void> {
    const sym = symbol.trim().toUpperCase();
    if (!sym || this.symbolOrder.includes(sym)) return;
    this.symbolOrder.push(sym);
    this.reconcileWsSubscriptions();
    if (this.running && this.#apiKey && !this.authFailed) {
      void this.getIntradayQuote(sym);
    }
    this.emitStatus();
  }

  async removeSymbol(symbol: string): Promise<void> {
    const sym = symbol.trim().toUpperCase();
    this.symbolOrder = this.symbolOrder.filter((s) => s !== sym);
    this.quotes.delete(sym);
    this.candles.delete(sym);
    this.reconcileWsSubscriptions();
    this.emitStatus();
  }

  getSymbols(): string[] {
    return [...this.symbolOrder];
  }

  getQuotes(): Record<string, QuoteSnapshot> {
    const out: Record<string, QuoteSnapshot> = {};
    for (const sym of this.symbolOrder) {
      const q = this.quotes.get(sym);
      if (q) out[sym] = q;
    }
    return out;
  }

  getQuote(symbol: string): QuoteSnapshot | undefined {
    return this.quotes.get(symbol.trim().toUpperCase());
  }

  getCandles(symbol: string): IntradayCandle[] {
    return [...(this.candles.get(symbol.trim().toUpperCase()) ?? [])];
  }

  getAllCandles(): Record<string, IntradayCandle[]> {
    const out: Record<string, IntradayCandle[]> = {};
    for (const sym of this.symbolOrder) {
      const list = this.candles.get(sym);
      if (list) out[sym] = [...list];
    }
    return out;
  }

  getFugleStatus(): FugleStatus {
    return {
      configured: this.#apiKey.length > 0,
      wsSlotsUsed: this.wsSubIds.size,
      wsSlotsMax: this.maxWsSlots,
      rateLimitRemaining: this.rateLimitRemaining,
      lastError: this.lastError,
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

  // ---- REST API Methods ----

  async getIntradayTicker(symbol: string): Promise<FugleTickerMeta | null> {
    const sym = symbol.trim().toUpperCase();
    const today = getTaipeiTimeParts(this.nowFn()).taipeiDateStr;
    const cached = this.tickerCache.get(sym);
    if (cached && cached.taipeiDate === today) {
      return cached.meta;
    }
    const data = await this.restGet<FugleTickerMeta>(`/intraday/ticker/${encodeURIComponent(sym)}`);
    if (!data) return null;
    const meta: FugleTickerMeta = { ...data, symbol: sym };
    this.tickerCache.set(sym, { taipeiDate: today, meta });
    return meta;
  }

  async getIntradayQuote(symbol: string): Promise<QuoteSnapshot | null> {
    const sym = symbol.trim().toUpperCase();
    const cachedMeta = this.tickerCache.get(sym)?.meta ?? (await this.getIntradayTicker(sym)) ?? undefined;
    const raw = await this.restGet<RawFugleQuote>(`/intraday/quote/${encodeURIComponent(sym)}`);
    if (!raw) return null;
    const quote = normalizeFugleQuote(raw, cachedMeta, this.nowFn(), this.quotes.get(sym));
    if (!quote) return null;
    this.ingestQuote(quote);
    return quote;
  }

  async fetchCandles(symbol: string, timeframe = '1'): Promise<IntradayCandle[]> {
    const sym = symbol.trim().toUpperCase();
    const raw = await this.restGet<{ data?: RawFugleCandle[] }>(
      `/intraday/candles/${encodeURIComponent(sym)}`,
      { timeframe, sort: 'asc' },
    );
    if (!raw) return this.getCandles(sym);
    const list = normalizeFugleCandles(raw.data, this.nowFn());
    if (timeframe === '1') {
      this.candles.set(sym, list);
    }
    return list;
  }

  async listIntradayTickers(params?: {
    type?: string;
    exchange?: string;
    market?: string;
  }): Promise<Array<{ symbol: string; name: string }>> {
    const raw = await this.restGet<{ data?: Array<{ symbol: string; name: string }> }>(
      '/intraday/tickers',
      {
        type: params?.type ?? 'EQUITY',
        exchange: params?.exchange,
        market: params?.market,
      },
    );
    return Array.isArray(raw?.data) ? raw.data : [];
  }

  private async restGet<T>(
    path: string,
    query?: Record<string, string | number | boolean | undefined>,
  ): Promise<T | null> {
    if (!this.#apiKey) {
      this.lastError = '尚未設定 Fugle API Key';
      this.emitStatus();
      return null;
    }
    if (this.authFailed) return null;
    if (this.nowFn() < this.rateLimitedUntil) return null;

    let url = `${this.restBaseUrl}${path}`;
    if (query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) qs.set(k, String(v));
      }
      const str = qs.toString();
      if (str) url += `?${str}`;
    }

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          'X-API-KEY': this.#apiKey,
          Accept: 'application/json',
        },
      });

      this.updateRateLimitHeaders(res);

      if (res.ok) {
        if (this.lastError && !this.authFailed) {
          this.lastError = null;
          this.emitStatus();
        }
        return (await res.json()) as T;
      }

      if (res.status === 401) {
        this.authFailed = true;
        this.lastError = 'Fugle API 認證失敗 (HTTP 401)：請確認 API Key 是否正確';
        this.teardownWs();
        this.stopPoller();
        this.emitStatus();
        return null;
      }
      if (res.status === 403) {
        this.lastError = 'Fugle API 權限不足 (HTTP 403)：目前方案無法存取此端點';
        this.emitStatus();
        return null;
      }
      if (res.status === 404) {
        this.lastError = `Fugle API 查無資料 (HTTP 404)：${path}`;
        this.emitStatus();
        return null;
      }
      if (res.status === 429) {
        const retryHeader = res.headers?.get?.('retry-after');
        let delaySec = 60;
        if (retryHeader) {
          const parsed = Number.parseInt(retryHeader, 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            delaySec = parsed;
          } else {
            const retryDate = Date.parse(retryHeader);
            if (Number.isFinite(retryDate)) {
              delaySec = Math.max(1, Math.ceil((retryDate - this.nowFn()) / 1000));
            }
          }
        }
        this.rateLimitedUntil = this.nowFn() + delaySec * 1000;
        this.lastError = `Fugle API 請求過於頻繁 (HTTP 429)：已暫停輪詢 ${delaySec} 秒`;
        this.emitStatus();
        return null;
      }

      this.lastError = this.#sanitize(`Fugle REST 錯誤 (HTTP ${res.status})`);
      this.emitStatus();
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = this.#sanitize(`Fugle 連線錯誤：${msg}`);
      this.emitStatus();
      return null;
    }
  }

  private updateRateLimitHeaders(res: Response): void {
    const remainingRaw = res.headers?.get?.('x-ratelimit-remaining');
    if (remainingRaw !== null && remainingRaw !== undefined) {
      const parsed = Number.parseInt(remainingRaw, 10);
      if (Number.isFinite(parsed)) {
        const changed = this.rateLimitRemaining !== parsed;
        this.rateLimitRemaining = parsed;
        if (changed) this.emitStatus();
      }
    }
  }

  // ---- WebSocket Lifecycle ----

  private connectWs(): void {
    if (!this.running || !this.#apiKey || this.authFailed) return;
    this.teardownWs();

    let ws: WebSocketLike;
    try {
      ws = this.wsFactory(this.wsUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = this.#sanitize(`Fugle WS 建立失敗：${msg}`);
      this.scheduleReconnect();
      this.emitStatus();
      return;
    }

    this.ws = ws;
    this.wsAuthenticated = false;
    this.lastWsActivityAt = this.nowFn();

    ws.on('open', () => {
      this.lastWsActivityAt = this.nowFn();
      try {
        ws.send(JSON.stringify({ event: 'auth', data: { apikey: this.#apiKey } }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = this.#sanitize(`Fugle WS 認證送出失敗：${msg}`);
        this.emitStatus();
      }
    });

    ws.on('message', (rawData) => {
      this.lastWsActivityAt = this.nowFn();
      this.handleWsMessage(rawData);
    });

    ws.on('error', (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = this.#sanitize(`Fugle WS 錯誤：${msg}`);
      this.emitStatus();
    });

    ws.on('close', (code) => {
      this.wsAuthenticated = false;
      this.wsSubIds.clear();
      this.pendingWsSymbols.clear();
      if (this.ws === ws) {
        this.ws = null;
      }
      if (code === 1000 && this.authFailed) {
        // Do not reconnect after explicit auth failure
        this.emitStatus();
        return;
      }
      if (this.running && this.#apiKey && !this.authFailed) {
        this.scheduleReconnect();
      }
      this.emitStatus();
    });

    this.startHeartbeatMonitor();
  }

  private handleWsMessage(rawData: unknown): void {
    let text: string;
    if (typeof rawData === 'string') {
      text = rawData;
    } else if (Buffer.isBuffer(rawData)) {
      text = rawData.toString('utf8');
    } else {
      text = String(rawData);
    }

    let msg: { event?: string; channel?: string; id?: string; data?: Record<string, unknown> };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }

    if (msg.event === 'authenticated') {
      this.wsAuthenticated = true;
      this.reconnectAttempts = 0;
      this.lastError = null;
      this.reconcileWsSubscriptions();
      this.emitStatus();
      return;
    }

    if (msg.event === 'error') {
      const errMsg = String(msg.data?.['message'] ?? 'Fugle WS 錯誤');
      this.lastError = this.#sanitize(errMsg);
      if (/auth|apikey|unauthoriz|invalid key|401/i.test(errMsg)) {
        this.authFailed = true;
        this.teardownWs();
        this.stopPoller();
      }
      this.emitStatus();
      return;
    }

    if (msg.event === 'subscribed') {
      const sym = String(msg.data?.['symbol'] ?? '').trim().toUpperCase();
      const subId = String(msg.data?.['id'] ?? msg.id ?? sym);
      if (sym) {
        this.pendingWsSymbols.delete(sym);
        this.wsSubIds.set(sym, subId);
        this.emitStatus();
      }
      return;
    }

    if (msg.event === 'unsubscribed') {
      const sym = String(msg.data?.['symbol'] ?? '').trim().toUpperCase();
      if (sym) {
        this.wsSubIds.delete(sym);
        this.emitStatus();
      }
      return;
    }

    if (msg.event === 'heartbeat' || msg.event === 'pong') {
      return;
    }

    if ((msg.event === 'snapshot' || msg.event === 'data') && msg.data) {
      const rawQuote = msg.data as unknown as RawFugleQuote;
      const sym = String(rawQuote.symbol ?? '').trim().toUpperCase();
      if (!sym) return;
      const meta = this.tickerCache.get(sym)?.meta;
      const normalized = normalizeFugleQuote(rawQuote, meta, this.nowFn(), this.quotes.get(sym));
      if (normalized) {
        this.ingestQuote(normalized);
      }
    }
  }

  private reconcileWsSubscriptions(): void {
    if (!this.ws || !this.wsAuthenticated || this.ws.readyState !== WS_OPEN) return;

    const targetWsSymbols = new Set(this.symbolOrder.slice(0, this.maxWsSlots));

    // Unsubscribe removed or demoted symbols first to free slots
    for (const [sym, subId] of Array.from(this.wsSubIds.entries())) {
      if (!targetWsSymbols.has(sym)) {
        try {
          this.ws.send(JSON.stringify({ event: 'unsubscribe', data: { id: subId } }));
        } catch {
          // ignore send errors during teardown
        }
        this.wsSubIds.delete(sym);
      }
    }

    // Subscribe up to maxWsSlots on `aggregates` channel
    for (const sym of targetWsSymbols) {
      if (this.wsSubIds.has(sym) || this.pendingWsSymbols.has(sym)) continue;
      if (this.wsSubIds.size + this.pendingWsSymbols.size >= this.maxWsSlots) break;
      this.pendingWsSymbols.add(sym);
      try {
        this.ws.send(
          JSON.stringify({
            event: 'subscribe',
            data: { channel: 'aggregates', symbol: sym },
          }),
        );
      } catch {
        this.pendingWsSymbols.delete(sym);
      }
    }
  }

  private async bootstrapSnapshots(): Promise<void> {
    for (const sym of this.symbolOrder) {
      if (!this.running || this.authFailed || !this.#apiKey) break;
      await this.getIntradayQuote(sym);
    }
  }

  private ensurePoller(): void {
    this.stopPoller();
    if (!this.running || !this.#apiKey || this.authFailed) return;
    this.pollTimer = setInterval(() => {
      void this.pollOverflowSymbols();
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  private stopPoller(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async pollOverflowSymbols(): Promise<void> {
    if (!this.running || !this.#apiKey || this.authFailed) return;
    if (this.nowFn() < this.rateLimitedUntil) return;

    // Poll symbols beyond WS slot budget (or all symbols if WS is temporarily disconnected)
    const toPoll = this.wsAuthenticated
      ? this.symbolOrder.slice(this.maxWsSlots)
      : this.symbolOrder;
    for (const sym of toPoll) {
      if (!this.running || this.authFailed || this.nowFn() < this.rateLimitedUntil) break;
      await this.getIntradayQuote(sym);
    }
  }

  private startHeartbeatMonitor(): void {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || !this.running) return;
      if (this.nowFn() - this.lastWsActivityAt > this.heartbeatTimeoutMs) {
        this.teardownWs();
        this.scheduleReconnect();
        this.emitStatus();
      }
    }, Math.min(15_000, Math.max(1_000, Math.floor(this.heartbeatTimeoutMs / 2))));
    this.heartbeatTimer.unref?.();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null || !this.running || this.authFailed || !this.#apiKey) return;
    const exp = Math.min(this.backoffMaxMs, this.backoffBaseMs * 2 ** this.reconnectAttempts);
    const jitter = Math.round(exp * this.backoffJitterRatio * this.randomFn());
    const delay = exp + jitter;
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWs();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private teardownWs(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.removeAllListeners?.();
        // Keep a no-op error listener so ws never throws an uncaught 'error'
        // event if closed while still CONNECTING or mid-handshake.
        socket.on('error', () => {});
        if (socket.readyState === 0 && typeof socket.terminate === 'function') {
          socket.terminate();
        } else if (socket.readyState === 0 || socket.readyState === 1) {
          socket.close(1000, 'client shutdown');
        }
      } catch {
        // ignore
      }
    }
    this.wsAuthenticated = false;
    this.wsSubIds.clear();
    this.pendingWsSymbols.clear();
  }

  private ingestQuote(quote: QuoteSnapshot): void {
    this.quotes.set(quote.symbol, quote);

    // Roll into local 1m candle buffer
    const bucket = Math.floor(quote.timestamp / 60_000) * 60_000;
    const list = this.candles.get(quote.symbol) ?? [];
    const last = list[list.length - 1];
    let updatedCandle: IntradayCandle;
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, quote.lastPrice);
      last.low = Math.min(last.low, quote.lastPrice);
      last.close = quote.lastPrice;
      last.volume += quote.lastSize;
      last.average = quote.avgPrice;
      updatedCandle = { ...last };
    } else {
      updatedCandle = {
        time: bucket,
        open: quote.lastPrice,
        high: quote.lastPrice,
        low: quote.lastPrice,
        close: quote.lastPrice,
        volume: quote.lastSize,
        average: quote.avgPrice,
      };
      list.push(updatedCandle);
      if (list.length > 270) list.shift();
      this.candles.set(quote.symbol, list);
    }

    for (const listener of this.quoteListeners) {
      listener(quote);
    }
    for (const listener of this.candleListeners) {
      listener(quote.symbol, updatedCandle);
    }
  }

  private emitStatus(): void {
    const evt: ProviderStatusEvent = {
      mode: 'live',
      wsConnected: this.isConnected(),
      fugleStatus: this.getFugleStatus(),
    };
    for (const listener of this.statusListeners) {
      listener(evt);
    }
  }

  #sanitize(msg: string): string {
    if (!this.#apiKey) return msg;
    return msg.split(this.#apiKey).join('[REDACTED]');
  }
}
