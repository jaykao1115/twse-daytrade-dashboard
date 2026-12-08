# E2E Test Infrastructure (`TEST_INFRA.md`)

> **Project**: `twse-daytrade-dashboard` (`/home/antigravity/twse-daytrade-dashboard`)  
> **Original Request**: `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`  
> **Contract Source**: `/home/antigravity/twse-daytrade-dashboard/PROJECT.md` (Features F1–F16, Interface Contracts §1–§5)  
> **Owner**: E2E Testing Track (`e2e_orch`) — strictly isolated to `e2e/`, `TEST_INFRA.md`, and `TEST_READY.md`

---

## 1. Opaque-Box Principles

- All E2E tests are derived **strictly** from `ORIGINAL_REQUEST.md` and `PROJECT.md` (Feature Inventory F1–F16, REST `/api/*` contracts, WebSocket `/ws` contracts, and `data-testid` UI selectors).
- Zero imports from `shared/`, `server/`, or `client/`; zero coupling to internal implementation files or private state.
- Tests exercise the real production server (`PORT=<port> npm run start` or an externally running `E2E_BASE_URL`) as an end user via:
  1. **Playwright Chromium** (`/opt/ms-playwright/chromium-1255/chrome-linux64/chrome`, zero network downloads).
  2. **HTTP REST (`requests`) + RFC 6455 WebSocket (`e2e/helpers/ws_client.py`)** against `/api/*` and `/ws`.

---

## 2. Runtime & Zero-Download Browser Environment

- **Python Runtime**: `/home/antigravity/.venv/bin/python` (Python 3.12.16)
  - Pre-installed: `pytest 9.2.0`, `playwright` (driver matched to `chromium-1255`), `requests 2.34.2`.
  - **Important**: Always invoke `/home/antigravity/.venv/bin/python -m pytest` or `/home/antigravity/.venv/bin/python e2e/run_e2e.py` (never bare `pytest`, which resolves to an isolated `/opt/pipx/bin/pytest` without `playwright`).
- **Playwright Browsers**: `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright` (pre-installed `chromium-1255`, zero download required).
- **WebSocket Client**: Zero-dependency stdlib RFC 6455 client (`e2e/helpers/ws_client.py`) supporting masked client frames, extended payload lengths (126/127), ping/pong, and `recv_until(predicate, timeout)`.

---

## 3. Directory Layout (`e2e/`)

```
/home/antigravity/twse-daytrade-dashboard/e2e/
├── run_e2e.py                        # Executable CLI runner (--tier=1..4, --all, --list, --port, --timeout)
├── pytest.ini                        # Strict markers (tier1, tier2, tier3, tier4, api, ui)
├── conftest.py                       # Shared fixtures: base_url, api_client, ws_factory, browser/page, clean_state
├── helpers/
│   ├── __init__.py
│   ├── server_manager.py             # Auto-start `PORT=<port> npm run start`, /api/health poll, PGID teardown
│   ├── api_client.py                 # Thin requests.Session wrapper for /api/*
│   ├── ws_client.py                  # Stdlib RFC 6455 WebSocket client for /ws
│   ├── twse_oracle.py                # Independent requirement-derived 6-tier TWSE tick & ±10% limit oracle
│   └── ui_helpers.py                 # Shared Playwright DOM/color/alert-filtering helpers
└── tests/
    ├── test_tier1_api_ws.py          # Tier 1: Feature Coverage (REST + WS happy paths, F1–F9)
    ├── test_tier1_ui.py              # Tier 1: Feature Coverage (Playwright UI happy paths, F10–F16)
    ├── test_tier2_api_ws.py          # Tier 2: Boundary & Corner Cases (REST + WS negative/edge cases)
    ├── test_tier2_ui.py              # Tier 2: Boundary & Corner Cases (Playwright UI negative/edge cases)
    ├── test_tier3_cross_feature.py   # Tier 3: Cross-Feature Combinations (pairwise REST + WS + UI)
    └── test_tier4_scenarios.py       # Tier 4: Real-World Taiwan Day-Trading Scenarios (≥8 end-to-end workflows)
```

---

## 4. Runner CLI & Server Lifecycle (`e2e/run_e2e.py`)

```bash
# Discover/list tests by tier (no server required)
/home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --list
/home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --tier=1 --list

# Run individual tiers or all tiers (auto-starts `PORT=<free> npm run start`)
/home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --tier=1
/home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --tier=2
/home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --tier=3
/home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --tier=4
/home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --all

# Target an already-running server
E2E_BASE_URL=http://127.0.0.1:3001 /home/antigravity/.venv/bin/python /home/antigravity/twse-daytrade-dashboard/e2e/run_e2e.py --all
```

### Server Lifecycle Guarantees
- **`E2E_BASE_URL` set**: Verifies `GET {E2E_BASE_URL}/api/health` returns HTTP 200 (`status == "ok"`), runs pytest against it, and leaves the server untouched on exit.
- **`E2E_BASE_URL` unset**: Allocates a free localhost port (or `--port`), spawns `npm run start` with `PORT=<port>` in its own process group (`start_new_session=True`), polls `/api/health` until ready (up to `--timeout`, default 30s), runs pytest with `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`, and guarantees process-group teardown (`SIGTERM` → 5s → `SIGKILL`) in `finally:`.
- **State Isolation**: Every test that mutates watchlist, targets, alerts, simulator state, or config restores baseline Demo mode (`mode: "demo"`, `fugleApiKey: ""`, baseline `feeDiscount` & `v6Guardrails`, alerts cleared, simulator reset, test-created symbols/targets removed) so tests are order-independent and repeatable.

---

## 5. 4-Tier Coverage Architecture

| Tier | Marker | Purpose | Target Scope |
|---|---|---|---|
| **Tier 1** | `tier1` | **Feature Coverage** — ≥5 isolated happy-path tests per major feature area | F1–F16 across REST `/api/*`, `/ws`, and Playwright UI (`data-testid` §5) |
| **Tier 2** | `tier2` | **Boundary & Corner Cases** — ≥5 negative/boundary/edge tests per feature area | 6-tier TWSE ticks (`10/50/100/500/1000`), ±10% limits, invalid inputs (400/404/409), Fugle key masking & memory-only safety, Live-mode guardrails, alert anti-spam & re-arm, empty/sparse book & `price===0` market orders |
| **Tier 3** | `tier3` | **Cross-Feature Combinations** — Pairwise interactions across subsystems | Watchlist import + target + `trigger-price` + WS broadcast + toast/log + SVG chart; target → P&L + v6 guardrails; Demo playback + mode switch Demo↔Live; reload persistence & multi-tab WS fan-out |
| **Tier 4** | `tier4` | **Real-World Day-Trading Scenarios** — ≥8 realistic end-to-end Taiwan day-trading workflows | Premarket JSON import → long entry/TP/SL + 0.15% STT P&L; short breakdown; ±10% limit-up/down; >5 stocks Free-tier 5-WS-slot visibility; v6 >300 TWD / R:R < 1.5 guardrails; alert lifecycle; Fugle key security audit; multi-stock chart/book/playback |
