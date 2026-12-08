"""Shared pytest fixtures for opaque-box E2E tests (REST, WS, Playwright UI)."""

from __future__ import annotations

import copy
import os
import sys
from pathlib import Path
from typing import Any, Callable, Generator

import pytest

E2E_DIR = Path(__file__).resolve().parent
if str(E2E_DIR) not in sys.path:
    sys.path.insert(0, str(E2E_DIR))

from helpers.api_client import ApiClient  # noqa: E402
from helpers.ws_client import WsClient, http_to_ws_url  # noqa: E402

os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", "/opt/ms-playwright")


@pytest.fixture(scope="session")
def base_url() -> str:
    url = os.environ.get("E2E_BASE_URL", "").strip()
    if not url:
        raise pytest.UsageError(
            "E2E_BASE_URL is not set. Run via `/home/antigravity/.venv/bin/python e2e/run_e2e.py` "
            "or export E2E_BASE_URL=http://127.0.0.1:<port>."
        )
    return url.rstrip("/")


@pytest.fixture(scope="function")
def api(base_url: str) -> Generator[ApiClient, None, None]:
    client = ApiClient(base_url)
    try:
        yield client
    finally:
        client.close()


@pytest.fixture(scope="function")
def ws_factory(base_url: str) -> Generator[Callable[..., WsClient], None, None]:
    clients: list[WsClient] = []

    def _connect(path: str = "/ws", timeout: float = 5.0) -> WsClient:
        ws = WsClient(http_to_ws_url(base_url, path=path), timeout=timeout)
        ws.connect(timeout=timeout)
        clients.append(ws)
        return ws

    try:
        yield _connect
    finally:
        for ws in clients:
            try:
                ws.close()
            except Exception:
                pass


class CleanStateTracker:
    """Tracks baseline watchlist/targets and restores clean Demo state on teardown."""

    def __init__(self, api_client: ApiClient) -> None:
        self.api = api_client
        self.baseline_symbols: set[str] = set()
        self.baseline_target_ids: set[str] = set()
        self.baseline_guardrails: dict[str, Any] | None = None
        self.tracked_symbols: set[str] = set()
        self.tracked_target_ids: set[str] = set()

    def snapshot_baseline(self) -> None:
        # Ensure we start from Demo mode with clean alerts
        self.api.update_config({"mode": "demo", "fugleApiKey": "", "feeDiscount": 0.6})
        cfg_resp = self.api.get_config()
        if cfg_resp.status_code == 200:
            v6 = cfg_resp.json().get("v6Guardrails")
            if isinstance(v6, dict) and v6:
                self.baseline_guardrails = copy.deepcopy(v6)
        self.api.clear_alerts()
        self.api.sim_control({"running": True, "speed": 1, "reset": True})

        wl_resp = self.api.get_watchlist()
        if wl_resp.status_code == 200:
            items = wl_resp.json().get("items", [])
            self.baseline_symbols = {
                str(item["symbol"]) for item in items if isinstance(item, dict) and "symbol" in item
            }

        tg_resp = self.api.get_targets()
        if tg_resp.status_code == 200:
            targets = tg_resp.json().get("targets", [])
            self.baseline_target_ids = {
                str(t["id"]) for t in targets if isinstance(t, dict) and "id" in t
            }

    def track_symbol(self, symbol: str) -> None:
        self.tracked_symbols.add(symbol)

    def track_target(self, target_id: str) -> None:
        self.tracked_target_ids.add(target_id)

    def restore(self) -> None:
        # 1. Restore Demo mode, clear any Fugle API key, and restore baseline guardrails
        cfg_payload: dict[str, Any] = {"mode": "demo", "fugleApiKey": "", "feeDiscount": 0.6}
        if self.baseline_guardrails:
            cfg_payload["v6Guardrails"] = copy.deepcopy(self.baseline_guardrails)
        try:
            self.api.update_config(cfg_payload)
        except Exception:
            pass

        # 2. Clear alerts
        try:
            self.api.clear_alerts()
        except Exception:
            pass

        # 3. Delete targets created during test
        try:
            tg_resp = self.api.get_targets()
            if tg_resp.status_code == 200:
                current_ids = {
                    str(t["id"])
                    for t in tg_resp.json().get("targets", [])
                    if isinstance(t, dict) and "id" in t
                }
                to_delete = (current_ids - self.baseline_target_ids) | self.tracked_target_ids
                for tid in to_delete:
                    try:
                        self.api.delete_target(tid)
                    except Exception:
                        pass
        except Exception:
            pass

        # 4. Delete extra watchlist symbols created during test
        try:
            wl_resp = self.api.get_watchlist()
            if wl_resp.status_code == 200:
                current_syms = {
                    str(item["symbol"])
                    for item in wl_resp.json().get("items", [])
                    if isinstance(item, dict) and "symbol" in item
                }
                to_remove = (current_syms - self.baseline_symbols) | (
                    self.tracked_symbols - self.baseline_symbols
                )
                for sym in to_remove:
                    try:
                        self.api.delete_watchlist(sym)
                    except Exception:
                        pass
        except Exception:
            pass

        # 5. Reset simulator to default running 1x
        try:
            self.api.sim_control({"running": True, "speed": 1, "reset": True})
        except Exception:
            pass


@pytest.fixture(scope="function")
def clean_state(api: ApiClient) -> Generator[CleanStateTracker, None, None]:
    tracker = CleanStateTracker(api)
    tracker.snapshot_baseline()
    try:
        yield tracker
    finally:
        tracker.restore()


@pytest.fixture(scope="session")
def browser() -> Generator[Any, None, None]:
    from playwright.sync_api import sync_playwright

    os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", "/opt/ms-playwright")
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        try:
            yield b
        finally:
            b.close()


@pytest.fixture(scope="function")
def page(browser: Any) -> Generator[Any, None, None]:
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    pg = context.new_page()
    pg.set_default_timeout(10_000)
    page_errors: list[str] = []
    pg.on("pageerror", lambda err: page_errors.append(str(err)))
    pg._e2e_page_errors = page_errors  # type: ignore[attr-defined]
    try:
        yield pg
    finally:
        context.close()
