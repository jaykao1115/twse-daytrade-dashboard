import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  detectAlertTransitions,
  isValidPulseSnapshot,
  isValidTwseSymbol,
  normalizeTwseSymbol,
  parsePremarketWatchlist,
  snapToTick,
  type AlertEvent,
  type AppConfigResponse,
  type DataSourceMode,
  type HealthResponse,
  type PulseWatchlistSnapshot,
  type QuoteSnapshot,
  type SimSpeed,
  type TargetCondition,
  type TargetType,
  type UpdateConfigRequest,
  type WatchlistCategory,
} from '@twse/shared';
import { DashboardStore } from './store.js';
import { WsRelayHub } from './wsHub.js';
import {
  FugleLiveProvider,
  type FugleProviderOptions,
} from './providers/fugleProvider.js';
import {
  SimulatedMarketProvider,
  getKnownStockName,
  type SimulatedProviderOptions,
} from './providers/simulatedProvider.js';
import { maskApiKey, type MarketDataProvider } from './providers/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VALID_TARGET_TYPES = new Set<TargetType>([
  'entry_long',
  'entry_short',
  'take_profit',
  'stop_loss',
  'breakout',
  'breakdown',
  'custom',
]);
const VALID_CONDITIONS = new Set<TargetCondition>(['gte', 'lte']);

export interface CreateServerOptions {
  dataFilePath?: string | null;
  clientDistDir?: string;
  initialFugleApiKey?: string;
  simOptions?: SimulatedProviderOptions;
  fugleOptions?: FugleProviderOptions;
  autoStartProvider?: boolean;
  pulseSnapshotPath?: string;
  pulseAutoSync?: boolean;
}

export interface DashboardServerRuntime {
  app: Express;
  httpServer: http.Server;
  wsHub: WsRelayHub;
  store: DashboardStore;
  simProvider: SimulatedMarketProvider;
  fugleProvider: FugleLiveProvider;
  getActiveProvider: () => MarketDataProvider;
  start: (port?: number, host?: string) => Promise<{ port: number; url: string }>;
  stop: () => Promise<void>;
}

