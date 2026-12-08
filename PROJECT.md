# Project: TWSE Day-Trading Real-Time Target-Price Dashboard (`twse-daytrade-dashboard`)

> **Project Root**: `/home/antigravity/twse-daytrade-dashboard` (isolated from existing `/home/antigravity/twse_quant/` and `/home/antigravity/jaykao1115/`).  
> **Original Request**: `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`  
> **Survey Reports**: `explorer_survey_1`, `explorer_survey_2`, `spec_miner_survey_3`

---

## Architecture

Full-stack TypeScript web application with three cleanly separated packages under `/home/antigravity/twse-daytrade-dashboard`:

1. **`shared/`** — Pure TypeScript domain core (zero runtime dependencies): canonical data schemas, 6-tier TWSE tick-size & ±10% daily limit math, `Asia/Taipei` (`UTC+8`) market session & v6 discipline clock, multi-target proximity & edge-triggered alert engine, whole-lot day-trade P&L/fee/0.15%-STT/R:R & v6 guardrail calculations, and `watchlist_YYYY-MM-DD.json` parser.
2. **`server/`** — Node.js (v22) + TypeScript + Express + `ws` backend hub:
   - Protects the user's Fugle API key in server memory (never exposed to browser, never logged or written to disk) and eliminates browser CORS restrictions (live probe confirmed `X-API-KEY` is not in Fugle's CORS `access-control-allow-headers`).
   - Multiplexes Fugle's single allowed Free-tier WebSocket connection (`wss://api.fugle.tw/marketdata/v1.0/stock/streaming`) using the `aggregates` channel (1 subscription slot per symbol, max 5 WS slots on Free tier; overflow symbols fall back to rate-limited REST polling within the 60 RPM budget).
   - Implements a unified `MarketDataProvider` interface with `FugleLiveProvider` (direct `fetch` + `ws` with Fair-Use backoff, `X-RateLimit-*` tracking, µs→ms timestamp conversion, omitted-false boolean normalization, `isTrial` handling, `price === 0` market-order book tagging) and `SimulatedMarketProvider` (out-of-the-box tick-accurate, ±10%-bounded realistic Taiwan day-trade simulator with playback controls and scenario trigger).
   - Provides REST API + local WebSocket (`/ws`) fan-out + JSON persistence for watchlist/targets/alerts + serves built `client/dist` in production mode on a single port (`PORT`, default `3001`).
3. **`client/`** — React + TypeScript + Vite + Tailwind CSS dark trading-terminal SPA (`zh-Hant`):
   - Inherits the user's established visual language (`#0b0f17` bg, `#111827` cards, `#1f2937` borders, Taiwan `紅漲綠跌` `#ef4444` up / `#22c55e` down / `#f59e0b` approaching-warning, `Inter` + `Noto Sans TC` + `JetBrains Mono` with `tabular-nums`).
   - Renders prominent Live vs. Demo mode banner, Taipei market-session & v6 discipline clock, live watchlist & multi-target monitor, intraday SVG price/VWAP chart with horizontal target lines, 5-level order book with target-level highlight, multi-target CRUD editor with TWSE tick-snapping stepper, edge-triggered alert center (toast + synthesized Web Audio chime + log), day-trade P&L & v6 guardrail calculator, and Settings/Fugle API modal.
4. **`e2e/`** — Independent opaque-box E2E test suite (Playwright + Node API/WS runner) owned by the E2E Testing Track.

---

## Code Layout

