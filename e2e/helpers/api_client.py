"""Thin opaque-box REST API client wrapper over /api/* endpoints (PROJECT.md §3)."""

from __future__ import annotations

from typing import Any

import requests


class ApiClient:
    """HTTP client targeting all canonical /api/* endpoints."""

    def __init__(self, base_url: str, timeout: float = 10.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.session = requests.Session()

    def _url(self, path: str) -> str:
        return f"{self.base_url}{path}"

    def request(self, method: str, path: str, **kwargs: Any) -> requests.Response:
        kwargs.setdefault("timeout", self.timeout)
        return self.session.request(method, self._url(path), **kwargs)

    # Health & Config
    def health(self) -> requests.Response:
        return self.request("GET", "/api/health")

    def get_config(self) -> requests.Response:
        return self.request("GET", "/api/config")

    def update_config(self, payload: dict[str, Any]) -> requests.Response:
        return self.request("POST", "/api/config", json=payload)

    # Watchlist & Import
    def get_watchlist(self) -> requests.Response:
        return self.request("GET", "/api/watchlist")

    def add_watchlist(self, symbol: str, name: str | None = None) -> requests.Response:
        body: dict[str, Any] = {"symbol": symbol}
        if name is not None:
            body["name"] = name
        return self.request("POST", "/api/watchlist", json=body)

    def add_watchlist_raw(self, payload: dict[str, Any]) -> requests.Response:
        return self.request("POST", "/api/watchlist", json=payload)

    def delete_watchlist(self, symbol: str) -> requests.Response:
        return self.request("DELETE", f"/api/watchlist/{symbol}")

    def import_watchlist(self, payload: dict[str, Any]) -> requests.Response:
        return self.request("POST", "/api/import/watchlist", json=payload)

    def import_watchlist_raw(self, raw_body: str) -> requests.Response:
        return self.request(
            "POST",
            "/api/import/watchlist",
            data=raw_body.encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )

    # Targets
    def get_targets(self, symbol: str | None = None) -> requests.Response:
        params = {"symbol": symbol} if symbol is not None else None
        return self.request("GET", "/api/targets", params=params)

    def create_target(self, payload: dict[str, Any]) -> requests.Response:
        return self.request("POST", "/api/targets", json=payload)

    def update_target(self, target_id: str, payload: dict[str, Any]) -> requests.Response:
        return self.request("PUT", f"/api/targets/{target_id}", json=payload)

    def delete_target(self, target_id: str) -> requests.Response:
        return self.request("DELETE", f"/api/targets/{target_id}")

    # Quotes, Candles & Simulator
    def get_quotes(self) -> requests.Response:
        return self.request("GET", "/api/quotes")

    def get_candles(self, symbol: str) -> requests.Response:
        return self.request("GET", f"/api/candles/{symbol}")

    def sim_control(self, payload: dict[str, Any]) -> requests.Response:
        return self.request("POST", "/api/sim/control", json=payload)

    def trigger_price(self, symbol: str, price: Any) -> requests.Response:
        return self.request("POST", "/api/sim/trigger-price", json={"symbol": symbol, "price": price})

    # Alerts
    def get_alerts(self) -> requests.Response:
        return self.request("GET", "/api/alerts")

    def ack_alert(self, alert_id: str) -> requests.Response:
        return self.request("POST", f"/api/alerts/{alert_id}/ack")

    def clear_alerts(self) -> requests.Response:
        return self.request("DELETE", "/api/alerts")

    def close(self) -> None:
        self.session.close()
