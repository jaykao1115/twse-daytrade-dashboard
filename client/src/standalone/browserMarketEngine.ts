import {
  DEFAULT_FEE_DISCOUNT,
  DEFAULT_V6_GUARDRAILS,
  calculateDailyLimits,
  detectAlertTransitions,
  isValidPulseSnapshot,
  isValidTwseSymbol,
  normalizeTwseSymbol,
  parsePremarketWatchlist,
  snapToTick,
  stepPriceByTicks,
  type AlertEvent,
  type AppConfigResponse,
  type CreateTargetRequest,
  type DataSourceMode,
  type FugleStatus,
  type ImportWatchlistResponse,
  type IntradayCandle,
  type OrderBookLevel,
  type PulseSyncMeta,
  type PulseWatchlistSnapshot,
  type QuoteSnapshot,
  type SimControlRequest,
  type SimSpeed,
  type TargetPriceRule,
  type UpdateConfigRequest,
  type UpdateTargetRequest,
  type V6Guardrails,
  type WatchlistCategory,
  type WatchlistItem,
} from '@twse/shared';

const STORAGE_KEY = 'twse-daytrade-pages-v1';
const FUGLE_WS_URL = 'wss://api.fugle.tw/marketdata/v1.0/stock/streaming';
const MAX_WS_SLOTS = 5;

const STOCK_CATALOG: Readonly<Record<string, { name: string; ref: number; vol: number }>> = {
  '2330': { name: '台積電', ref: 1050, vol: 18500 },
  '2317': { name: '鴻海', ref: 198.5, vol: 42000 },
  '2454': { name: '聯發科', ref: 1320, vol: 5400 },
  '2603': { name: '長榮', ref: 218.5, vol: 26500 },
  '2382': { name: '廣達', ref: 286, vol: 21000 },
  '3231': { name: '緯創', ref: 112.5, vol: 35000 },
  '2303': { name: '聯電', ref: 46.8, vol: 48000 },
  '3017': { name: '奇鋐', ref: 642, vol: 9200 },
  '2609': { name: '陽明', ref: 72.5, vol: 31000 },
  '2615': { name: '萬海', ref: 88.6, vol: 19000 },
  '2881': { name: '富邦金', ref: 91.2, vol: 22000 },
  '2882': { name: '國泰金', ref: 68.4, vol: 24000 },
  '2308': { name: '台達電', ref: 395, vol: 8500 },
  '3008': { name: '大立光', ref: 2560, vol: 750 },
  '2376': { name: '技嘉', ref: 274, vol: 11200 },
  '2356': { name: '英業達', ref: 49.5, vol: 29000 },
  '3661': { name: '世芯-KY', ref: 2420, vol: 1400 },
  '0050': { name: '元大台灣50', ref: 192.4, vol: 15000 },
};

const DEFAULT_SYMBOLS = ['2330', '2317', '2454', '2603', '2382', '3231', '2303', '3017'];

interface PersistedBrowserData {
  watchlist: WatchlistItem[];
  targets: TargetPriceRule[];
  alerts: AlertEvent[];
  feeDiscount: number;
  v6Guardrails: V6Guardrails;
  mode?: DataSourceMode;
  fugleKey?: string;
  pulseSyncedDate?: string | null;
  pulseSyncedAt?: number | null;
}

export interface BrowserEngineSnapshot {
  connected: boolean;
  mode: DataSourceMode;
  config: AppConfigResponse;
  fugleStatus: FugleStatus;
  simRunning: boolean;
  simSpeed: SimSpeed;
  watchlist: WatchlistItem[];
  quotes: Record<string, QuoteSnapshot>;
  candles: Record<string, IntradayCandle[]>;
  targets: TargetPriceRule[];
  alerts: AlertEvent[];
  pulseMeta: PulseSyncMeta;
}

