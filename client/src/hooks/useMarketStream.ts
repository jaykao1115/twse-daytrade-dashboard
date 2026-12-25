import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_FEE_DISCOUNT,
  DEFAULT_V6_GUARDRAILS,
  type AlertEvent,
  type AppConfigResponse,
  type CreateTargetRequest,
  type DataSourceMode,
  type FugleStatus,
  type IntradayCandle,
  type PulseSyncMeta,
  type QuoteSnapshot,
  type ServerToClientMessage,
  type SimControlRequest,
  type SimSpeed,
  type TargetPriceRule,
  type UpdateConfigRequest,
  type UpdateTargetRequest,
  type WatchlistItem,
} from '@twse/shared';
import { apiClient } from '../api/client';
import { BrowserMarketEngine } from '../standalone/browserMarketEngine';

export const IS_PAGES_MODE = import.meta.env.VITE_PAGES_MODE === 'true';

export interface MarketStreamState {
  connected: boolean;
  loading: boolean;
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
  toasts: AlertEvent[];
  flashingSymbols: Record<string, number>;
  pulseMeta: PulseSyncMeta;
}

const DEFAULT_PULSE_META: PulseSyncMeta = {
  tradingDate: null,
  syncedAt: null,
  source: null,
};

const DEFAULT_FUGLE_STATUS: FugleStatus = {
  configured: false,
  wsSlotsUsed: 0,
  wsSlotsMax: 5,
  rateLimitRemaining: null,
  lastError: null,
};

const DEFAULT_CONFIG: AppConfigResponse = {
  mode: 'demo',
  fugleKeyConfigured: false,
  fugleKeyMasked: null,
  simRunning: true,
  simSpeed: 1,
  feeDiscount: DEFAULT_FEE_DISCOUNT,
  v6Guardrails: { ...DEFAULT_V6_GUARDRAILS },
};

