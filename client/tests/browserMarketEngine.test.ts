// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserMarketEngine,
  type BrowserEngineSnapshot,
} from '../src/standalone/browserMarketEngine';

const STORAGE_KEY = 'twse-daytrade-pages-v1';

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  closed = false;

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = MockWebSocket.CLOSED;
  }

  triggerOpen(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  triggerMessage(payload: unknown): void {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.onmessage?.(new MessageEvent('message', { data }));
  }
}

describe('BrowserMarketEngine (GitHub Pages static mode)', () => {
  const OriginalWebSocket = globalThis.WebSocket;
  let activeEngines: BrowserMarketEngine[] = [];

  function createEngine(): {
    engine: BrowserMarketEngine;
    getLatest: () => BrowserEngineSnapshot;
  } {
    let latest: BrowserEngineSnapshot | null = null;
    const engine = new BrowserMarketEngine(
      (snap) => {
        latest = snap;
      },
      () => {},
    );
    activeEngines.push(engine);
    return {
      engine,
      getLatest: () => latest ?? engine.getSnapshot(),
    };
  }

  beforeEach(() => {
    window.localStorage.clear();
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    activeEngines = [];
  });

  afterEach(() => {
    for (const eng of activeEngines) {
      eng.stop();
    }
    activeEngines = [];
    vi.restoreAllMocks();
    vi.stubGlobal('WebSocket', OriginalWebSocket);
  });

  it('starts in demo mode with seeded simulated quotes and no WebSocket connection', () => {
    const { engine } = createEngine();
    engine.start();

    const snap = engine.getSnapshot();
    expect(snap.mode).toBe('demo');
    expect(snap.config.fugleKeyConfigured).toBe(false);
    expect(snap.config.fugleKeyMasked).toBeNull();
    expect(Object.keys(snap.quotes).length).toBeGreaterThan(0);
    expect(snap.quotes['2330']?.source).toBe('demo');
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('persists fugleKey and mode=live to localStorage, masks key in snapshot, and restores live mode across reload without fake demo quotes', () => {
    const secretKey = 'FUGLE_TEST_SECRET_KEY_9988';
    const first = createEngine();
    first.engine.start();

    const updated = first.engine.updateConfig({
      mode: 'live',
      fugleApiKey: secretKey,
    });
    expect(updated.mode).toBe('live');
    expect(updated.fugleKeyConfigured).toBe(true);
    expect(updated.fugleKeyMasked).toBe('FUGL****9988');

    // Snapshot never exposes raw key
    expect(JSON.stringify(first.engine.getSnapshot())).not.toContain(secretKey);

    // Persisted in localStorage
    const rawStored = window.localStorage.getItem(STORAGE_KEY);
    expect(rawStored).toBeTruthy();
    const parsedStored = JSON.parse(rawStored!) as Record<string, unknown>;
    expect(parsedStored.mode).toBe('live');
    expect(parsedStored.fugleKey).toBe(secretKey);

    // Simulate page reload: stop engine #1, create and start engine #2
    first.engine.stop();
    MockWebSocket.instances = [];

    const reloaded = createEngine();
    // Immediately after construction, no fake demo quotes are seeded
    expect(Object.keys(reloaded.engine.getSnapshot().quotes)).toHaveLength(0);
    expect(reloaded.engine.getSnapshot().mode).toBe('live');
    expect(reloaded.engine.getSnapshot().config.fugleKeyConfigured).toBe(true);
    expect(reloaded.engine.getSnapshot().config.fugleKeyMasked).toBe('FUGL****9988');

    reloaded.engine.start();
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    expect(JSON.parse(ws.sent[0]!)).toEqual({
      event: 'auth',
      data: { apikey: secretKey },
    });

    // Authenticate and verify subscriptions + snapshot & live data handling
    ws.triggerMessage({ event: 'authenticated' });
    const subMsgs = ws.sent.slice(1).map((s) => JSON.parse(s) as { event: string; data: { symbol: string } });
    expect(subMsgs).toHaveLength(5);
    expect(subMsgs.every((m) => m.event === 'subscribe')).toBe(true);

    // Market-closed snapshot event
    ws.triggerMessage({
      event: 'snapshot',
      data: {
        symbol: '2330',
        name: '台積電',
        referencePrice: 1000,
        lastPrice: 1020,
        closePrice: 1020,
        avgPrice: 1015,
        total: { tradeVolume: 12345 },
        lastUpdated: 1_700_000_000_000_000,
      },
    });
    expect(reloaded.engine.getSnapshot().quotes['2330']?.source).toBe('live');
    expect(reloaded.engine.getSnapshot().quotes['2330']?.lastPrice).toBe(1020);

    // Market-open live tick data event
    ws.triggerMessage({
      event: 'data',
      data: {
        symbol: '2330',
        lastTrade: { price: 1025, size: 12, time: 1_700_000_060_000_000 },
        total: { tradeVolume: 12357 },
      },
    });
    expect(reloaded.engine.getSnapshot().quotes['2330']?.lastPrice).toBe(1025);
    expect(reloaded.engine.getSnapshot().quotes['2330']?.volume).toBe(12357);
  });

  it('retains fugleKey when switching LIVE -> DEMO and stays in DEMO across reload', () => {
    const secretKey = 'FUGLE_KEEP_KEY_123456';
    const first = createEngine();
    first.engine.start();
    first.engine.updateConfig({ mode: 'live', fugleApiKey: secretKey });
    expect(MockWebSocket.instances).toHaveLength(1);

    const switched = first.engine.updateConfig({ mode: 'demo' });
    expect(switched.mode).toBe('demo');
    expect(switched.fugleKeyConfigured).toBe(true);
    expect(MockWebSocket.instances[0]!.closed).toBe(true);
    expect(first.engine.getSnapshot().quotes['2330']?.source).toBe('demo');

    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY)!) as Record<string, unknown>;
    expect(stored.mode).toBe('demo');
    expect(stored.fugleKey).toBe(secretKey);

    // Reload stays in demo with key configured and no WS opened
    first.engine.stop();
    MockWebSocket.instances = [];

    const reloaded = createEngine();
    reloaded.engine.start();
    expect(reloaded.engine.getSnapshot().mode).toBe('demo');
    expect(reloaded.engine.getSnapshot().config.fugleKeyConfigured).toBe(true);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('clears fugleKey from localStorage and switches back to demo when cleared from live mode', () => {
    const secretKey = 'FUGLE_CLEAR_ME_445566';
    const first = createEngine();
    first.engine.start();
    first.engine.updateConfig({ mode: 'live', fugleApiKey: secretKey });

    const cleared = first.engine.updateConfig({ fugleApiKey: '' });
    expect(cleared.mode).toBe('demo');
    expect(cleared.fugleKeyConfigured).toBe(false);
    expect(cleared.fugleKeyMasked).toBeNull();
    expect(MockWebSocket.instances[0]!.closed).toBe(true);
    expect(first.engine.getSnapshot().quotes['2330']?.source).toBe('demo');

    const rawStored = window.localStorage.getItem(STORAGE_KEY)!;
    expect(rawStored).not.toContain(secretKey);
    const parsedStored = JSON.parse(rawStored) as Record<string, unknown>;
    expect(parsedStored.mode).toBe('demo');
    expect('fugleKey' in parsedStored).toBe(false);

    // Reload boots in demo with key unconfigured
    first.engine.stop();
    MockWebSocket.instances = [];
    const reloaded = createEngine();
    reloaded.engine.start();
    expect(reloaded.engine.getSnapshot().mode).toBe('demo');
    expect(reloaded.engine.getSnapshot().config.fugleKeyConfigured).toBe(false);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('falls back to demo mode when persisted mode is live without a valid fugleKey', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ mode: 'live', fugleKey: '   ', watchlist: [] }),
    );
    const { engine } = createEngine();
    engine.start();

    expect(engine.getSnapshot().mode).toBe('demo');
    expect(engine.getSnapshot().config.fugleKeyConfigured).toBe(false);
    expect(Object.keys(engine.getSnapshot().quotes).length).toBeGreaterThan(0);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('restores saved mode, fugleKey, and feeDiscount even when persisted watchlist is empty', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        mode: 'live',
        fugleKey: '  FUGLE_EMPTY_WL_8899  ',
        feeDiscount: 0.28,
        watchlist: [],
      }),
    );
    const { engine } = createEngine();
    engine.start();

    const snap = engine.getSnapshot();
    expect(snap.mode).toBe('live');
    expect(snap.config.fugleKeyConfigured).toBe(true);
    expect(snap.config.fugleKeyMasked).toBe('FUGL****8899');
    expect(snap.config.feeDiscount).toBe(0.28);
    expect(snap.watchlist.length).toBeGreaterThan(0);
    expect(Object.keys(snap.quotes)).toHaveLength(0);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it('handles corrupted JSON and localStorage exceptions gracefully without throwing', () => {
    for (const bad of ['{not-valid-json', 'null', '[]']) {
      window.localStorage.setItem(STORAGE_KEY, bad);
      const { engine } = createEngine();
      engine.start();
      expect(engine.getSnapshot().mode).toBe('demo');
      expect(engine.getSnapshot().watchlist.length).toBeGreaterThan(0);
      engine.stop();
    }

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const { engine } = createEngine();
    engine.start();
    const cfg = engine.updateConfig({ mode: 'live', fugleApiKey: 'FUGLE_THROW_TEST_1234' });
    expect(cfg.mode).toBe('live');
    expect(cfg.fugleKeyConfigured).toBe(true);
  });

  it('redacts non-empty fugleKey in WS error messages and does not corrupt message when fugleKey is empty', () => {
    const secretKey = 'SECRET_API_KEY_5566';
    const { engine } = createEngine();
    engine.start();
    engine.updateConfig({ mode: 'live', fugleApiKey: secretKey });

    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    ws.triggerMessage({
      event: 'error',
      data: { message: `Invalid key ${secretKey} provided` },
    });
    expect(engine.getSnapshot().fugleStatus.lastError).toBe('Invalid key [REDACTED] provided');

    // Invoke handleFugleMessage directly after clearing key to verify empty-key guard
    engine.updateConfig({ mode: 'live', fugleApiKey: '   ' });
    (engine as unknown as { handleFugleMessage: (text: string) => void }).handleFugleMessage(
      JSON.stringify({ event: 'error', data: { message: 'Rate limit exceeded' } }),
    );
    expect(engine.getSnapshot().fugleStatus.lastError).toBe('Rate limit exceeded');
    expect(engine.getSnapshot().fugleStatus.lastError).not.toContain('[REDACTED]');
  });
});