function maskKey(k: string): string | null {
  const t = k.trim();
  if (!t) return null;
  return t.length < 8 ? '****' : `${t.slice(0, 4)}****${t.slice(-4)}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getStockName(sym: string): string {
  return STOCK_CATALOG[sym]?.name ?? `台股 ${sym}`;
}

function normalizeTs(raw: unknown, fallbackMs: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    if (raw >= 1e14) return Math.floor(raw / 1000);
    if (raw >= 1e11) return Math.floor(raw);
    return Math.floor(raw * 1000);
  }
  return fallbackMs;
}

function normalizeBook(raw: unknown): OrderBookLevel[] {
  if (!Array.isArray(raw)) return [];
  const out: OrderBookLevel[] = [];
  for (const lvl of raw.slice(0, 5)) {
    if (!lvl || typeof lvl !== 'object') continue;
    const rec = lvl as { price?: unknown; size?: unknown };
    const price = Number(rec.price);
    const size = Number(rec.size);
    if (!Number.isFinite(price) || !Number.isFinite(size) || size < 0) continue;
    out.push({ price, size, ...(price === 0 ? { isMarketOrder: true } : {}) });
  }
  return out;
}

export class BrowserMarketEngine {
  private mode: DataSourceMode = 'demo';
  private fugleKey = ''; // Persisted in browser localStorage only in GitHub Pages static mode
  private simRunning = true;
  private simSpeed: SimSpeed = 1;
  private feeDiscount = DEFAULT_FEE_DISCOUNT;
  private v6Guardrails: V6Guardrails = { ...DEFAULT_V6_GUARDRAILS };

  private watchlist: WatchlistItem[] = [];
  private targets: TargetPriceRule[] = [];
  private alerts: AlertEvent[] = [];
  private quotes: Record<string, QuoteSnapshot> = {};
  private candles: Record<string, IntradayCandle[]> = {};
  private cumValueBySym: Record<string, number> = {};

  private prevMetByRuleId: Record<string, boolean> = {};
  private lastAlertAtByRuleId: Record<string, number> = {};

  private pulseCatalog: Record<string, { name: string; ref: number; vol: number }> = {};
  private pulseSyncedDate: string | null = null;
  private pulseSyncedAt: number | null = null;
  private pulseSource: string | null = null;
  private pulseFetchController: AbortController | null = null;
  private stopped = false;

  private simTimer: number | null = null;
  private fugleWs: WebSocket | null = null;
  private fugleAuthenticated = false;
  private fugleAuthFailed = false;
  private fugleReconnectTimer: number | null = null;
  private fugleReconnectAttempts = 0;
  private fugleSubIds = new Map<string, string>();
  private fuglePendingSubs = new Set<string>();
  private fugleLastError: string | null = null;

  private onChange: (snap: BrowserEngineSnapshot) => void;
  private onAlert: (alert: AlertEvent) => void;

  constructor(
    onChange: (snap: BrowserEngineSnapshot) => void,
    onAlert: (alert: AlertEvent) => void,
  ) {
    this.onChange = onChange;
    this.onAlert = onAlert;
    this.loadPersisted();
    if (this.mode === 'demo') {
      for (const item of this.watchlist) {
        this.initSimStock(item.symbol, item.name);
      }
    }
  }

  private resolveStockName(sym: string): string {
    return this.pulseCatalog[sym]?.name ?? getStockName(sym);
  }

  start(): void {
    this.stopped = false;
    if (this.mode === 'live') {
      this.connectFugleWs();
    } else {
      this.ensureSimTimer();
    }
    this.emit();
    void this.syncPulseSnapshot({ force: false });
  }

  stop(): void {
    this.stopped = true;
    this.clearSimTimer();
    this.teardownFugleWs();
    if (this.pulseFetchController) {
      this.pulseFetchController.abort();
      this.pulseFetchController = null;
    }
  }

  getSnapshot(): BrowserEngineSnapshot {
    const fugleStatus: FugleStatus = {
      configured: this.fugleKey.length > 0,
      wsSlotsUsed: this.mode === 'live' ? this.fugleSubIds.size : 0,
      wsSlotsMax: MAX_WS_SLOTS,
      rateLimitRemaining: null,
      lastError: this.fugleLastError,
    };
    const config: AppConfigResponse = {
      mode: this.mode,
      fugleKeyConfigured: this.fugleKey.length > 0,
      fugleKeyMasked: maskKey(this.fugleKey),
      simRunning: this.simRunning,
      simSpeed: this.simSpeed,
      feeDiscount: this.feeDiscount,
      v6Guardrails: { ...this.v6Guardrails },
    };
    return {
      connected: this.mode === 'demo' ? true : this.fugleAuthenticated,
      mode: this.mode,
      config,
      fugleStatus,
      simRunning: this.simRunning,
      simSpeed: this.simSpeed,
      watchlist: this.watchlist.map((w) => ({ ...w })),
      quotes: { ...this.quotes },
      candles: { ...this.candles },
      targets: this.targets.map((t) => ({ ...t })),
      alerts: this.alerts.map((a) => ({ ...a })),
      pulseMeta: {
        tradingDate: this.pulseSyncedDate,
        syncedAt: this.pulseSyncedAt,
        source: this.pulseSource,
      },
    };
  }

  // ---- TWSE Pulse Sync ----

  applyPulseSnapshot(
    snapshot: PulseWatchlistSnapshot,
    opts?: { force?: boolean },
  ): boolean {
    for (const entry of snapshot.watchlist) {
      this.pulseCatalog[entry.symbol] = {
        name: entry.name,
        ref: entry.referencePrice,
        vol: Math.max(500, entry.volumeLots || 12000),
      };
    }

    const force = Boolean(opts?.force);
    if (!force && this.pulseSyncedDate && snapshot.tradingDate <= this.pulseSyncedDate) {
      return false;
    }

    const now = Date.now();
    const len = snapshot.watchlist.length;
    this.watchlist = snapshot.watchlist.map((entry, idx) => ({
      symbol: entry.symbol,
      name: entry.name,
      addedAt: now - (len - idx) * 1000,
      category: idx < 4 ? 'daytrade' : 'manual',
      note: entry.note,
    }));

    this.targets = snapshot.targets.map((rule) => ({ ...rule }));
    this.prevMetByRuleId = {};
    this.lastAlertAtByRuleId = {};

    // Strictly preserve this.fugleKey, this.mode, this.feeDiscount, this.v6Guardrails
    if (this.mode === 'demo') {
      this.quotes = {};
      this.candles = {};
      this.cumValueBySym = {};
      for (const item of this.watchlist) {
        this.initSimStock(item.symbol, item.name);
      }
    } else {
      const keepSet = new Set(this.watchlist.map((w) => w.symbol));
      for (const sym of Object.keys(this.quotes)) {
        if (!keepSet.has(sym)) {
          delete this.quotes[sym];
        }
      }
      for (const sym of Object.keys(this.candles)) {
        if (!keepSet.has(sym)) {
          delete this.candles[sym];
        }
      }
      for (const sym of Object.keys(this.cumValueBySym)) {
        if (!keepSet.has(sym)) {
          delete this.cumValueBySym[sym];
        }
      }
      this.reconcileFugleSubs();
    }

    this.pulseSyncedDate = snapshot.tradingDate;
    this.pulseSyncedAt = now;
    this.pulseSource = snapshot.source;

    this.persist();
    this.emit();
    return true;
  }

  async syncPulseSnapshot(opts?: { force?: boolean }): Promise<{
    applied: boolean;
    tradingDate: string | null;
    watchlistCount: number;
    targetCount: number;
  }> {
    if (this.stopped || typeof fetch !== 'function') {
      return {
        applied: false,
        tradingDate: this.pulseSyncedDate,
        watchlistCount: this.watchlist.length,
        targetCount: this.targets.length,
      };
    }

    let controller: AbortController | null = null;
    try {
      this.pulseFetchController?.abort();
      controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      this.pulseFetchController = controller;
      const base = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
      const url = `${base}data/pulse-watchlist.json`;
      const res = await fetch(url, {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (this.stopped || controller?.signal.aborted || !res.ok) {
        return {
          applied: false,
          tradingDate: this.pulseSyncedDate,
          watchlistCount: this.watchlist.length,
          targetCount: this.targets.length,
        };
      }
      const raw: unknown = await res.json();
      if (this.stopped || controller?.signal.aborted || !isValidPulseSnapshot(raw)) {
        return {
          applied: false,
          tradingDate: this.pulseSyncedDate,
          watchlistCount: this.watchlist.length,
          targetCount: this.targets.length,
        };
      }
      const applied = this.applyPulseSnapshot(raw, opts);
      return {
        applied,
        tradingDate: raw.tradingDate,
        watchlistCount: this.watchlist.length,
        targetCount: this.targets.length,
      };
    } catch {
      return {
        applied: false,
        tradingDate: this.pulseSyncedDate,
        watchlistCount: this.watchlist.length,
        targetCount: this.targets.length,
      };
    } finally {
      if (controller && this.pulseFetchController === controller) {
        this.pulseFetchController = null;
      }
    }
  }

  // ---- Mutations ----

  addSymbol(rawSymbol: string, name?: string): WatchlistItem {
    const sym = normalizeTwseSymbol(rawSymbol);
    if (!sym || !isValidTwseSymbol(sym)) {
      throw new Error('無效的台股代號格式（例：2330、0050）');
    }
    if (this.watchlist.some((w) => w.symbol === sym)) {
      throw new Error(`股票 ${sym} 已在觀察清單中`);
    }
    const item: WatchlistItem = {
      symbol: sym,
      name: name?.trim() || this.resolveStockName(sym),
      addedAt: Date.now(),
      category: 'manual',
    };
    this.watchlist.push(item);
    if (this.mode === 'demo') {
      this.initSimStock(sym, item.name);
    } else {
      this.reconcileFugleSubs();
    }
    this.persist();
    this.emit();
    return item;
  }

  removeSymbol(rawSymbol: string): void {
    const sym = rawSymbol.trim().toUpperCase();
    this.watchlist = this.watchlist.filter((w) => w.symbol !== sym);
    this.targets = this.targets.filter((t) => t.symbol !== sym);
    delete this.quotes[sym];
    delete this.candles[sym];
    delete this.cumValueBySym[sym];
    if (this.mode === 'live') {
      this.reconcileFugleSubs();
    }
    this.persist();
    this.emit();
  }

  importWatchlist(payload: unknown): ImportWatchlistResponse {
    const parsed = parsePremarketWatchlist(payload);
    if (!parsed.ok) {
      throw new Error(parsed.error ?? '無效的觀察清單 JSON 格式');
    }
    const added: string[] = [];
    const skipped: string[] = [];
    for (const entry of parsed.entries) {
      if (this.watchlist.some((w) => w.symbol === entry.symbol)) {
        skipped.push(entry.symbol);
        continue;
      }
      const item: WatchlistItem = {
        symbol: entry.symbol,
        name: this.resolveStockName(entry.symbol),
        addedAt: Date.now(),
        category: entry.primaryCategory as WatchlistCategory,
      };
      this.watchlist.push(item);
      if (this.mode === 'demo') {
        this.initSimStock(entry.symbol, item.name);
      }
      added.push(entry.symbol);
    }
    if (this.mode === 'live') {
      this.reconcileFugleSubs();
    }
    this.persist();
    this.emit();
    return { added, skipped, items: this.watchlist.map((w) => ({ ...w })) };
  }

  createTarget(body: CreateTargetRequest): TargetPriceRule {
    const sym = normalizeTwseSymbol(body.symbol);
    if (!sym || !isValidTwseSymbol(sym)) throw new Error('無效的股票代號');
    const rawPrice = Number(body.targetPrice);
    if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
      throw new Error('目標價必須為大於 0 的有效數字');
    }
    const rule: TargetPriceRule = {
      id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      symbol: sym,
      type: body.type,
      condition: body.condition,
      targetPrice: snapToTick(rawPrice, 'nearest'),
      enabled: body.enabled ?? true,
      ...(body.note ? { note: body.note.trim() } : {}),
      triggeredAt: null,
      acknowledged: false,
      createdAt: Date.now(),
    };
    this.targets.push(rule);
    delete this.prevMetByRuleId[rule.id];
    this.persist();
    this.emit();
    return rule;
  }

  updateTarget(id: string, body: UpdateTargetRequest): TargetPriceRule {
    const idx = this.targets.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('找不到目標價規則');
    const cur = this.targets[idx]!;
    const next: TargetPriceRule = {
      ...cur,
      ...(body.type !== undefined ? { type: body.type } : {}),
      ...(body.condition !== undefined ? { condition: body.condition } : {}),
      ...(body.targetPrice !== undefined
        ? { targetPrice: snapToTick(Number(body.targetPrice), 'nearest') }
        : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.note !== undefined ? { note: body.note } : {}),
      ...(body.triggeredAt !== undefined ? { triggeredAt: body.triggeredAt } : {}),
      ...(body.acknowledged !== undefined ? { acknowledged: body.acknowledged } : {}),
    };
    if (body.triggeredAt === null) {
      next.acknowledged = false;
      delete this.prevMetByRuleId[id];
      delete this.lastAlertAtByRuleId[id];
    }
    this.targets[idx] = next;
    this.persist();
    this.emit();
    return next;
  }

  deleteTarget(id: string): void {
    this.targets = this.targets.filter((t) => t.id !== id);
    delete this.prevMetByRuleId[id];
    delete this.lastAlertAtByRuleId[id];
    this.persist();
    this.emit();
  }

  ackAlert(id: string): void {
    const found = this.alerts.find((a) => a.id === id);
    if (found) {
      found.acknowledged = true;
      this.persist();
      this.emit();
    }
  }

  clearAlerts(): void {
    this.alerts = [];
    this.persist();
    this.emit();
  }

  updateConfig(body: UpdateConfigRequest): AppConfigResponse {
    if (body.feeDiscount !== undefined) {
      if (!Number.isFinite(body.feeDiscount) || body.feeDiscount <= 0 || body.feeDiscount > 1) {
        throw new Error('手續費折數必須大於 0 且小於等於 1');
      }
      this.feeDiscount = body.feeDiscount;
    }
    if (body.v6Guardrails) {
      this.v6Guardrails = { ...this.v6Guardrails, ...body.v6Guardrails };
    }

    let keyChanged = false;
    let clearedKey = false;
    if (typeof body.fugleApiKey === 'string') {
      const nextKey = body.fugleApiKey.trim();
      keyChanged = nextKey !== this.fugleKey;
      clearedKey = nextKey.length === 0;
      this.fugleKey = nextKey;
      this.fugleAuthFailed = false;
      this.fugleLastError = null;
    }

    const nextMode: DataSourceMode =
      body.mode ?? (clearedKey && this.mode === 'live' ? 'demo' : this.mode);
    if (nextMode !== this.mode) {
      this.mode = nextMode;
      if (this.mode === 'live') {
        this.clearSimTimer();
        // Never retain fake Demo quotes/candles when entering Live mode
        this.quotes = {};
        this.candles = {};
        this.cumValueBySym = {};
        this.fugleReconnectAttempts = 0;
        this.connectFugleWs();
      } else {
        this.teardownFugleWs();
        this.fugleLastError = null;
        this.quotes = {};
        this.candles = {};
        this.cumValueBySym = {};
        for (const item of this.watchlist) {
          this.initSimStock(item.symbol, item.name);
        }
        this.ensureSimTimer();
      }
    } else if (this.mode === 'live' && keyChanged) {
      this.teardownFugleWs();
      this.quotes = {};
      this.candles = {};
      this.cumValueBySym = {};
      this.fugleReconnectAttempts = 0;
      if (this.fugleKey) {
        this.connectFugleWs();
      } else {
        this.fugleLastError = '尚未設定 Fugle API Key';
      }
    }

    this.persist();
    this.emit();
    return this.getSnapshot().config;
  }

  controlSim(body: SimControlRequest): { simRunning: boolean; simSpeed: SimSpeed } {
    if (body.speed === 1 || body.speed === 2 || body.speed === 5) {
      this.simSpeed = body.speed;
    }
    if (typeof body.running === 'boolean') {
      this.simRunning = body.running;
    }
    if (body.reset) {
      this.prevMetByRuleId = {};
      this.lastAlertAtByRuleId = {};
      for (const item of this.watchlist) {
        this.initSimStock(item.symbol, item.name);
      }
    }
    this.ensureSimTimer();
    this.emit();
    return { simRunning: this.simRunning, simSpeed: this.simSpeed };
  }

  triggerSimPrice(symbol: string, rawPrice: number): {
    quote: QuoteSnapshot;
    triggeredAlerts: AlertEvent[];
  } {
    if (this.mode !== 'demo') {
      throw new Error('僅模擬模式 (demo) 支援指定觸發價');
    }
    const sym = symbol.trim().toUpperCase();
    const cur = this.quotes[sym];
    if (!cur) throw new Error(`找不到 ${sym}`);
    const snapped = snapToTick(rawPrice, 'nearest');
    const clamped = Math.min(cur.limitUpPrice, Math.max(cur.limitDownPrice, snapped));
    const triggered = this.applySimTrade(sym, clamped, 15);
    this.emit();
    return { quote: this.quotes[sym]!, triggeredAlerts: triggered };
  }

  // ---- Fugle Live WebSocket (Direct Browser Connection) ----

  private connectFugleWs(): void {
    this.teardownFugleWs();
    if (!this.fugleKey) {
      this.fugleLastError = '尚未設定 Fugle API Key，請於設定中輸入';
      this.emit();
      return;
    }
    if (this.fugleAuthFailed) return;

    try {
      const ws = new WebSocket(FUGLE_WS_URL);
      this.fugleWs = ws;
      this.fugleAuthenticated = false;
      this.fugleLastError = '正在連線富果即時行情...';
      this.emit();

      ws.onopen = () => {
        ws.send(JSON.stringify({ event: 'auth', data: { apikey: this.fugleKey } }));
      };

      ws.onmessage = (evt) => {
        this.handleFugleMessage(String(evt.data));
      };

      ws.onerror = () => {
        this.fugleLastError = '富果 WebSocket 連線中斷或發生錯誤，將自動重試';
        this.emit();
      };

      ws.onclose = () => {
        this.fugleAuthenticated = false;
        this.fugleSubIds.clear();
        this.fuglePendingSubs.clear();
        if (this.fugleWs === ws) this.fugleWs = null;
        if (this.mode === 'live' && this.fugleKey && !this.fugleAuthFailed) {
          this.scheduleFugleReconnect();
        }
        this.emit();
      };
    } catch (err) {
      this.fugleLastError = `無法建立富果連線：${err instanceof Error ? err.message : String(err)}`;
      this.emit();
    }
  }

  private handleFugleMessage(text: string): void {
    let msg: { event?: string; id?: string; data?: Record<string, unknown> };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }

    if (msg.event === 'authenticated') {
      this.fugleAuthenticated = true;
      this.fugleReconnectAttempts = 0;
      this.fugleLastError =
        this.watchlist.length > MAX_WS_SLOTS
          ? `Free 方案 WS 上限 5 檔，目前即時訂閱前 5 檔觀察股`
          : null;
      this.reconcileFugleSubs();
      this.emit();
      return;
    }

    if (msg.event === 'error') {
      const errText = String(msg.data?.['message'] ?? 'Fugle API 錯誤');
      this.fugleLastError = this.fugleKey
        ? errText.split(this.fugleKey).join('[REDACTED]')
        : errText;
      if (/auth|apikey|unauthoriz|invalid|401/i.test(errText)) {
        this.fugleAuthFailed = true;
        this.teardownFugleWs();
      }
      this.emit();
      return;
    }

    if (msg.event === 'subscribed') {
      const sym = String(msg.data?.['symbol'] ?? '').trim().toUpperCase();
      const subId = String(msg.data?.['id'] ?? msg.id ?? sym);
      if (sym) {
        this.fuglePendingSubs.delete(sym);
        const topSymbols = new Set(this.watchlist.slice(0, MAX_WS_SLOTS).map((w) => w.symbol));
        if (!topSymbols.has(sym)) {
          if (this.fugleWs && this.fugleWs.readyState === WebSocket.OPEN) {
            try {
              this.fugleWs.send(JSON.stringify({ event: 'unsubscribe', data: { id: subId } }));
            } catch {
              // ignore
            }
          }
          this.reconcileFugleSubs();
          return;
        }
        this.fugleSubIds.set(sym, subId);
        this.emit();
      }
      return;
    }

    if (msg.event === 'unsubscribed') {
      const sym = String(msg.data?.['symbol'] ?? '').trim().toUpperCase();
      if (sym) {
        this.fugleSubIds.delete(sym);
        this.emit();
      }
      return;
    }

    // Fugle `aggregates` sends `event: 'snapshot'` right after subscribe
    // (and ONLY `snapshot` when market is closed) plus `event: 'data'` on live ticks.
    if ((msg.event === 'snapshot' || msg.event === 'data') && msg.data) {
      this.ingestFugleFrame(msg.data, msg.event === 'snapshot');
    }
  }

  private reconcileFugleSubs(): void {
    if (!this.fugleWs || !this.fugleAuthenticated || this.fugleWs.readyState !== WebSocket.OPEN) {
      return;
    }
    const targetSyms = new Set(this.watchlist.slice(0, MAX_WS_SLOTS).map((w) => w.symbol));

    for (const [sym, subId] of Array.from(this.fugleSubIds.entries())) {
      if (!targetSyms.has(sym)) {
        try {
          this.fugleWs.send(JSON.stringify({ event: 'unsubscribe', data: { id: subId } }));
        } catch {
          // ignore
        }
        this.fugleSubIds.delete(sym);
      }
    }

    for (const sym of Array.from(this.fuglePendingSubs)) {
      if (!targetSyms.has(sym)) {
        this.fuglePendingSubs.delete(sym);
      }
    }

    for (const sym of targetSyms) {
      if (this.fugleSubIds.has(sym) || this.fuglePendingSubs.has(sym)) continue;
      if (this.fugleSubIds.size + this.fuglePendingSubs.size >= MAX_WS_SLOTS) break;
      this.fuglePendingSubs.add(sym);
      try {
        this.fugleWs.send(
          JSON.stringify({ event: 'subscribe', data: { channel: 'aggregates', symbol: sym } }),
        );
      } catch {
        this.fuglePendingSubs.delete(sym);
      }
    }
  }

  private ingestFugleFrame(raw: Record<string, unknown>, isSnapshot = false): void {
    const sym = String(raw['symbol'] ?? '').trim().toUpperCase();
    if (!sym) return;

    const existing = this.quotes[sym];
    const prev = existing?.source === 'live' ? existing : undefined;
    const name =
      (typeof raw['name'] === 'string' && raw['name'].trim()) ||
      prev?.name ||
      this.watchlist.find((w) => w.symbol === sym)?.name ||
      this.resolveStockName(sym);

    const isTrial = Boolean(raw['isTrial']);
    const lastTrade = (raw['lastTrade'] ?? {}) as { price?: unknown; size?: unknown; time?: unknown };
    const lastTrial = (raw['lastTrial'] ?? {}) as { price?: unknown; size?: unknown; time?: unknown };
    const total = (raw['total'] ?? {}) as { tradeVolume?: unknown; time?: unknown };

    const num = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;

    // Never fall back to fake Demo STOCK_CATALOG prices in Live mode
    const referencePrice =
      num(raw['referencePrice']) ??
      num(raw['previousClose']) ??
      prev?.referencePrice ??
      0;

    const lastPrice =
      (isTrial ? num(lastTrial.price) : null) ??
      num(raw['lastPrice']) ??
      num(lastTrade.price) ??
      num(raw['closePrice']) ??
      prev?.lastPrice ??
      referencePrice;

    if (!lastPrice || lastPrice <= 0) return;

    const computed =
      referencePrice > 0 ? calculateDailyLimits(referencePrice) : { limitUp: 0, limitDown: 0 };
    const limitUpPrice = num(raw['limitUpPrice']) ?? prev?.limitUpPrice ?? computed.limitUp;
    const limitDownPrice = num(raw['limitDownPrice']) ?? prev?.limitDownPrice ?? computed.limitDown;

    const bids = Array.isArray(raw['bids']) ? normalizeBook(raw['bids']) : (prev?.bids ?? []);
    const asks = Array.isArray(raw['asks']) ? normalizeBook(raw['asks']) : (prev?.asks ?? []);
    const avgPrice = num(raw['avgPrice']) ?? prev?.avgPrice ?? lastPrice;
    const change =
      num(raw['change']) ??
      (referencePrice > 0 ? round2(lastPrice - referencePrice) : 0);
    const changePercent =
      num(raw['changePercent']) ??
      (referencePrice > 0 ? round2(((lastPrice - referencePrice) / referencePrice) * 100) : 0);
    const volume =
      num(total.tradeVolume) ??
      num(raw['tradeVolume']) ??
      prev?.volume ??
      0;
    const lastSize =
      (isTrial ? num(lastTrial.size) : null) ?? num(lastTrade.size) ?? prev?.lastSize ?? 0;
    const timestamp = normalizeTs(
      raw['lastUpdated'] ?? lastTrade.time ?? lastTrial.time ?? total.time ?? raw['time'],
      Date.now(),
    );

    const openPrice = num(raw['openPrice']) ?? prev?.openPrice ?? (isSnapshot ? lastPrice : null);
    const highPrice =
      num(raw['highPrice']) ??
      (prev?.highPrice != null ? Math.max(prev.highPrice, lastPrice) : lastPrice);
    const lowPrice =
      num(raw['lowPrice']) ??
      (prev?.lowPrice != null ? Math.min(prev.lowPrice, lastPrice) : lastPrice);

    const quote: QuoteSnapshot = {
      symbol: sym,
      name,
      referencePrice,
      limitUpPrice,
      limitDownPrice,
      openPrice,
      highPrice,
      lowPrice,
      lastPrice,
      closePrice: num(raw['closePrice']) ?? lastPrice,
      avgPrice,
      change,
      changePercent,
      volume,
      lastSize,
      bids,
      asks,
      totalBidVolume: bids.reduce((a, b) => a + b.size, 0),
      totalAskVolume: asks.reduce((a, b) => a + b.size, 0),
      isTrial,
      isLimitUp: Boolean(raw['isLimitUpPrice']) || (limitUpPrice > 0 && lastPrice >= limitUpPrice),
      isLimitDown:
        Boolean(raw['isLimitDownPrice']) || (limitDownPrice > 0 && lastPrice <= limitDownPrice),
      isHalted: Boolean(raw['isHalted']),
      canDayTrade: true,
      source: 'live',
      timestamp,
    };

    this.quotes[sym] = quote;
    this.rollCandle(sym, quote.lastPrice, quote.lastSize, quote.avgPrice, quote.timestamp);
    this.evaluateAlerts(quote);
    this.emit();
  }

  private scheduleFugleReconnect(): void {
    if (this.fugleReconnectTimer !== null) return;
    const delay = Math.min(30_000, 1500 * 2 ** this.fugleReconnectAttempts);
    this.fugleReconnectAttempts += 1;
    this.fugleReconnectTimer = window.setTimeout(() => {
      this.fugleReconnectTimer = null;
      if (this.mode === 'live' && this.fugleKey && !this.fugleAuthFailed) {
        this.connectFugleWs();
      }
    }, delay);
  }

  private teardownFugleWs(): void {
    if (this.fugleReconnectTimer !== null) {
      window.clearTimeout(this.fugleReconnectTimer);
      this.fugleReconnectTimer = null;
    }
    if (this.fugleWs) {
      const ws = this.fugleWs;
      this.fugleWs = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close(1000, 'switch mode');
      } catch {
        // ignore
      }
    }
    this.fugleAuthenticated = false;
    this.fugleSubIds.clear();
    this.fuglePendingSubs.clear();
  }

  // ---- Demo Simulator ----

  private ensureSimTimer(): void {
    this.clearSimTimer();
    if (this.mode !== 'demo' || !this.simRunning) return;
    const interval = Math.max(180, Math.round(1000 / this.simSpeed));
    this.simTimer = window.setInterval(() => {
      for (const item of this.watchlist) {
        const q = this.quotes[item.symbol];
        if (!q) continue;
        const dev = (q.lastPrice - q.referencePrice) / Math.max(1, q.referencePrice);
        const r = Math.random();
        const bias = -dev * 2.0;
        let ticks = 0;
        if (r < 0.34 - bias * 0.1) ticks = -1;
        else if (r > 0.66 - bias * 0.1) ticks = 1;
        if (ticks !== 0) {
          const nextP = Math.min(
            q.limitUpPrice,
            Math.max(q.limitDownPrice, stepPriceByTicks(q.lastPrice, ticks)),
          );
          this.applySimTrade(item.symbol, nextP, Math.max(2, Math.round(4 + Math.random() * 25)));
        }
      }
      this.emit();
    }, interval);
  }

  private clearSimTimer(): void {
    if (this.simTimer !== null) {
      window.clearInterval(this.simTimer);
      this.simTimer = null;
    }
  }

  private initSimStock(sym: string, customName?: string): void {
    const info = this.pulseCatalog[sym] ?? STOCK_CATALOG[sym];
    const ref = snapToTick(info?.ref ?? 60 + ((parseInt(sym, 10) || 100) % 180), 'nearest');
    const limits = calculateDailyLimits(ref);
    const name = customName || info?.name || `台股 ${sym}`;
    const baseVol = info?.vol ?? 12000;
    const now = Date.now();
    const bucketNow = Math.floor(now / 60_000) * 60_000;

    let price = Math.min(
      limits.limitUp,
      Math.max(limits.limitDown, stepPriceByTicks(ref, Math.round((Math.random() - 0.48) * 3))),
    );
    const open = price;
    let hi = price;
    let lo = price;
    let cumVal = 0;
    let cumVol = 0;
    const candles: IntradayCandle[] = [];

    for (let i = 29; i >= 0; i--) {
      const cOpen = price;
      let cHi = price;
      let cLo = price;
      let cVol = 0;
      for (let k = 0; k < 2; k++) {
        const u = Math.random();
        const step = u < 0.36 ? -1 : u > 0.62 ? 1 : 0;
        if (step !== 0) {
          price = Math.min(limits.limitUp, Math.max(limits.limitDown, stepPriceByTicks(price, step)));
        }
        cHi = Math.max(cHi, price);
        cLo = Math.min(cLo, price);
        hi = Math.max(hi, price);
        lo = Math.min(lo, price);
        const lots = Math.max(5, Math.round((baseVol / 160) * (0.5 + Math.random())));
        cVol += lots;
        cumVol += lots;
        cumVal += price * lots;
      }
      candles.push({
        time: bucketNow - i * 60_000,
        open: cOpen,
        high: cHi,
        low: cLo,
        close: price,
        volume: cVol,
        average: round2(cumVal / Math.max(1, cumVol)),
      });
    }

    this.candles[sym] = candles;
    this.cumValueBySym[sym] = cumVal;
    this.quotes[sym] = this.buildSimQuote(
      sym,
      name,
      ref,
      limits.limitUp,
      limits.limitDown,
      open,
      hi,
      lo,
      price,
      round2(cumVal / Math.max(1, cumVol)),
      cumVol,
      10,
      now,
    );
  }

  private applySimTrade(sym: string, price: number, lotDelta: number): AlertEvent[] {
    const cur = this.quotes[sym];
    if (!cur) return [];
    const now = Date.now();
    const newVol = cur.volume + lotDelta;
    const newCumVal = (this.cumValueBySym[sym] ?? cur.avgPrice * cur.volume) + price * lotDelta;
    this.cumValueBySym[sym] = newCumVal;
    const avgPrice = round2(newCumVal / Math.max(1, newVol));

    const quote = this.buildSimQuote(
      sym,
      cur.name,
      cur.referencePrice,
      cur.limitUpPrice,
      cur.limitDownPrice,
      cur.openPrice ?? price,
      Math.max(cur.highPrice ?? price, price),
      Math.min(cur.lowPrice ?? price, price),
      price,
      avgPrice,
      newVol,
      lotDelta,
      now,
    );
    this.quotes[sym] = quote;
    this.rollCandle(sym, price, lotDelta, avgPrice, now);
    return this.evaluateAlerts(quote);
  }

  private buildSimQuote(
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
  ): QuoteSnapshot {
    const change = round2(lastPrice - referencePrice);
    const changePercent = referencePrice > 0 ? round2((change / referencePrice) * 100) : 0;
    const isLimitUp = lastPrice >= limitUpPrice;
    const isLimitDown = lastPrice <= limitDownPrice;
    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];

    for (let i = 0; i < 5; i++) {
      const bp = isLimitDown ? -1 : stepPriceByTicks(lastPrice, -i);
      if (bp >= limitDownPrice && bp <= limitUpPrice) {
        bids.push({ price: bp, size: Math.max(5, Math.round(12 + Math.random() * 120)) });
      }
      const ap = isLimitUp ? -1 : stepPriceByTicks(lastPrice, isLimitDown ? i : i + 1);
      if (ap >= limitDownPrice && ap <= limitUpPrice) {
        asks.push({ price: ap, size: Math.max(5, Math.round(12 + Math.random() * 120)) });
      }
    }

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
      totalBidVolume: bids.reduce((a, b) => a + b.size, 0),
      totalAskVolume: asks.reduce((a, b) => a + b.size, 0),
      isTrial: false,
      isLimitUp,
      isLimitDown,
      isHalted: false,
      canDayTrade: true,
      source: 'demo',
      timestamp,
    };
  }

  private rollCandle(
    sym: string,
    price: number,
    lotDelta: number,
    avgPrice: number,
    ts: number,
  ): void {
    const bucket = Math.floor(ts / 60_000) * 60_000;
    const list = this.candles[sym] ? [...this.candles[sym]!] : [];
    const last = list[list.length - 1];
    if (last && last.time === bucket) {
      list[list.length - 1] = {
        ...last,
        high: Math.max(last.high, price),
        low: Math.min(last.low, price),
        close: price,
        volume: last.volume + lotDelta,
        average: avgPrice,
      };
    } else {
      list.push({
        time: bucket,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: lotDelta,
        average: avgPrice,
      });
      if (list.length > 270) list.shift();
    }
    this.candles[sym] = list;
  }

  private evaluateAlerts(quote: QuoteSnapshot): AlertEvent[] {
    if (this.targets.length === 0) return [];
    const res = detectAlertTransitions(this.targets, quote, {
      nowMs: Date.now(),
      previousMetByRuleId: this.prevMetByRuleId,
      lastAlertAtByRuleId: this.lastAlertAtByRuleId,
    });
    this.prevMetByRuleId = res.nextMetByRuleId;
    this.lastAlertAtByRuleId = res.nextLastAlertAtByRuleId;
    if (res.newAlerts.length > 0) {
      this.targets = res.updatedRules;
      this.alerts = [...res.newAlerts.slice().reverse(), ...this.alerts].slice(0, 200);
      this.persist();
      for (const al of res.newAlerts) {
        this.onAlert(al);
      }
    }
    return res.newAlerts;
  }

  // ---- LocalStorage Persistence (GitHub Pages static mode ONLY) ----

  private loadPersisted(): void {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedBrowserData> | null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (typeof parsed.feeDiscount === 'number' && parsed.feeDiscount > 0 && parsed.feeDiscount <= 1) {
            this.feeDiscount = parsed.feeDiscount;
          }
          if (parsed.v6Guardrails && typeof parsed.v6Guardrails === 'object' && !Array.isArray(parsed.v6Guardrails)) {
            this.v6Guardrails = { ...DEFAULT_V6_GUARDRAILS, ...parsed.v6Guardrails };
          }
          const savedKey = typeof parsed.fugleKey === 'string' ? parsed.fugleKey.trim() : '';
          this.fugleKey = savedKey;
          this.mode = parsed.mode === 'live' && savedKey.length > 0 ? 'live' : 'demo';

          if (
            typeof parsed.pulseSyncedDate === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(parsed.pulseSyncedDate)
          ) {
            this.pulseSyncedDate = parsed.pulseSyncedDate;
            this.pulseSource = 'twse-pulse';
          }
          if (typeof parsed.pulseSyncedAt === 'number' && Number.isFinite(parsed.pulseSyncedAt)) {
            this.pulseSyncedAt = parsed.pulseSyncedAt;
          }

          if (Array.isArray(parsed.watchlist) && parsed.watchlist.length > 0) {
            this.watchlist = parsed.watchlist;
            this.targets = Array.isArray(parsed.targets) ? parsed.targets : [];
            this.alerts = Array.isArray(parsed.alerts) ? parsed.alerts : [];
            return;
          }
        }
      }
    } catch {
      // fall through to defaults
    }

    const now = Date.now();
    this.watchlist = DEFAULT_SYMBOLS.map((symbol, idx) => ({
      symbol,
      name: getStockName(symbol),
      addedAt: now - (DEFAULT_SYMBOLS.length - idx) * 1000,
      category: idx < 4 ? 'daytrade' : 'manual',
    }));
    this.targets = [
      {
        id: 'seed-2330-breakout',
        symbol: '2330',
        type: 'breakout',
        condition: 'gte',
        targetPrice: 1060,
        enabled: true,
        note: '突破整數壓力關卡',
        triggeredAt: null,
        acknowledged: false,
        createdAt: now - 3000,
      },
      {
        id: 'seed-2330-sl',
        symbol: '2330',
        type: 'stop_loss',
        condition: 'lte',
        targetPrice: 1035,
        enabled: true,
        note: '跌破開盤支撐停損',
        triggeredAt: null,
        acknowledged: false,
        createdAt: now - 2500,
      },
      {
        id: 'seed-2317-entry',
        symbol: '2317',
        type: 'entry_long',
        condition: 'gte',
        targetPrice: 201,
        enabled: true,
        note: '站上 200 關卡偏多操作',
        triggeredAt: null,
        acknowledged: false,
        createdAt: now - 2000,
      },
      {
        id: 'seed-2603-tp',
        symbol: '2603',
        type: 'take_profit',
        condition: 'gte',
        targetPrice: 224,
        enabled: true,
        note: '波段前高停利觀察',
        triggeredAt: null,
        acknowledged: false,
        createdAt: now - 1500,
      },
    ];
  }

  private persist(): void {
    try {
      const data: PersistedBrowserData = {
        watchlist: this.watchlist,
        targets: this.targets,
        alerts: this.alerts,
        feeDiscount: this.feeDiscount,
        v6Guardrails: this.v6Guardrails,
        mode: this.mode,
        ...(this.fugleKey.length > 0 ? { fugleKey: this.fugleKey } : {}),
        ...(this.pulseSyncedDate ? { pulseSyncedDate: this.pulseSyncedDate } : {}),
        ...(this.pulseSyncedAt !== null ? { pulseSyncedAt: this.pulseSyncedAt } : {}),
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // ignore quota errors
    }
  }

  private emit(): void {
    this.onChange(this.getSnapshot());
  }
}
