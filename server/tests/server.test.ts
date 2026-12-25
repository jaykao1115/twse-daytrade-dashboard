import { describe, expect, it, afterEach } from 'vitest';
import WebSocket from 'ws';
import {
  FugleLiveProvider,
  normalizeFugleQuote,
  normalizeFugleTimestamp,
  type WebSocketLike,
} from '../src/providers/fugleProvider.js';
import { maskApiKey } from '../src/providers/types.js';
import { createDashboardServer, type DashboardServerRuntime } from '../src/app.js';

describe('FugleLiveProvider & Normalizers', () => {
  it('masks API keys safely and never returns raw key', () => {
    expect(maskApiKey('')).toBeNull();
    expect(maskApiKey('   ')).toBeNull();
    expect(maskApiKey('short')).toBe('****');
    expect(maskApiKey('fugle_secret_key_1234')).toBe('fugl****1234');
  });

  it('converts Fugle microsecond timestamps to Unix ms', () => {
    const us = 1733619600123456;
    expect(normalizeFugleTimestamp(us, 0)).toBe(1733619600123);
    expect(normalizeFugleTimestamp(1733619600123, 0)).toBe(1733619600123);
    expect(normalizeFugleTimestamp(1733619600, 0)).toBe(1733619600000);
  });

  it('normalizes omitted booleans as false and tags price===0 book levels as market orders', () => {
    const quote = normalizeFugleQuote(
      {
        symbol: '2330',
        name: '台積電',
        referencePrice: 1000,
        lastPrice: 1015,
        avgPrice: 1008.5,
        total: { tradeVolume: 12345 },
        lastTrade: { price: 1015, size: 12, time: 1733619600500000 },
        bids: [
          { price: 0, size: 50 },
          { price: 1010, size: 80 },
        ],
        asks: [{ price: 1015, size: 40 }],
      },
      undefined,
      1733619600000,
    );
    expect(quote).not.toBeNull();
    expect(quote!.isTrial).toBe(false);
    expect(quote!.isLimitUp).toBe(false);
    expect(quote!.isLimitDown).toBe(false);
    expect(quote!.isHalted).toBe(false);
    expect(quote!.bids[0]?.isMarketOrder).toBe(true);
    expect(quote!.bids[1]?.isMarketOrder).toBeUndefined();
    expect(quote!.timestamp).toBe(1733619600500);
    expect(quote!.limitUpPrice).toBe(1100);
    expect(quote!.limitDownPrice).toBe(900);
  });

  it('enforces 5-slot Free-tier WS subscription cap and redacts API key in error messages', async () => {
    const sentFrames: string[] = [];
    const handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
    const fakeWs: WebSocketLike = {
      readyState: 1,
      send: (d: string) => sentFrames.push(d),
      close: () => {},
      on: (event: string, listener: (...args: unknown[]) => void) => {
        handlers[event] = handlers[event] ?? [];
        handlers[event]!.push(listener);
      },
    };

    const secretKey = 'SECRET_FUGLE_KEY_9999';
    const provider = new FugleLiveProvider({
      apiKey: secretKey,
      maxWsSlots: 5,
      wsFactory: () => fakeWs,
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: `failed for ${secretKey}` }), {
          status: 500,
          headers: { 'x-ratelimit-remaining': '42' },
        }),
    });

    await provider.setSymbols(['2330', '2317', '2454', '2603', '2382', '3231', '2303']);
    await provider.start();

    // Simulate open -> auth -> authenticated
    handlers['open']?.forEach((fn) => fn());
    expect(sentFrames.some((f) => f.includes('"event":"auth"'))).toBe(true);
    handlers['message']?.forEach((fn) => fn(JSON.stringify({ event: 'authenticated' })));

    const subFrames = sentFrames
      .map((s) => JSON.parse(s) as { event: string; data?: { channel?: string; symbol?: string } })
      .filter((f) => f.event === 'subscribe');
    expect(subFrames).toHaveLength(5);
    expect(subFrames.every((f) => f.data?.channel === 'aggregates')).toBe(true);

    // Post-close / initial subscribe: Fugle sends `event: 'snapshot'` (not 'data')
    handlers['message']?.forEach((fn) =>
      fn(
        JSON.stringify({
          event: 'snapshot',
          channel: 'aggregates',
          data: {
            symbol: '2330',
            name: '台積電',
            referencePrice: 1080,
            previousClose: 1080,
            openPrice: 1085,
            highPrice: 1095,
            lowPrice: 1080,
            closePrice: 1090,
            lastPrice: 1090,
            avgPrice: 1088.5,
            change: 10,
            changePercent: 0.93,
            total: { tradeVolume: 28500 },
            isClose: true,
            lastUpdated: 1733635800000000,
          },
        }),
      ),
    );
    const snapQuote = provider.getQuote('2330');
    expect(snapQuote).toBeDefined();
    expect(snapQuote!.lastPrice).toBe(1090);
    expect(snapQuote!.referencePrice).toBe(1080);
    expect(snapQuote!.volume).toBe(28500);
    expect(snapQuote!.source).toBe('live');

    // Ensure secret key never leaks into status lastError
    const status = provider.getFugleStatus();
    expect(JSON.stringify(status)).not.toContain(secretKey);
    await provider.stop();
  });
});