```
/home/antigravity/twse-daytrade-dashboard/
├── PROJECT.md                    # Living project specification (this file)
├── TEST_INFRA.md                 # E2E test architecture (created by E2E Track)
├── TEST_READY.md                 # E2E readiness signal (created by E2E Track)
├── package.json                  # Root scripts & npm workspaces (shared, server, client)
├── tsconfig.base.json            # Shared TypeScript compiler options
├── vitest.config.ts              # Shared/server/client unit test configuration
├── shared/                       # [Owner: M1] Pure domain core
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts
│   │   ├── types.ts
│   │   ├── twseRules.ts
│   │   ├── marketSession.ts
│   │   ├── targetEngine.ts
│   │   ├── dayTradeMath.ts
│   │   └── watchlistImport.ts
│   └── tests/
├── server/                       # [Owner: M2] Backend API, WS Hub, Fugle & Simulator
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts              # Server entrypoint (HTTP + WS + static client/dist)
│   │   ├── app.ts                # Express app factory (testable)
│   │   ├── wsHub.ts              # Local WebSocket broadcast hub
│   │   ├── store.ts              # JSON persistence (watchlist, targets, alerts, settings)
│   │   └── providers/
│   │       ├── types.ts          # MarketDataProvider interface
│   │       ├── fugleProvider.ts  # Fugle MarketData v1.0 REST + WS adapter
│   │       └── simulatedProvider.ts # Tick-accurate intraday simulator
│   └── tests/
├── client/                       # [Owner: M3] React + Vite + Tailwind SPA
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── index.html
│   ├── src/
│   │   ├── main.tsx
│   │   ├── App.tsx
│   │   ├── index.css
│   │   ├── hooks/                # useMarketStream, useAudioAlert, useTaipeiClock
│   │   ├── api/                  # REST client wrapper
│   │   └── components/           # Header, WatchlistTable, StockDetail, IntradayChart,
│   │                             # OrderBook, TargetEditor, AlertCenter, PnLCalculator,
│   │                             # SettingsModal, WatchlistImportModal
│   └── tests/
└── e2e/                          # [Owner: E2E Track] Opaque-box Playwright + API/WS tests
```

---

## Feature Inventory