export function createDashboardServer(
  options: CreateServerOptions = {},
): DashboardServerRuntime {
  const startedAt = Date.now();
  const store = new DashboardStore({
    filePath: options.dataFilePath,
    defaultMode: 'demo',
  });

  // Memory-only API key (never written to disk, never returned raw)
  let fugleApiKeyInMemory = (options.initialFugleApiKey ?? '').trim();

  const simProvider = new SimulatedMarketProvider(options.simOptions);
  const fugleProvider = new FugleLiveProvider({
    ...(options.fugleOptions ?? {}),
    apiKey: fugleApiKeyInMemory,
  });

  const resolvedPulseSnapshotPath =
    options.pulseSnapshotPath ??
    process.env.PULSE_SNAPSHOT_PATH ??
    path.resolve(__dirname, '../../client/public/data/pulse-watchlist.json');

  const loadPulseSnapshot = (): PulseWatchlistSnapshot | null => {
    try {
      if (!fs.existsSync(resolvedPulseSnapshotPath)) return null;
      const raw = JSON.parse(fs.readFileSync(resolvedPulseSnapshotPath, 'utf8')) as unknown;
      return isValidPulseSnapshot(raw) ? raw : null;
    } catch {
      return null;
    }
  };

  const registerPulseCatalog = (snapshot: PulseWatchlistSnapshot) => {
    simProvider.registerCatalogEntries(
      snapshot.watchlist.map((e) => ({
        symbol: e.symbol,
        name: e.name,
        referencePrice: e.referencePrice,
        baseLotVolume: e.volumeLots,
      })),
    );
  };

  // Only auto-sync & override catalog on boot when explicitly opted in via PULSE_AUTO_SYNC=true
  if (options.pulseAutoSync === true) {
    const initialPulseSnapshot = loadPulseSnapshot();
    if (initialPulseSnapshot) {
      registerPulseCatalog(initialPulseSnapshot);
      store.applyPulseSnapshot(initialPulseSnapshot);
    }
  }

  let activeMode: DataSourceMode = store.getSettings().mode;
  let activeProvider: MarketDataProvider =
    activeMode === 'live' ? fugleProvider : simProvider;

  // Alert edge-detection state maps
  let previousMetByRuleId: Record<string, boolean> = {};
  let lastAlertAtByRuleId: Record<string, number> = {};

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Handle malformed JSON gracefully
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'JSON 格式錯誤', code: 'INVALID_JSON' });
      return;
    }
    next(err);
  });

  const httpServer = http.createServer(app);

  const getCurrentFugleStatus = () => {
    const liveStatus = fugleProvider.getFugleStatus();
    if (activeMode === 'live') {
      return liveStatus;
    }
    return {
      ...liveStatus,
      configured: fugleApiKeyInMemory.length > 0,
      wsSlotsUsed: 0,
    };
  };

  const getSanitizedConfig = (): AppConfigResponse => {
    const settings = store.getSettings();
    const simState = simProvider.getSimState();
    return {
      mode: activeMode,
      fugleKeyConfigured: fugleApiKeyInMemory.length > 0,
      fugleKeyMasked: maskApiKey(fugleApiKeyInMemory),
      simRunning: simState.simRunning,
      simSpeed: simState.simSpeed,
      feeDiscount: settings.feeDiscount,
      v6Guardrails: settings.v6Guardrails,
    };
  };

  const wsHub = new WsRelayHub(httpServer, () => {
    const simState = simProvider.getSimState();
    return {
      type: 'init',
      mode: activeMode,
      quotes: activeProvider.getQuotes(),
      candles: activeProvider.getAllCandles(),
      watchlist: store.getWatchlist(),
      targets: store.getTargets(),
      alerts: store.getAlerts(),
      simRunning: simState.simRunning,
      simSpeed: simState.simSpeed,
      fugleStatus: getCurrentFugleStatus(),
    };
  });

  const evaluateQuoteAlerts = (quote: QuoteSnapshot): AlertEvent[] => {
    const rules = store.getTargets();
    if (rules.length === 0) return [];
    const result = detectAlertTransitions(rules, quote, {
      nowMs: Date.now(),
      previousMetByRuleId,
      lastAlertAtByRuleId,
    });
    previousMetByRuleId = result.nextMetByRuleId;
    lastAlertAtByRuleId = result.nextLastAlertAtByRuleId;

    if (result.newAlerts.length > 0) {
      store.replaceTargets(result.updatedRules);
      store.appendAlerts(result.newAlerts);
      for (const alert of result.newAlerts) {
        wsHub.broadcast({ type: 'alert', data: alert });
      }
    }
    return result.newAlerts;
  };

  const wireProvider = (provider: MarketDataProvider) => {
    provider.onQuote((quote) => {
      if (provider !== activeProvider) return;
      wsHub.broadcast({ type: 'quote', data: quote });
      evaluateQuoteAlerts(quote);
    });
    provider.onCandle((symbol, candle) => {
      if (provider !== activeProvider) return;
      wsHub.broadcast({ type: 'candle', symbol, data: candle });
    });
    provider.onStatus(() => {
      if (provider !== activeProvider) return;
      const simState = simProvider.getSimState();
      wsHub.broadcast({
        type: 'status',
        mode: activeMode,
        wsConnected: activeProvider.isConnected(),
        simRunning: simState.simRunning,
        simSpeed: simState.simSpeed,
        fugleStatus: getCurrentFugleStatus(),
      });
    });
  };

  wireProvider(simProvider);
  wireProvider(fugleProvider);

  const syncSymbolsToProviders = async (): Promise<void> => {
    const symbols = store.getWatchlist().map((w) => w.symbol);
    await simProvider.setSymbols(symbols);
    await fugleProvider.setSymbols(symbols);
  };

  const switchMode = async (nextMode: DataSourceMode): Promise<void> => {
    if (nextMode === activeMode) return;
    await activeProvider.stop();
    activeMode = nextMode;
    activeProvider = nextMode === 'live' ? fugleProvider : simProvider;
    store.updateSettings({ mode: nextMode });
    await syncSymbolsToProviders();
    await activeProvider.start();

    const simState = simProvider.getSimState();
    wsHub.broadcast({
      type: 'status',
      mode: activeMode,
      wsConnected: activeProvider.isConnected(),
      simRunning: simState.simRunning,
      simSpeed: simState.simSpeed,
      fugleStatus: getCurrentFugleStatus(),
    });
  };

  // ============================================================================
  // REST API Endpoints (PROJECT.md § Interface Contracts §3)
  // ============================================================================

  app.get('/api/health', (_req, res) => {
    const body: HealthResponse = {
      status: 'ok',
      mode: activeMode,
      wsConnected: activeProvider.isConnected(),
      uptimeMs: Date.now() - startedAt,
      fugle: getCurrentFugleStatus(),
    };
    res.json(body);
  });

  app.get('/api/config', (_req, res) => {
    res.json(getSanitizedConfig());
  });

  app.post('/api/config', async (req, res) => {
    const body = (req.body ?? {}) as UpdateConfigRequest;

    if (body.mode !== undefined && body.mode !== 'demo' && body.mode !== 'live') {
      res.status(400).json({ error: '模式必須為 demo 或 live', code: 'INVALID_MODE' });
      return;
    }

    if (
      body.feeDiscount !== undefined &&
      (typeof body.feeDiscount !== 'number' ||
        !Number.isFinite(body.feeDiscount) ||
        body.feeDiscount <= 0 ||
        body.feeDiscount > 1)
    ) {
      res.status(400).json({ error: '手續費折數必須大於 0 且小於等於 1', code: 'INVALID_FEE_DISCOUNT' });
      return;
    }

    if (typeof body.fugleApiKey === 'string') {
      fugleApiKeyInMemory = body.fugleApiKey.trim();
      await fugleProvider.setApiKey(fugleApiKeyInMemory);
    }

    if (body.feeDiscount !== undefined || body.v6Guardrails !== undefined) {
      store.updateSettings({
        feeDiscount: body.feeDiscount,
        v6Guardrails: body.v6Guardrails,
      });
    }

    if (body.mode !== undefined) {
      await switchMode(body.mode);
    } else {
      const simState = simProvider.getSimState();
      wsHub.broadcast({
        type: 'status',
        mode: activeMode,
        wsConnected: activeProvider.isConnected(),
        simRunning: simState.simRunning,
        simSpeed: simState.simSpeed,
        fugleStatus: getCurrentFugleStatus(),
      });
    }

    res.json(getSanitizedConfig());
  });

  // ---- Watchlist ----

  app.get('/api/watchlist', (_req, res) => {
    res.json({ items: store.getWatchlist() });
  });

  app.post('/api/watchlist', async (req, res) => {
    const body = (req.body ?? {}) as {
      symbol?: unknown;
      name?: unknown;
      category?: unknown;
      note?: unknown;
    };
    const normalized = normalizeTwseSymbol(body.symbol);
    if (!normalized || !isValidTwseSymbol(normalized)) {
      res.status(400).json({ error: '無效的台股代號格式（例：2330、0050）', code: 'INVALID_SYMBOL' });
      return;
    }
    if (store.hasWatchlistSymbol(normalized)) {
      res.status(409).json({ error: `股票 ${normalized} 已在觀察清單中`, code: 'DUPLICATE_SYMBOL' });
      return;
    }

    const name =
      typeof body.name === 'string' && body.name.trim().length > 0
        ? body.name.trim()
        : getKnownStockName(normalized);
    const category =
      typeof body.category === 'string' ? (body.category as WatchlistCategory) : 'manual';
    const note = typeof body.note === 'string' ? body.note.trim() : undefined;

    const item = store.addWatchlistItem({ symbol: normalized, name, category, note });
    await simProvider.addSymbol(normalized, item.name);
    await fugleProvider.addSymbol(normalized);

    res.status(201).json({ item });
  });

  app.delete('/api/watchlist/:symbol', async (req, res) => {
    const sym = req.params.symbol.trim().toUpperCase();
    const removed = store.removeWatchlistItem(sym);
    if (!removed) {
      res.status(404).json({ error: `觀察清單中找不到 ${sym}`, code: 'NOT_FOUND' });
      return;
    }
    await simProvider.removeSymbol(sym);
    await fugleProvider.removeSymbol(sym);
    res.json({ deleted: true, symbol: sym });
  });

  app.post('/api/import/watchlist', async (req, res) => {
    const parsed = parsePremarketWatchlist(req.body);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error ?? '無效的觀察清單 JSON 格式', code: 'INVALID_IMPORT' });
      return;
    }
    const added: string[] = [];
    const skipped: string[] = [];

    for (const entry of parsed.entries) {
      if (store.hasWatchlistSymbol(entry.symbol)) {
        skipped.push(entry.symbol);
        continue;
      }
      const item = store.addWatchlistItem({
        symbol: entry.symbol,
        name: getKnownStockName(entry.symbol),
        category: entry.primaryCategory,
      });
      await simProvider.addSymbol(entry.symbol, item.name);
      await fugleProvider.addSymbol(entry.symbol);
      added.push(entry.symbol);
    }

    res.json({
      added,
      skipped,
      items: store.getWatchlist(),
    });
  });

  // ---- Targets ----

  app.get('/api/targets', (req, res) => {
    const symbolQuery = typeof req.query.symbol === 'string' ? req.query.symbol : undefined;
    res.json({ targets: store.getTargets(symbolQuery) });
  });

  app.post('/api/targets', (req, res) => {
    const body = (req.body ?? {}) as {
      symbol?: unknown;
      type?: unknown;
      condition?: unknown;
      targetPrice?: unknown;
      enabled?: unknown;
      note?: unknown;
    };

    const sym = normalizeTwseSymbol(body.symbol);
    if (!sym || !isValidTwseSymbol(sym)) {
      res.status(400).json({ error: '無效的股票代號', code: 'INVALID_SYMBOL' });
      return;
    }

    const type = typeof body.type === 'string' ? (body.type as TargetType) : 'custom';
    if (!VALID_TARGET_TYPES.has(type)) {
      res.status(400).json({ error: '無效的目標類型', code: 'INVALID_TARGET_TYPE' });
      return;
    }

    const condition =
      typeof body.condition === 'string' ? (body.condition as TargetCondition) : 'gte';
    if (!VALID_CONDITIONS.has(condition)) {
      res.status(400).json({ error: '觸發條件必須為 gte 或 lte', code: 'INVALID_CONDITION' });
      return;
    }

    const rawPrice = Number(body.targetPrice);
    if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
      res.status(400).json({ error: '目標價必須為大於 0 的有效數字', code: 'INVALID_PRICE' });
      return;
    }

    const snappedPrice = snapToTick(rawPrice, 'nearest');
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;
    const note = typeof body.note === 'string' ? body.note.trim() : undefined;

    const target = store.createTarget({
      symbol: sym,
      type,
      condition,
      targetPrice: snappedPrice,
      enabled,
      note,
    });

    // Reset edge-detection entry for new rule
    delete previousMetByRuleId[target.id];

    res.status(201).json({ target });
  });

  app.put('/api/targets/:id', (req, res) => {
    const id = req.params.id;
    const existing = store.getTargetById(id);
    if (!existing) {
      res.status(404).json({ error: '找不到指定的目標價規則', code: 'NOT_FOUND' });
      return;
    }

    const body = (req.body ?? {}) as {
      type?: unknown;
      condition?: unknown;
      targetPrice?: unknown;
      enabled?: unknown;
      note?: unknown;
      triggeredAt?: unknown;
      acknowledged?: unknown;
    };

    const patch: Parameters<DashboardStore['updateTarget']>[1] = {};

    if (body.type !== undefined) {
      if (typeof body.type !== 'string' || !VALID_TARGET_TYPES.has(body.type as TargetType)) {
        res.status(400).json({ error: '無效的目標類型', code: 'INVALID_TARGET_TYPE' });
        return;
      }
      patch.type = body.type as TargetType;
    }

    if (body.condition !== undefined) {
      if (
        typeof body.condition !== 'string' ||
        !VALID_CONDITIONS.has(body.condition as TargetCondition)
      ) {
        res.status(400).json({ error: '觸發條件必須為 gte 或 lte', code: 'INVALID_CONDITION' });
        return;
      }
      patch.condition = body.condition as TargetCondition;
    }

    if (body.targetPrice !== undefined) {
      const rawPrice = Number(body.targetPrice);
      if (!Number.isFinite(rawPrice) || rawPrice <= 0) {
        res.status(400).json({ error: '目標價必須為大於 0 的有效數字', code: 'INVALID_PRICE' });
        return;
      }
      patch.targetPrice = snapToTick(rawPrice, 'nearest');
    }

    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled 必須為布林值', code: 'INVALID_ENABLED' });
        return;
      }
      patch.enabled = body.enabled;
    }

    if (body.note !== undefined) {
      patch.note = typeof body.note === 'string' ? body.note.trim() : '';
    }

    if (body.triggeredAt !== undefined) {
      if (body.triggeredAt === null) {
        patch.triggeredAt = null;
        patch.acknowledged = false;
        // Re-arm edge detector so next matching tick can fire
        delete previousMetByRuleId[id];
        delete lastAlertAtByRuleId[id];
      } else if (typeof body.triggeredAt === 'number' && Number.isFinite(body.triggeredAt)) {
        patch.triggeredAt = body.triggeredAt;
      } else {
        res.status(400).json({ error: 'triggeredAt 必須為時間戳或 null', code: 'INVALID_TRIGGERED_AT' });
        return;
      }
    }

    if (typeof body.acknowledged === 'boolean') {
      patch.acknowledged = body.acknowledged;
    }

    const target = store.updateTarget(id, patch);
    res.json({ target });
  });

  app.delete('/api/targets/:id', (req, res) => {
    const id = req.params.id;
    const removed = store.deleteTarget(id);
    if (!removed) {
      res.status(404).json({ error: '找不到指定的目標價規則', code: 'NOT_FOUND' });
      return;
    }
    delete previousMetByRuleId[id];
    delete lastAlertAtByRuleId[id];
    res.json({ deleted: true, id });
  });

  // ---- Quotes & Candles ----

  app.get('/api/quotes', (_req, res) => {
    res.json({
      mode: activeMode,
      quotes: activeProvider.getQuotes(),
    });
  });

  app.get('/api/candles/:symbol', async (req, res) => {
    const sym = req.params.symbol.trim().toUpperCase();
    if (!isValidTwseSymbol(sym)) {
      res.json({ symbol: sym, candles: [] });
      return;
    }
    let candles = activeProvider.getCandles(sym);
    if (candles.length === 0 && activeProvider.fetchCandles) {
      candles = await activeProvider.fetchCandles(sym);
    }
    res.json({ symbol: sym, candles });
  });

  // ---- Alerts ----

  app.get('/api/alerts', (_req, res) => {
    res.json({ alerts: store.getAlerts() });
  });

  app.post('/api/alerts/:id/ack', (req, res) => {
    const alert = store.acknowledgeAlert(req.params.id);
    if (!alert) {
      res.status(404).json({ error: '找不到指定的警示紀錄', code: 'NOT_FOUND' });
      return;
    }
    res.json({ alert });
  });

  app.delete('/api/alerts', (_req, res) => {
    store.clearAlerts();
    res.json({ cleared: true });
  });

  // ---- Demo Simulator Controls ----

  app.post('/api/sim/control', (req, res) => {
    const body = (req.body ?? {}) as {
      running?: unknown;
      speed?: unknown;
      reset?: unknown;
    };

    if (body.speed !== undefined) {
      if (body.speed !== 1 && body.speed !== 2 && body.speed !== 5) {
        res.status(400).json({ error: '模擬倍速僅支援 1、2 或 5', code: 'INVALID_SPEED' });
        return;
      }
      simProvider.setSimSpeed(body.speed as SimSpeed);
    }

    if (body.running !== undefined) {
      if (typeof body.running !== 'boolean') {
        res.status(400).json({ error: 'running 必須為布林值', code: 'INVALID_RUNNING' });
        return;
      }
      simProvider.setSimRunning(body.running);
    }

    if (body.reset === true) {
      previousMetByRuleId = {};
      lastAlertAtByRuleId = {};
      simProvider.reset();
    }

    res.json(simProvider.getSimState());
  });

  app.post('/api/sim/trigger-price', (req, res) => {
    if (activeMode !== 'demo') {
      res.status(400).json({
        error: '僅模擬模式 (demo) 支援指定觸發價測試',
        code: 'DEMO_ONLY',
      });
      return;
    }

    const body = (req.body ?? {}) as { symbol?: unknown; price?: unknown };
    const sym = normalizeTwseSymbol(body.symbol);
    const price = Number(body.price);
    if (!sym || !Number.isFinite(price) || price <= 0) {
      res.status(400).json({
        error: '請提供有效的股票代號與大於 0 的價格',
        code: 'INVALID_TRIGGER_PARAMS',
      });
      return;
    }

    if (!simProvider.getQuote(sym)) {
      res.status(400).json({
        error: `股票 ${sym} 尚未加入觀察清單`,
        code: 'SYMBOL_NOT_WATCHED',
      });
      return;
    }

    // Capture alerts emitted during triggerPrice synchronously via listener
    const beforeAlerts = store.getAlerts();
    const beforeIds = new Set(beforeAlerts.map((a) => a.id));

    const quote = simProvider.triggerPrice(sym, price);
    if (!quote) {
      res.status(400).json({ error: '無法套用指定價格', code: 'TRIGGER_FAILED' });
      return;
    }

    const afterAlerts = store.getAlerts();
    const triggeredAlerts = afterAlerts.filter((a) => !beforeIds.has(a.id));

    res.json({ quote, triggeredAlerts });
  });

  // ---- TWSE Pulse Watchlist Sync Endpoints ----

  app.get('/api/pulse/snapshot', (_req, res) => {
    const snapshot = loadPulseSnapshot();
    res.json({
      snapshot,
      pulseSyncedDate: store.getPulseSyncedDate(),
    });
  });

  app.post('/api/pulse/sync', async (_req, res) => {
    const snapshot = loadPulseSnapshot();
    if (!snapshot) {
      res.status(404).json({
        error: '找不到有效的 TWSE Pulse 潛力股快照檔',
        code: 'PULSE_SNAPSHOT_NOT_FOUND',
      });
      return;
    }

    registerPulseCatalog(snapshot);
    const applied = store.applyPulseSnapshot(snapshot);
    previousMetByRuleId = {};
    lastAlertAtByRuleId = {};
    await syncSymbolsToProviders();
    simProvider.reset();

    // Strictly preserve fugleApiKeyInMemory and activeMode
    res.json({
      applied: true,
      tradingDate: applied.tradingDate,
      watchlistCount: applied.watchlist.length,
      targetCount: applied.targets.length,
      watchlist: applied.watchlist,
      targets: applied.targets,
      quotes: activeProvider.getQuotes(),
    });
  });

  // ---- Static Frontend (client/dist) ----

  const distDir =
    options.clientDistDir ?? path.resolve(__dirname, '../../client/dist');

  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') {
        next();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        next();
      }
    });
  }

  // Fallback 404 for unknown API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API 端點不存在', code: 'NOT_FOUND' });
  });

  const start = async (port = 3001, host = '127.0.0.1') => {
    await syncSymbolsToProviders();
    if (options.autoStartProvider !== false) {
      await activeProvider.start();
    }
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.removeListener('error', reject);
        resolve();
      });
    });
    const addr = httpServer.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : port;
    return { port: boundPort, url: `http://${host}:${boundPort}` };
  };

  const stop = async () => {
    await simProvider.stop();
    await fugleProvider.stop();
    await wsHub.close();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  };

  return {
    app,
    httpServer,
    wsHub,
    store,
    simProvider,
    fugleProvider,
    getActiveProvider: () => activeProvider,
    start,
    stop,
  };
}