describe('Dashboard Server REST & WebSocket API', () => {
  let runtime: DashboardServerRuntime | null = null;

  afterEach(async () => {
    if (runtime) {
      await runtime.stop();
      runtime = null;
    }
  });

  it('serves health, config, watchlist CRUD, targets CRUD, sim trigger alerts, and WS init/pong', async () => {
    runtime = createDashboardServer({
      dataFilePath: null,
      simOptions: { seed: 42, baseTickIntervalMs: 60_000 },
    });
    const { url, port } = await runtime.start(0, '127.0.0.1');

    // Health
    const health = await (await fetch(`${url}/api/health`)).json();
    expect(health.status).toBe('ok');
    expect(health.mode).toBe('demo');

    // Config: set Fugle key in memory & verify never leaked raw
    const cfg = await (
      await fetch(`${url}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fugleApiKey: 'test_fugle_secret_abcd' }),
      })
    ).json();
    expect(cfg.fugleKeyConfigured).toBe(true);
    expect(cfg.fugleKeyMasked).toBe('test****abcd');
    expect(JSON.stringify(cfg)).not.toContain('test_fugle_secret_abcd');

    // Add watchlist symbol & reject duplicate / invalid
    const addRes = await fetch(`${url}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: '2609' }),
    });
    expect(addRes.status).toBe(201);

    const dupRes = await fetch(`${url}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: '2609' }),
    });
    expect(dupRes.status).toBe(409);

    // Create target & trigger it via /api/sim/trigger-price
    const targetRes = await fetch(`${url}/api/targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        symbol: '2609',
        type: 'breakout',
        condition: 'gte',
        targetPrice: 75,
        note: '測試突破',
      }),
    });
    expect(targetRes.status).toBe(201);
    const { target } = await targetRes.json();

    const trigRes = await fetch(`${url}/api/sim/trigger-price`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol: '2609', price: 75.5 }),
    });
    expect(trigRes.status).toBe(200);
    const trigBody = await trigRes.json();
    expect(trigBody.quote.lastPrice).toBe(75.5);
    expect(trigBody.triggeredAlerts.some((a: { ruleId: string }) => a.ruleId === target.id)).toBe(true);

    // Verify WebSocket init + ping/pong
    const wsMessages = await new Promise<Array<{ type: string }>>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const received: Array<{ type: string }> = [];
      ws.on('message', (data) => {
        const parsed = JSON.parse(String(data)) as { type: string };
        received.push(parsed);
        if (parsed.type === 'init') {
          ws.send(JSON.stringify({ type: 'ping' }));
        } else if (parsed.type === 'pong') {
          ws.close();
          resolve(received);
        }
      });
      ws.on('error', reject);
    });
    expect(wsMessages.some((m) => m.type === 'init')).toBe(true);
    expect(wsMessages.some((m) => m.type === 'pong')).toBe(true);
  });

  it('serves GET /api/pulse/snapshot and syncs watchlist/targets via POST /api/pulse/sync while preserving Fugle key & mode', async () => {
    runtime = createDashboardServer({
      dataFilePath: null,
      initialFugleApiKey: 'pulse_keep_secret_8899',
      simOptions: { seed: 99, baseTickIntervalMs: 5_000 },
    });
    const { url } = await runtime.start(0, '127.0.0.1');

    const snapRes = await fetch(`${url}/api/pulse/snapshot`);
    expect(snapRes.status).toBe(200);
    const snapBody = await snapRes.json();
    expect(snapBody.snapshot?.source).toBe('twse-pulse');
    expect(Array.isArray(snapBody.snapshot?.watchlist)).toBe(true);
    expect(snapBody.snapshot.watchlist.length).toBeGreaterThan(0);

    const syncRes = await fetch(`${url}/api/pulse/sync`, { method: 'POST' });
    expect(syncRes.status).toBe(200);
    const syncBody = await syncRes.json();
    expect(syncBody.applied).toBe(true);
    expect(syncBody.watchlistCount).toBe(snapBody.snapshot.watchlist.length);
    expect(syncBody.targetCount).toBe(snapBody.snapshot.targets.length);

    // Fugle API key & mode remain intact
    const cfg = await (await fetch(`${url}/api/config`)).json();
    expect(cfg.fugleKeyConfigured).toBe(true);
    expect(cfg.fugleKeyMasked).toBe('puls****8899');
    expect(cfg.mode).toBe('demo');
  });
});
