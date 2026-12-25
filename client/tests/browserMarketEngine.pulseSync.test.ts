// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PulseWatchlistSnapshot } from '@twse/shared';
import { BrowserMarketEngine } from '../src/standalone/browserMarketEngine';

const STORAGE_KEY = 'twse-daytrade-pages-v1';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(payload: string): void {
    this.sent.push(payload);
  }

  close(): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }

  triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  triggerMessage(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

function makePulseSnapshot(tradingDate: string, symbols: string[]): PulseWatchlistSnapshot {
  return {
    version: 1,
    source: 'twse-pulse',
    tradingDate,
    rocTradeDate: '115/12/24',
    session: 'postmarket',
    generatedAt: `${tradingDate}T10:08:00.000Z`,
    sourceUrl: 'https://jaykao1115.github.io/twse-pulse/data/latest.json',
    watchlist: symbols.map((symbol, idx) => ({
      symbol,
      name: `潛力股${symbol}`,
      referencePrice: 50 + idx * 10,
      prevHigh: 52 + idx * 10,
      prevLow: 49 + idx * 10,
      prevOpen: 50 + idx * 10,
      changePct: 2.4,
      volumeLots: 15000 - idx * 500,
      score: 86 - idx,
      scoreBreakdown: [],
      monthlyBias: 4.2,
      mainForce5dLots: 8000,
      whale400CumDiffPp: 1.1,
      badges: ['主力大戶共振'],
      rank: idx + 1,
      note: `Pulse #${idx + 1} (${86 - idx}分) 主力大戶共振`,
    })),
    targets: [
      {
        id: `pulse-${tradingDate}-${symbols[0]}-breakout`,
        symbol: symbols[0]!,
        type: 'breakout',
        condition: 'gte',
        targetPrice: 52.5,
        enabled: true,
        note: '突破監控',
        triggeredAt: null,
        acknowledged: false,
        createdAt: 1700000000000,
      },
      {
        id: `pulse-${tradingDate}-${symbols[0]}-support`,
        symbol: symbols[0]!,
        type: 'entry_long',
        condition: 'lte',
        targetPrice: 49,
        enabled: true,
        note: '回測支撐',
        triggeredAt: null,
        acknowledged: false,
        createdAt: 1700000000001,
      },
    ],
  };
}

describe('BrowserMarketEngine — TWSE Pulse daily auto-sync & manual sync', () => {
  const originalFetch = globalThis.fetch;
  const originalWs = globalThis.WebSocket;

  beforeEach(() => {
    window.localStorage.clear();
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.stubGlobal('fetch', originalFetch);
    vi.stubGlobal('WebSocket', originalWs);
    vi.restoreAllMocks();
  });

  it('auto-syncs on fresh boot in DEMO mode and updates quotes/targets/localStorage', async () => {
    const snap = makePulseSnapshot('2026-12-24', ['2851', '2609', '2548', '5388', '2317', '3036']);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => snap,
      }),
    );

    const engine = new BrowserMarketEngine(() => {}, () => {});
    engine.start();
    // Wait for async syncPulseSnapshot triggered in start()
    await vi.waitFor(() => {
      expect(engine.getSnapshot().pulseMeta.tradingDate).toBe('2026-12-24');
    });

    const cur = engine.getSnapshot();
    expect(cur.watchlist.map((w) => w.symbol)).toEqual(['2851', '2609', '2548', '5388', '2317', '3036']);
    expect(cur.targets).toHaveLength(2);
    expect(cur.quotes['2851']?.referencePrice).toBe(50);
    expect(cur.quotes['2851']?.source).toBe('demo');

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    expect(stored.pulseSyncedDate).toBe('2026-12-24');
    engine.stop();
  });

  it('auto-syncs over stale localStorage while preserving fugleKey, LIVE mode, feeDiscount, and re-subscribing Fugle WS to top 5', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        watchlist: [{ symbol: '2330', name: '台積電', addedAt: 1000, category: 'daytrade' }],
        targets: [],
        alerts: [],
        feeDiscount: 0.28,
        v6Guardrails: {
          noNewEntryAfter: '12:30',
          forceExitWarningAt: '13:00',
          maxDailyLossTwd: 5000,
        },
        mode: 'live',
        fugleKey: 'FUGLE_KEEP_SECRET_9999',
        pulseSyncedDate: '2026-12-20',
      }),
    );

    const newerSnap = makePulseSnapshot('2026-12-24', ['2851', '2609', '2548', '5388', '2317', '3036']);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => newerSnap,
      }),
    );

    const engine = new BrowserMarketEngine(() => {}, () => {});
    engine.start();

    // Authenticate MockWebSocket so reconcileFugleSubs sends subscribe frames
    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    ws.triggerMessage({ event: 'authenticated', data: { message: 'ok' } });

    await vi.waitFor(() => {
      expect(engine.getSnapshot().pulseMeta.tradingDate).toBe('2026-12-24');
    });

    const cur = engine.getSnapshot();
    expect(cur.mode).toBe('live');
    expect(cur.config.fugleKeyConfigured).toBe(true);
    expect(cur.config.fugleKeyMasked).toBe('FUGL****9999');
    expect(cur.config.feeDiscount).toBe(0.28);
    expect(cur.watchlist.map((w) => w.symbol)).toEqual(['2851', '2609', '2548', '5388', '2317', '3036']);
    // LIVE mode must NEVER seed fake demo quotes
    expect(Object.keys(cur.quotes)).toHaveLength(0);

    // Fugle WS subscribed to top 5 new Pulse symbols
    const subSymbols = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.event === 'subscribe')
      .map((m) => m.data.symbol);
    expect(subSymbols).toContain('2851');
    expect(subSymbols).toContain('2609');
    expect(subSymbols).toContain('2548');
    expect(subSymbols).toContain('5388');
    expect(subSymbols).toContain('2317');
    expect(subSymbols).not.toContain('3036'); // capped at MAX_WS_SLOTS = 5

    // Raw fugleKey still persisted in localStorage
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    expect(stored.fugleKey).toBe('FUGLE_KEEP_SECRET_9999');
    expect(stored.mode).toBe('live');
    expect(stored.pulseSyncedDate).toBe('2026-12-24');
    engine.stop();
  });

  it('enforces same-day idempotency on reload and allows one-click force manual sync', async () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        watchlist: [
          { symbol: '2851', name: '中再保', addedAt: 1000, category: 'daytrade' },
          { symbol: '2881', name: '富邦金', addedAt: 2000, category: 'manual' },
        ],
        targets: [],
        alerts: [],
        feeDiscount: 0.35,
        v6Guardrails: {
          noNewEntryAfter: '12:30',
          forceExitWarningAt: '13:00',
          maxDailyLossTwd: 3000,
        },
        mode: 'demo',
        fugleKey: 'FUGLE_STAY_1234',
        pulseSyncedDate: '2026-12-24',
      }),
    );

    const sameDaySnap = makePulseSnapshot('2026-12-24', ['2851', '2609', '2548', '5388']);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => sameDaySnap,
      }),
    );

    const engine = new BrowserMarketEngine(() => {}, () => {});
    const autoRes = await engine.syncPulseSnapshot({ force: false });
    expect(autoRes.applied).toBe(false);
    // Custom edit ('2881') preserved
    expect(engine.getSnapshot().watchlist.map((w) => w.symbol)).toEqual(['2851', '2881']);

    // One-click manual sync with force: true overwrites watchlist while preserving key & feeDiscount
    const manualRes = await engine.syncPulseSnapshot({ force: true });
    expect(manualRes.applied).toBe(true);
    const cur = engine.getSnapshot();
    expect(cur.watchlist.map((w) => w.symbol)).toEqual(['2851', '2609', '2548', '5388']);
    expect(cur.targets).toHaveLength(2);
    expect(cur.config.fugleKeyMasked).toBe('FUGL****1234');
    expect(cur.config.feeDiscount).toBe(0.35);
    engine.stop();
  });

  it('falls back gracefully without throwing when snapshot fetch fails or returns malformed JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network down')));
    const engine = new BrowserMarketEngine(() => {}, () => {});
    const res = await engine.syncPulseSnapshot({ force: false });
    expect(res.applied).toBe(false);
    expect(engine.getSnapshot().watchlist.some((w) => w.symbol === '2330')).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ version: 99, bad: true }),
      }),
    );
    const badRes = await engine.syncPulseSnapshot({ force: true });
    expect(badRes.applied).toBe(false);
    engine.stop();
  });

  it('unsubscribes evicted symbols when delayed Fugle subscribed acks arrive after 0-overlap Pulse sync (1D-iii)', async () => {
    const oldSymbols = ['2330', '2317', '2454', '2603', '2382'];
    const newSymbols = ['2851', '2609', '2548', '5388', '3036'];

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        watchlist: oldSymbols.map((symbol, idx) => ({
          symbol,
          name: `舊股${symbol}`,
          addedAt: 1000 + idx,
          category: 'daytrade',
        })),
        targets: [],
        alerts: [],
        feeDiscount: 0.28,
        v6Guardrails: {
          noNewEntryAfter: '12:30',
          forceExitWarningAt: '13:00',
          maxDailyLossTwd: 5000,
        },
        mode: 'live',
        fugleKey: 'FUGLE_LIVE_KEY_1234',
        pulseSyncedDate: '2026-12-20',
      }),
    );

    const pulseSnap = makePulseSnapshot('2026-12-24', newSymbols);
    let resolveFetch!: (val: unknown) => void;
    const fetchPromise = new Promise((resolve) => {
      resolveFetch = resolve;
    });
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(fetchPromise));

    const engine = new BrowserMarketEngine(() => {}, () => {});
    engine.start();

    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    ws.triggerMessage({ event: 'authenticated', data: { message: 'ok' } });

    // Old 5 symbols are now in-flight (fuglePendingSubs), no subscribed ack yet
    const initialSubs = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.event === 'subscribe')
      .map((m) => m.data.symbol);
    expect(initialSubs).toEqual(oldSymbols);

    // 0-overlap Pulse sync resolves while old 5 are still pending
    resolveFetch({
      ok: true,
      json: async () => pulseSnap,
    });
    await vi.waitFor(() => {
      expect(engine.getSnapshot().pulseMeta.tradingDate).toBe('2026-12-24');
    });

    // Delayed subscribed acks arrive for the evicted old 5 symbols
    for (const sym of oldSymbols) {
      ws.triggerMessage({ event: 'subscribed', data: { symbol: sym, id: `sub-${sym}` } });
    }
    // Subscribed acks arrive for the new 5 Pulse symbols
    for (const sym of newSymbols) {
      ws.triggerMessage({ event: 'subscribed', data: { symbol: sym, id: `sub-${sym}` } });
    }

    const cur = engine.getSnapshot();
    expect(cur.fugleStatus.wsSlotsUsed).toBe(5);

    const unsubIds = ws.sent
      .map((s) => JSON.parse(s))
      .filter((m) => m.event === 'unsubscribe')
      .map((m) => m.data.id);
    expect(unsubIds).toEqual(oldSymbols.map((sym) => `sub-${sym}`));
    engine.stop();
  });

  it('does not mutate state, localStorage, or emit onChange when stop() is called while res.json() is in flight (1C-ii)', async () => {
    const snap = makePulseSnapshot('2026-12-24', ['2851', '2609', '2548', '5388']);
    let resolveJson!: (val: unknown) => void;
    const jsonPromise = new Promise((resolve) => {
      resolveJson = resolve;
    });
    let fetchResolved = false;

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => {
        fetchResolved = true;
        return {
          ok: true,
          json: () => jsonPromise,
        };
      }),
    );

    let emitCount = 0;
    const engine = new BrowserMarketEngine(
      () => {
        emitCount += 1;
      },
      () => {},
    );
    engine.start();

    await vi.waitFor(() => {
      expect(fetchResolved).toBe(true);
    });

    // Record state right before stop()
    const watchlistBeforeStop = engine.getSnapshot().watchlist.map((w) => w.symbol);
    const storedBeforeStop = window.localStorage.getItem(STORAGE_KEY);
    const emitsBeforeStop = emitCount;

    // Stop engine while res.json() is still pending
    engine.stop();

    // Now resolve res.json() after stop()
    resolveJson(snap);
    await new Promise((r) => setTimeout(r, 20));

    expect(emitCount - emitsBeforeStop).toBe(0);
    expect(engine.getSnapshot().watchlist.map((w) => w.symbol)).toEqual(watchlistBeforeStop);
    expect(engine.getSnapshot().pulseMeta.tradingDate).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(storedBeforeStop);
  });

  it('resolves Pulse stock names via pulseCatalog in importWatchlist()', () => {
    const engine = new BrowserMarketEngine(() => {}, () => {});
    const snap = makePulseSnapshot('2026-12-24', ['2851', '2609']);
    engine.applyPulseSnapshot(snap, { force: true });
    engine.removeSymbol('2851');

    const imported = engine.importWatchlist({
      date: '2026-12-24',
      daytrade: ['2851'],
    });
    expect(imported.added).toEqual(['2851']);
    const item = imported.items.find((w) => w.symbol === '2851');
    expect(item?.name).toBe('潛力股2851');
    engine.stop();
  });
});