export function useMarketStream(onAlertFired?: (alert: AlertEvent) => void) {
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<DataSourceMode>('demo');
  const [config, setConfig] = useState<AppConfigResponse>(DEFAULT_CONFIG);
  const [fugleStatus, setFugleStatus] = useState<FugleStatus>(DEFAULT_FUGLE_STATUS);
  const [simRunning, setSimRunning] = useState(true);
  const [simSpeed, setSimSpeed] = useState<SimSpeed>(1);
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [quotes, setQuotes] = useState<Record<string, QuoteSnapshot>>({});
  const [candles, setCandles] = useState<Record<string, IntradayCandle[]>>({});
  const [targets, setTargets] = useState<TargetPriceRule[]>([]);
  const [alerts, setAlerts] = useState<AlertEvent[]>([]);
  const [toasts, setToasts] = useState<AlertEvent[]>([]);
  const [flashingSymbols, setFlashingSymbols] = useState<Record<string, number>>({});
  const [pulseMeta, setPulseMeta] = useState<PulseSyncMeta>(DEFAULT_PULSE_META);

  const onAlertRef = useRef(onAlertFired);
  onAlertRef.current = onAlertFired;
  const engineRef = useRef<BrowserMarketEngine | null>(null);
  const wsInitReceivedRef = useRef(false);

  const pushToast = useCallback((alert: AlertEvent) => {
    setToasts((prev) => {
      if (prev.some((a) => a.id === alert.id)) return prev;
      return [alert, ...prev].slice(0, 4);
    });
    setFlashingSymbols((prev) => ({ ...prev, [alert.symbol]: Date.now() }));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((a) => a.id !== alert.id));
    }, 6000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const refreshConfig = useCallback(async () => {
    if (IS_PAGES_MODE) return;
    try {
      const cfg = await apiClient.getConfig();
      setConfig(cfg);
      setMode(cfg.mode);
      setSimRunning(cfg.simRunning);
      setSimSpeed(cfg.simSpeed);
    } catch {
      // handled by WS / retry
    }
  }, []);

  const refreshAllRest = useCallback(async () => {
    if (IS_PAGES_MODE) return;
    try {
      const [cfg, wl, tg, q, al, health] = await Promise.all([
        apiClient.getConfig(),
        apiClient.getWatchlist(),
        apiClient.getTargets(),
        apiClient.getQuotes(),
        apiClient.getAlerts(),
        apiClient.getHealth(),
      ]);
      setConfig(cfg);
      setMode(cfg.mode);
      setSimRunning(cfg.simRunning);
      setSimSpeed(cfg.simSpeed);
      setFugleStatus(health.fugle);
      if (!wsInitReceivedRef.current) {
        setWatchlist(wl.items);
        setTargets(tg.targets);
        setAlerts(al.alerts);
      }
      setQuotes((prev) => {
        const merged: Record<string, QuoteSnapshot> = { ...prev };
        for (const [sym, incoming] of Object.entries(q.quotes)) {
          const existing = merged[sym];
          if (!existing || incoming.timestamp >= existing.timestamp) {
            merged[sym] = incoming;
          }
        }
        return merged;
      });
      void apiClient
        .getPulseSnapshot()
        .then((pulse) => {
          if (pulse.pulseSyncedDate) {
            setPulseMeta({
              tradingDate: pulse.pulseSyncedDate,
              syncedAt: null,
              source: pulse.snapshot?.source ?? 'twse-pulse',
            });
          }
        })
        .catch(() => {
          // optional endpoint
        });
    } finally {
      setLoading(false);
    }
  }, []);

  // Boot: GitHub Pages standalone BrowserMarketEngine OR Server REST + WS
  useEffect(() => {
    if (IS_PAGES_MODE) {
      const engine = new BrowserMarketEngine(
        (snap) => {
          setConnected(snap.connected);
          setMode(snap.mode);
          setConfig(snap.config);
          setFugleStatus(snap.fugleStatus);
          setSimRunning(snap.simRunning);
          setSimSpeed(snap.simSpeed);
          setWatchlist(snap.watchlist);
          setQuotes(snap.quotes);
          setCandles(snap.candles);
          setTargets(snap.targets);
          setAlerts(snap.alerts);
          setPulseMeta(snap.pulseMeta);
          setLoading(false);
        },
        (alert) => {
          pushToast(alert);
          onAlertRef.current?.(alert);
        },
      );
      engineRef.current = engine;
      engine.start();
      return () => {
        engine.stop();
        engineRef.current = null;
      };
    }

    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;

    void refreshAllRest();

    const connect = () => {
      if (!active) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws`;

      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (!active) return;
        attempt = 0;
        setConnected(true);
        if (pingTimer !== null) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25_000);
      };

      ws.onmessage = (event) => {
        if (!active) return;
        let msg: ServerToClientMessage;
        try {
          msg = JSON.parse(String(event.data)) as ServerToClientMessage;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'init':
            wsInitReceivedRef.current = true;
            setMode(msg.mode);
            setQuotes(msg.quotes);
            setCandles(msg.candles);
            setWatchlist(msg.watchlist);
            setTargets(msg.targets);
            setAlerts(msg.alerts);
            setSimRunning(msg.simRunning);
            setSimSpeed(msg.simSpeed);
            setFugleStatus(msg.fugleStatus);
            setLoading(false);
            void refreshConfig();
            break;

          case 'quote':
            setQuotes((prev) => ({ ...prev, [msg.data.symbol]: msg.data }));
            break;

          case 'candle':
            setCandles((prev) => {
              const list = prev[msg.symbol] ?? [];
              const last = list[list.length - 1];
              let next: IntradayCandle[];
              if (last && last.time === msg.data.time) {
                next = [...list.slice(0, -1), msg.data];
              } else {
                next = [...list, msg.data].slice(-270);
              }
              return { ...prev, [msg.symbol]: next };
            });
            break;

          case 'alert':
            setAlerts((prev) => {
              if (prev.some((a) => a.id === msg.data.id)) return prev;
              return [msg.data, ...prev].slice(0, 200);
            });
            setTargets((prev) =>
              prev.map((t) =>
                t.id === msg.data.ruleId
                  ? { ...t, triggeredAt: msg.data.timestamp }
                  : t,
              ),
            );
            pushToast(msg.data);
            onAlertRef.current?.(msg.data);
            break;

          case 'status':
            setMode(msg.mode);
            setSimRunning(msg.simRunning);
            setSimSpeed(msg.simSpeed);
            setFugleStatus(msg.fugleStatus);
            setConfig((prev) => ({
              ...prev,
              mode: msg.mode,
              simRunning: msg.simRunning,
              simSpeed: msg.simSpeed,
              fugleKeyConfigured: msg.fugleStatus.configured,
            }));
            break;

          case 'pong':
            break;
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setConnected(false);
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        scheduleReconnect();
      };

      ws.onerror = () => {
        // close event follows
      };
    };

    const scheduleReconnect = () => {
      if (!active || reconnectTimer !== null) return;
      const delay = Math.min(10_000, 1000 * 2 ** attempt);
      attempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      ws?.close();
    };
  }, [pushToast, refreshAllRest, refreshConfig]);

  // ---- Mutations ----

  const addSymbol = useCallback(async (symbol: string, name?: string) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.addSymbol(symbol, name);
    }
    const res = await apiClient.addWatchlist({ symbol, name });
    setWatchlist((prev) =>
      prev.some((w) => w.symbol === res.item.symbol) ? prev : [...prev, res.item],
    );
    const [qRes, cRes] = await Promise.all([
      apiClient.getQuotes(),
      apiClient.getCandles(res.item.symbol).catch(() => ({ symbol: res.item.symbol, candles: [] })),
    ]);
    setQuotes(qRes.quotes);
    setCandles((prev) => ({ ...prev, [cRes.symbol]: cRes.candles }));
    return res.item;
  }, []);

  const removeSymbol = useCallback(async (symbol: string) => {
    if (IS_PAGES_MODE && engineRef.current) {
      engineRef.current.removeSymbol(symbol);
      return;
    }
    await apiClient.deleteWatchlist(symbol);
    setWatchlist((prev) => prev.filter((w) => w.symbol !== symbol));
    setTargets((prev) => prev.filter((t) => t.symbol !== symbol));
    setQuotes((prev) => {
      const next = { ...prev };
      delete next[symbol];
      return next;
    });
  }, []);

  const importWatchlist = useCallback(async (payload: unknown) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.importWatchlist(payload);
    }
    const res = await apiClient.importWatchlist(payload);
    setWatchlist(res.items);
    const qRes = await apiClient.getQuotes();
    setQuotes(qRes.quotes);
    return res;
  }, []);

  const createTarget = useCallback(async (body: CreateTargetRequest) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.createTarget(body);
    }
    const res = await apiClient.createTarget(body);
    setTargets((prev) => [...prev, res.target]);
    return res.target;
  }, []);

  const updateTarget = useCallback(async (id: string, body: UpdateTargetRequest) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.updateTarget(id, body);
    }
    const res = await apiClient.updateTarget(id, body);
    setTargets((prev) => prev.map((t) => (t.id === id ? res.target : t)));
    return res.target;
  }, []);

  const deleteTarget = useCallback(async (id: string) => {
    if (IS_PAGES_MODE && engineRef.current) {
      engineRef.current.deleteTarget(id);
      return;
    }
    await apiClient.deleteTarget(id);
    setTargets((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const ackAlert = useCallback(async (id: string) => {
    if (IS_PAGES_MODE && engineRef.current) {
      engineRef.current.ackAlert(id);
      return;
    }
    const res = await apiClient.ackAlert(id);
    setAlerts((prev) => prev.map((a) => (a.id === id ? res.alert : a)));
  }, []);

  const clearAlerts = useCallback(async () => {
    if (IS_PAGES_MODE && engineRef.current) {
      engineRef.current.clearAlerts();
      setToasts([]);
      return;
    }
    await apiClient.clearAlerts();
    setAlerts([]);
    setToasts([]);
  }, []);

  const updateConfig = useCallback(async (body: UpdateConfigRequest) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.updateConfig(body);
    }
    const cfg = await apiClient.updateConfig(body);
    setConfig(cfg);
    setMode(cfg.mode);
    setSimRunning(cfg.simRunning);
    setSimSpeed(cfg.simSpeed);
    const [qRes, health] = await Promise.all([
      apiClient.getQuotes(),
      apiClient.getHealth(),
    ]);
    setQuotes(qRes.quotes);
    setFugleStatus(health.fugle);
    return cfg;
  }, []);

  const controlSim = useCallback(async (body: SimControlRequest) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.controlSim(body);
    }
    const res = await apiClient.controlSim(body);
    setSimRunning(res.simRunning);
    setSimSpeed(res.simSpeed);
    if (body.reset) {
      const qRes = await apiClient.getQuotes();
      setQuotes(qRes.quotes);
    }
    return res;
  }, []);

  const triggerSimPrice = useCallback(async (symbol: string, price: number) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.triggerSimPrice(symbol, price);
    }
    const res = await apiClient.triggerSimPrice({ symbol, price });
    setQuotes((prev) => ({ ...prev, [symbol]: res.quote }));
    if (res.triggeredAlerts.length > 0) {
      setAlerts((prev) => {
        const existing = new Set(prev.map((a) => a.id));
        const fresh = res.triggeredAlerts.filter((a) => !existing.has(a.id));
        return [...fresh, ...prev].slice(0, 200);
      });
      const tg = await apiClient.getTargets();
      setTargets(tg.targets);
    }
    return res;
  }, []);

  const fetchCandles = useCallback(async (symbol: string) => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.getSnapshot().candles[symbol] ?? [];
    }
    const res = await apiClient.getCandles(symbol);
    setCandles((prev) => ({ ...prev, [res.symbol]: res.candles }));
    return res.candles;
  }, []);

  const syncPulseWatchlist = useCallback(async () => {
    if (IS_PAGES_MODE && engineRef.current) {
      return engineRef.current.syncPulseSnapshot({ force: true });
    }
    const res = await apiClient.syncPulseWatchlist();
    setWatchlist(res.watchlist);
    setTargets(res.targets);
    setQuotes(res.quotes);
    setCandles({});
    setPulseMeta({
      tradingDate: res.tradingDate,
      syncedAt: Date.now(),
      source: 'twse-pulse',
    });
    return {
      applied: res.applied,
      tradingDate: res.tradingDate,
      watchlistCount: res.watchlistCount,
      targetCount: res.targetCount,
    };
  }, []);

  return {
    state: {
      connected,
      loading,
      mode,
      config,
      fugleStatus,
      simRunning,
      simSpeed,
      watchlist,
      quotes,
      candles,
      targets,
      alerts,
      toasts,
      flashingSymbols,
      pulseMeta,
    } satisfies MarketStreamState,
    actions: {
      addSymbol,
      removeSymbol,
      importWatchlist,
      createTarget,
      updateTarget,
      deleteTarget,
      ackAlert,
      clearAlerts,
      updateConfig,
      controlSim,
      triggerSimPrice,
      fetchCandles,
      dismissToast,
      syncPulseWatchlist,
    },
  };
}
