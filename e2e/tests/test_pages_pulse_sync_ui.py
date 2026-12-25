"""
Playwright E2E tests for GitHub Pages static standalone mode (VITE_PAGES_MODE=true)
verifying TWSE Pulse daily potential stocks auto-sync, stale localStorage migration
preserving Fugle API Key & LIVE mode, same-day idempotency, one-click manual sync,
and graceful fetch-failure fallback.
"""

from __future__ import annotations

import functools
import http.server
import json
import pathlib
import socketserver
import threading
from typing import Iterator

import pytest
from playwright.sync_api import Browser, Page, expect

ROOT_DIR = pathlib.Path(__file__).resolve().parents[2]
PAGES_DIST_DIR = ROOT_DIR / "client" / "dist-pages"
STORAGE_KEY = "twse-daytrade-pages-v1"


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


class _ReuseThreadingServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


@pytest.fixture(scope="module")
def pages_server_url() -> Iterator[str]:
    if not (PAGES_DIST_DIR / "index.html").exists():
        pytest.fail(
            f"Pages build not found at {PAGES_DIST_DIR}. "
            "Run: VITE_PAGES_MODE=true VITE_BASE_PATH=/ npm run build -w client -- --outDir dist-pages"
        )
    handler = functools.partial(_QuietHandler, directory=str(PAGES_DIST_DIR))
    httpd = _ReuseThreadingServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        httpd.shutdown()
        httpd.server_close()


@pytest.fixture(scope="module")
def live_pulse_snapshot() -> dict:
    snap_path = PAGES_DIST_DIR / "data" / "pulse-watchlist.json"
    assert snap_path.exists(), f"Missing pulse-watchlist.json in {PAGES_DIST_DIR}/data/"
    return json.loads(snap_path.read_text(encoding="utf-8"))


@pytest.fixture()
def pages_page(browser: Browser) -> Iterator[Page]:
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    page = context.new_page()
    yield page
    context.close()


@pytest.mark.pages
@pytest.mark.ui
def test_pages_fresh_boot_loads_pulse_watchlist_and_targets(
    pages_page: Page,
    pages_server_url: str,
    live_pulse_snapshot: dict,
) -> None:
    errors: list[str] = []
    pages_page.on("pageerror", lambda err: errors.append(str(err)))

    pages_page.goto(pages_server_url, wait_until="domcontentloaded")

    trading_date = live_pulse_snapshot["tradingDate"]
    first_symbol = live_pulse_snapshot["watchlist"][0]["symbol"]

    expect(pages_page.get_by_test_id("pulse-sync-date")).to_contain_text(
        f"Pulse {trading_date}", timeout=10_000
    )
    expect(pages_page.get_by_test_id(f"watchlist-row-{first_symbol}")).to_be_visible(
        timeout=10_000
    )
    assert errors == [], f"Unexpected page errors: {errors}"