Every Survey feature is assigned a milestone (none unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | TWSE Tick & ±10% Limit Math | 6-tier TWSE tick sizes (`0.01/0.05/0.10/0.50/1.00/5.00`), cross-tier stepping, snapping, exact tick-distance counting, ±10% floor/ceil daily price limits (integer-cent safe) | M1 | survey_1, survey_2 |
| F2 | Taipei Market Session & v6 Clock | `Asia/Taipei` (`UTC+8`) market phase state machine (`PRE_MARKET` 08:30–09:00, `CONTINUOUS` 09:00–13:25, `CLOSING_AUCTION` 13:25–13:30, `CLOSED`), v6 discipline markers (`10:30` entry cutoff, `13:20` force-exit) | M1 | survey_1, survey_2 |
| F3 | Multi-Target Price Evaluation Engine | Typed targets (`entry_long`, `entry_short`, `take_profit`, `stop_loss`, `breakout`, `breakdown`, `custom`), `>=`/`<=` conditions, distance in TWD / % / exact ticks, proximity states (`TRIGGERED`, `NEAR`, `WATCHING`), edge-triggered alert transitions with cooldown/re-arm | M1 | ORIGINAL_REQUEST, survey_2 |
| F4 | Day-Trade P&L & v6 Risk Guardrails Math | Whole-lot (`張`=1000 shares) Long/Short P&L, `0.1425% × discount` commission (min `20 TWD`), `0.15%` day-trade STT vs `0.30%` regular STT, net ROI %, breakeven price, net R:R, v6 guardrail checks (`≤300 TWD`, `SL ≤ 3%`, `R:R ≥ 1.5`, `1.5%` drawdown / `2x` SL circuit breakers) | M1 | survey_1, survey_2 |
| F5 | Premarket Watchlist JSON Parser | Parse/validate `twse-premarket-brief` `watchlist_YYYY-MM-DD.json` (`daytrade`/`swing`/`dedup_codes`) and TWSE/TPEx stock symbols | M1 | survey_1, survey_2 |
| F6 | Backend REST API & WS Relay Hub | Express REST server + `/ws` WebSocket fan-out + static `client/dist` hosting on configurable `PORT` (default `3001`) + `/api/health` | M2 | survey_2, survey_3 |
| F7 | Fugle MarketData v1.0 Live Provider | REST (`/intraday/ticker`, `/intraday/quote`, `/intraday/candles`, `/intraday/tickers`) with `X-API-KEY` + `X-RateLimit-*` handling; WS `wss://api.fugle.tw/marketdata/v1.0/stock/streaming` `aggregates` channel (1-conn/5-sub Free-tier budget + REST polling fallback, `auth` gating, Fair-Use exponential backoff, µs→ms, omitted-false booleans, `isTrial`, `price===0` market orders); memory-only API key | M2 | ORIGINAL_REQUEST, survey_3 |
| F8 | Simulated Intraday Market Provider | Zero-key Demo mode with 8+ Taiwan stocks (`2330`, `2317`, `2454`, `2603`, `2382`, `3231`, `2303`, `3017`), tick-snapped ±10%-bounded walk, 5-level order book, VWAP, 1m candles, Play/Pause, 1x/2x/5x speed, deterministic seed, and `/api/sim/trigger-price` scenario endpoint | M2 | survey_2 |
| F9 | Watchlist, Targets & Alert Persistence | Server-side JSON store + CRUD APIs for watchlist, target rules, alert logs (ack/re-arm/clear), and `watchlist_YYYY-MM-DD.json` import | M2 | survey_1, survey_2 |
| F10 | Dark Terminal UI & Top Status Bar | `#0b0f17`/`#111827`/`#1f2937` dark terminal, Taiwan `紅漲綠跌` (`#ef4444`/`#22c55e`), `tabular-nums`, `zh-Hant`, prominent `模擬盤中 DEMO` vs `富果即時 LIVE` banner, Taipei clock & session/v6 badges, WS status, playback & mute controls | M3 | survey_1, survey_2 |
| F11 | Watchlist & Target-Price Monitor | Interactive watchlist table/cards with live price, change/%, 漲停/跌停/試撮 badges, VWAP indicator, volume (張), target status badges, distance (% & ticks), proximity bar, add/remove/search/filter, JSON import/export | M3 | ORIGINAL_REQUEST, survey_1, survey_2 |
| F12 | Intraday Price/VWAP Chart & 5-Level Book | SVG intraday price + VWAP + prev-close chart with horizontal labeled target lines; 5-level bid/ask order book with depth bars, bid/ask ratio bar, `市價` tag for `price===0`, and target-level highlight | M3 | survey_2, survey_3 |
| F13 | Multi-Target Rules Editor | Per-stock target CRUD modal/pane with TWSE tick `+/-` stepper, auto-snap, `>=`/`<=` trigger, type selector, note, enable toggle, out-of-limit warning | M3 | ORIGINAL_REQUEST, survey_2 |
| F14 | Real-Time Alert Center | Edge-triggered toast notifications, Web Audio API chime (with mute toggle), row flash highlight, filterable timestamped Alert Log with Acknowledge / Re-arm / Clear | M3 | survey_2 |
| F15 | Day-Trade P&L & v6 Guardrails Panel | Whole-lot Long/Short P&L calculator (auto-fill from selected stock targets, fee discount, 0.15%/0.30% STT toggle, breakeven, net R:R) + v6 guardrail & circuit-breaker tracker | M3 | survey_1, survey_2 |
| F16 | Settings & Fugle API Key Modal | Switch Demo/Live mode, enter/update/clear Fugle API Key (masked, stored in server memory only), view WS subscription slot usage (x/5) & REST rate-limit status, configure defaults | M3 | ORIGINAL_REQUEST, survey_3 |
| F17 | E2E Verification & Adversarial Hardening | Pass 100% of E2E Tiers 1–4 (`TEST_READY.md`) and Tier 5 white-box adversarial hardening | M4 | Project Pattern |

---

## Milestones

| # | Name | Scope | Dependencies | Status | Sub-Orch Conv ID |
|---|------|-------|--------------|--------|------------------|
| M1 | Project Scaffold & Shared TWSE Domain Engine | Root npm workspace setup + `shared/` domain core (F1–F5) + `shared/tests/` (81/81 passed) | none | DONE | `52505ccb735efd7a48ac7c8b3ec71bf1` |
| M2 | Backend Market Data Hub, Fugle Adapter & Simulator | `server/` Express API, WS hub, `FugleLiveProvider`, `SimulatedMarketProvider`, store (F6–F9) + `server/tests/` | M1 | IN_PROGRESS | `1497d960903c8edd9ec94206e8a8897a` |
| M3 | Frontend Real-Time Day-Trading Dashboard | `client/` React+Vite+Tailwind dark terminal SPA (F10–F16) + `client/tests/` | M1 | IN_PROGRESS | `af4ba5fb5f36b410e34f0d9e40d00af9` |
| M4 | Final Milestone: E2E Tiers 1–4 & Tier 5 Hardening | Phase 1: E2E Tiers 1–4 pass; Phase 2: Tier 5 Challenger-initiated adversarial hardening (F17) | M1, M2, M3, TEST_READY.md | PLANNED | — |
| E2E | E2E Testing Track (Parallel) | Opaque-box `TEST_INFRA.md`, `e2e/` test harness + Tiers 1–4 tests, `TEST_READY.md` | none | IN_PROGRESS | `b9869475a288dc7963c85dd50bf57cf0` |

---

## Interface Contracts

### 1. Canonical Entry Points & Runtime Commands
- **Install**: `npm install` in `/home/antigravity/twse-daytrade-dashboard`
- **Build all**: `npm run build` (builds `shared`, `server`, and `client/dist`)
- **Unit tests**: `npm test` (runs `vitest run` across `shared`, `server`, `client`)
- **Start production server**: `PORT=3001 npm run start` (serves REST `/api/*`, WebSocket `/ws`, and static SPA `/` from `client/dist`)
- **Dev mode**: `npm run dev` (runs server + Vite dev server with proxy)

### 2. `shared` ↔ `server` & `client` Core Data Types (`@twse/shared`)
- `DataSourceMode`: `'demo' | 'live'`
- `TargetType`: `'entry_long' | 'entry_short' | 'take_profit' | 'stop_loss' | 'breakout' | 'breakdown' | 'custom'`
- `TargetCondition`: `'gte' | 'lte'`
- `TargetStatus`: `'WATCHING' | 'NEAR' | 'TRIGGERED'`
- `OrderBookLevel`: `{ price: number; size: number; isMarketOrder?: boolean }` (`price === 0` sets `isMarketOrder: true`)
- `QuoteSnapshot`:
  ```ts
  interface QuoteSnapshot {
    symbol: string;
    name: string;
    referencePrice: number;
    limitUpPrice: number;
    limitDownPrice: number;
    openPrice: number | null;
    highPrice: number | null;
    lowPrice: number | null;
    lastPrice: number;
    closePrice: number | null;
    avgPrice: number;          // VWAP
    change: number;
    changePercent: number;
    volume: number;            // cumulative lots (張)
    lastSize: number;
    bids: OrderBookLevel[];    // up to 5 levels
    asks: OrderBookLevel[];    // up to 5 levels
    totalBidVolume?: number;
    totalAskVolume?: number;
    isTrial: boolean;
    isLimitUp: boolean;
    isLimitDown: boolean;
    isHalted?: boolean;
    canDayTrade?: boolean;
    source: DataSourceMode;
    timestamp: number;         // Unix ms (Fugle µs converted via Math.floor(us / 1000))
  }
  ```
- `IntradayCandle`: `{ time: number; open: number; high: number; low: number; close: number; volume: number; average: number }`
- `TargetPriceRule`:
  ```ts
  interface TargetPriceRule {
    id: string;
    symbol: string;
    type: TargetType;
    condition: TargetCondition;
    targetPrice: number;
    enabled: boolean;
    note?: string;
    triggeredAt?: number | null;
    acknowledged?: boolean;
    createdAt: number;
  }
  ```
- `AlertEvent`:
  ```ts
  interface AlertEvent {
    id: string;
    ruleId: string;
    symbol: string;
    name: string;
    type: TargetType;
    condition: TargetCondition;
    targetPrice: number;
    triggerPrice: number;
    timestamp: number;
    acknowledged: boolean;
    note?: string;
  }
  ```

### 3. `server` ↔ `client` REST API Contract (`/api/*`)
- `GET /api/health` → `{ status: 'ok', mode: DataSourceMode, wsConnected: boolean, uptimeMs: number, fugle: { configured: boolean, wsSlotsUsed: number, wsSlotsMax: number, rateLimitRemaining: number | null, lastError: string | null } }`
- `GET /api/config` → `{ mode: DataSourceMode, fugleKeyConfigured: boolean, fugleKeyMasked: string | null, simRunning: boolean, simSpeed: 1 | 2 | 5, feeDiscount: number, v6Guardrails: V6Guardrails }`
- `POST /api/config` → updates `mode`, `fugleApiKey` (optional; `""` clears key; held in memory only), `feeDiscount`, `v6Guardrails`. Returns updated sanitized config (never returns raw key).
- `GET /api/watchlist` → `{ items: WatchlistItem[] }`
- `POST /api/watchlist` → `{ symbol: string, name?: string }` → `201` `{ item: WatchlistItem }` (400 on invalid symbol, 409 on duplicate)
- `DELETE /api/watchlist/:symbol` → `200` `{ deleted: true, symbol }`
- `POST /api/import/watchlist` → accepts `watchlist_YYYY-MM-DD.json` (`{ date?, daytrade?, swing?, dedup_codes? }`) → adds symbols and returns `{ added: string[], skipped: string[], items: WatchlistItem[] }`
- `GET /api/targets` (optional `?symbol=2330`) → `{ targets: TargetPriceRule[] }`
- `POST /api/targets` → creates target rule (validates positive finite price, snaps/validates tick) → `201` `{ target: TargetPriceRule }`
- `PUT /api/targets/:id` → updates target rule (price, condition, type, enabled, note, re-arm via `triggeredAt: null`) → `200` `{ target: TargetPriceRule }`
- `DELETE /api/targets/:id` → `200` `{ deleted: true, id }`
- `GET /api/quotes` → `{ mode: DataSourceMode, quotes: Record<string, QuoteSnapshot> }`
- `GET /api/candles/:symbol` → `{ symbol: string, candles: IntradayCandle[] }`
- `GET /api/alerts` → `{ alerts: AlertEvent[] }`
- `POST /api/alerts/:id/ack` → `200` `{ alert: AlertEvent }`
- `DELETE /api/alerts` → `200` `{ cleared: true }`
- `POST /api/sim/control` → `{ running?: boolean, speed?: 1 | 2 | 5, reset?: boolean }` → `200` `{ simRunning, simSpeed }`
- `POST /api/sim/trigger-price` → `{ symbol: string, price: number }` (Demo mode only; sets exact tick-snapped price immediately to verify/demonstrate target trigger) → `200` `{ quote: QuoteSnapshot, triggeredAlerts: AlertEvent[] }` (returns `400` in Live mode or invalid symbol/price)

### 4. `server` ↔ `client` WebSocket Contract (`/ws`)
- Server → Client messages (JSON):
  - `{ type: 'init', mode, quotes, candles, watchlist, targets, alerts, simRunning, simSpeed, fugleStatus }`
  - `{ type: 'quote', data: QuoteSnapshot }`
  - `{ type: 'candle', symbol: string, data: IntradayCandle }`
  - `{ type: 'alert', data: AlertEvent }`
  - `{ type: 'status', mode, wsConnected, simRunning, simSpeed, fugleStatus }`
- Client → Server messages (JSON):
  - `{ type: 'subscribe', symbols: string[] }`
  - `{ type: 'ping' }` → server responds `{ type: 'pong', time: number }`

### 5. `client` Stable E2E Test Selectors (`data-testid`)
To guarantee clean opaque-box E2E testability without brittle CSS coupling, M3 MUST expose semantic `data-testid` attributes on key interactive elements:
- Mode banner: `data-testid="mode-banner"`
- Market session badge: `data-testid="session-badge"`
- Add stock form: `data-testid="add-symbol-input"`, `data-testid="add-symbol-btn"`
- Watchlist row: `data-testid="watchlist-row-<symbol>"`
- Target editor open/add: `data-testid="add-target-btn"`, `data-testid="target-price-input"`, `data-testid="target-type-select"`, `data-testid="target-condition-select"`, `data-testid="save-target-btn"`
- Intraday SVG chart: `data-testid="intraday-chart"`
- Order book: `data-testid="order-book"`
- Alert log & toast: `data-testid="alert-log"`, `data-testid="alert-toast"`
- P&L calculator: `data-testid="pnl-calculator"`
- Settings modal: `data-testid="open-settings-btn"`, `data-testid="settings-modal"`, `data-testid="mode-select"`, `data-testid="fugle-key-input"`, `data-testid="save-settings-btn"`
- Demo playback: `data-testid="sim-play-pause-btn"`, `data-testid="sim-speed-select"`
- Watchlist JSON import: `data-testid="import-watchlist-btn"`