@pytest.mark.pages
@pytest.mark.ui
def test_pages_stale_localstorage_auto_sync_preserves_fugle_key_and_live_mode(
    pages_page: Page,
    pages_server_url: str,
    live_pulse_snapshot: dict,
) -> None:
    errors: list[str] = []
    pages_page.on("pageerror", lambda err: errors.append(str(err)))

    canary_key = "FUGLE_PAGES_E2E_KEY_7788"
    stale_payload = {
        "watchlist": [
            {"symbol": "2330", "name": "台積電", "addedAt": 1000, "category": "daytrade"}
        ],
        "targets": [],
        "alerts": [],
        "feeDiscount": 0.28,
        "v6Guardrails": {
            "noNewEntryAfter": "12:30",
            "forceExitWarningAt": "13:00",
            "maxDailyLossTwd": 5000,
        },
        "mode": "live",
        "fugleKey": canary_key,
        "pulseSyncedDate": "2020-01-01",
    }

    pages_page.goto(pages_server_url, wait_until="domcontentloaded")
    pages_page.evaluate(
        "([k, v]) => window.localStorage.setItem(k, JSON.stringify(v))",
        [STORAGE_KEY, stale_payload],
    )
    pages_page.reload(wait_until="domcontentloaded")

    trading_date = live_pulse_snapshot["tradingDate"]
    first_symbol = live_pulse_snapshot["watchlist"][0]["symbol"]

    expect(pages_page.get_by_test_id("pulse-sync-date")).to_contain_text(
        f"Pulse {trading_date}", timeout=10_000
    )
    expect(pages_page.get_by_test_id(f"watchlist-row-{first_symbol}")).to_be_visible(
        timeout=10_000
    )
    # LIVE mode preserved
    expect(pages_page.get_by_test_id("mode-banner")).to_contain_text("LIVE", timeout=5_000)

    # Open settings modal and verify masked key preserved & raw key NEVER leaks into DOM
    pages_page.get_by_test_id("open-settings-btn").click()
    expect(pages_page.locator("body")).to_contain_text("FUGL****7788", timeout=5_000)
    dom_text = pages_page.locator("body").inner_text()
    assert canary_key not in dom_text

    stored = json.loads(
        pages_page.evaluate("k => window.localStorage.getItem(k)", STORAGE_KEY)
    )
    assert stored["fugleKey"] == canary_key
    assert stored["mode"] == "live"
    assert stored["pulseSyncedDate"] == trading_date
    assert errors == [], f"Unexpected page errors: {errors}"


@pytest.mark.pages
@pytest.mark.ui
def test_pages_same_day_idempotency_and_one_click_manual_sync(
    pages_page: Page,
    pages_server_url: str,
    live_pulse_snapshot: dict,
) -> None:
    errors: list[str] = []
    pages_page.on("pageerror", lambda err: errors.append(str(err)))

    pages_page.goto(pages_server_url, wait_until="domcontentloaded")
    trading_date = live_pulse_snapshot["tradingDate"]
    expect(pages_page.get_by_test_id("pulse-sync-date")).to_contain_text(
        f"Pulse {trading_date}", timeout=10_000
    )

    # Add a custom symbol not in Pulse snapshot
    custom_sym = "2881"
    pulse_syms = {item["symbol"] for item in live_pulse_snapshot["watchlist"]}
    if custom_sym in pulse_syms:
        custom_sym = "2412"

    pages_page.get_by_test_id("add-symbol-input").fill(custom_sym)
    pages_page.get_by_test_id("add-symbol-btn").click()
    expect(pages_page.get_by_test_id(f"watchlist-row-{custom_sym}")).to_be_visible(
        timeout=5_000
    )

    # Reload: same-day idempotency must preserve user's custom symbol
    pages_page.reload(wait_until="domcontentloaded")
    expect(pages_page.get_by_test_id(f"watchlist-row-{custom_sym}")).to_be_visible(
        timeout=10_000
    )

    # One-click manual sync resets watchlist to Pulse snapshot
    pages_page.get_by_test_id("sync-pulse-btn").click()
    expect(pages_page.get_by_test_id("pulse-sync-notice")).to_contain_text(
        "已同步 TWSE Pulse", timeout=10_000
    )
    expect(pages_page.get_by_test_id(f"watchlist-row-{custom_sym}")).to_be_hidden(
        timeout=5_000
    )
    assert errors == [], f"Unexpected page errors: {errors}"


@pytest.mark.pages
@pytest.mark.ui
def test_pages_fetch_failure_fallback(
    pages_page: Page,
    pages_server_url: str,
) -> None:
    errors: list[str] = []
    pages_page.on("pageerror", lambda err: errors.append(str(err)))

    pages_page.route("**/data/pulse-watchlist.json*", lambda route: route.abort())
    pages_page.goto(pages_server_url, wait_until="domcontentloaded")

    # Classic fallback watchlist boots cleanly with 2330 visible
    expect(pages_page.get_by_test_id("watchlist-row-2330")).to_be_visible(
        timeout=10_000
    )
    assert errors == [], f"Unexpected page errors: {errors}"
