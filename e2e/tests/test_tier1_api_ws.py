"""Tier 1: Isolated Happy-Path REST API & WebSocket Contract Tests (F1–F9).

35 isolated happy-path tests (7 per feature area):
- 1.1 Health & Config (7)
- 1.2 Watchlist CRUD & Import (7)
- 1.3 Targets CRUD & TWSE Tick Math (7)
- 1.4 Quotes, Candles & Demo Simulator (7)
- 1.5 Alerts & WebSocket Relay (7)
"""

from __future__ import annotations

import pytest

from helpers.api_client import ApiClient
from helpers.twse_oracle import (
    daily_limits,
    is_valid_twse_tick,
    is_valid_unix_ms,
    step_twse_tick,
)
from helpers.ui_helpers import alerts_for_rules, quote_for

pytestmark = [pytest.mark.tier1, pytest.mark.api]


# ---------------------------------------------------------------------------
# 1.1 Health & Config (7 tests)
# ---------------------------------------------------------------------------


def test_t1_hc_01_health_canonical_schema(api: ApiClient):
    resp = api.health()
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["mode"] in ("demo", "live")
    assert isinstance(data["wsConnected"], bool)
    assert isinstance(data["uptimeMs"], (int, float)) and data["uptimeMs"] >= 0
    fugle = data["fugle"]
    assert isinstance(fugle["configured"], bool)
    assert isinstance(fugle["wsSlotsUsed"], int) and fugle["wsSlotsUsed"] >= 0
    assert fugle["wsSlotsMax"] == 5
    assert fugle["rateLimitRemaining"] is None or isinstance(fugle["rateLimitRemaining"], (int, float))
    assert fugle["lastError"] is None or isinstance(fugle["lastError"], str)


def test_t1_hc_02_default_demo_config(api: ApiClient, clean_state):
    resp = api.get_config()
    assert resp.status_code == 200
    cfg = resp.json()
    assert cfg["mode"] == "demo"
    assert cfg["fugleKeyConfigured"] is False
    assert cfg["fugleKeyMasked"] is None
    assert isinstance(cfg["simRunning"], bool)
    assert cfg["simSpeed"] in (1, 2, 5)
    assert isinstance(cfg["feeDiscount"], (int, float)) and cfg["feeDiscount"] > 0
    assert isinstance(cfg["v6Guardrails"], dict)


def test_t1_hc_03_update_fee_discount(api: ApiClient, clean_state):
    resp = api.update_config({"feeDiscount": 0.28})
    assert resp.status_code == 200
    assert abs(resp.json()["feeDiscount"] - 0.28) < 1e-6

    check = api.get_config()
    assert check.status_code == 200
    assert abs(check.json()["feeDiscount"] - 0.28) < 1e-6


def test_t1_hc_04_update_v6_guardrails_preserves_other_fields(api: ApiClient, clean_state):
    initial = api.get_config().json()
    guardrails = dict(initial["v6Guardrails"])
    # Mutate numeric guardrail fields if present, or set standard v6 fields
    if "maxPrice" in guardrails:
        guardrails["maxPrice"] = 250
    elif "maxStockPrice" in guardrails:
        guardrails["maxStockPrice"] = 250
    else:
        guardrails["maxPrice"] = 250

    resp = api.update_config({"v6Guardrails": guardrails})
    assert resp.status_code == 200
    updated = resp.json()
    assert updated["mode"] == initial["mode"]
    assert abs(updated["feeDiscount"] - initial["feeDiscount"]) < 1e-6
    assert isinstance(updated["v6Guardrails"], dict)


def test_t1_hc_05_configure_fugle_api_key_masked(api: ApiClient, clean_state):
    raw_key = "fugle_demo_key_12345678"
    resp = api.update_config({"fugleApiKey": raw_key})
    assert resp.status_code == 200
    cfg = resp.json()
    assert cfg["fugleKeyConfigured"] is True
    assert isinstance(cfg["fugleKeyMasked"], str) and len(cfg["fugleKeyMasked"]) > 0
    assert cfg["fugleKeyMasked"] != raw_key
    assert raw_key not in resp.text

    health = api.health().json()
    assert health["fugle"]["configured"] is True


def test_t1_hc_06_clear_fugle_api_key_with_empty_string(api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": "fugle_demo_key_12345678"}).status_code == 200
    resp = api.update_config({"fugleApiKey": ""})
    assert resp.status_code == 200
    cfg = resp.json()
    assert cfg["fugleKeyConfigured"] is False
    assert cfg["fugleKeyMasked"] is None
    assert api.health().json()["fugle"]["configured"] is False


def test_t1_hc_07_switch_mode_demo_live_demo(api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": "fugle_test_key_999999"}).status_code == 200
    live_resp = api.update_config({"mode": "live"})
    assert live_resp.status_code == 200
    assert live_resp.json()["mode"] == "live"
    assert api.health().json()["mode"] == "live"

    demo_resp = api.update_config({"mode": "demo", "fugleApiKey": ""})
    assert demo_resp.status_code == 200
    assert demo_resp.json()["mode"] == "demo"
    assert api.health().json()["mode"] == "demo"


# ---------------------------------------------------------------------------
# 1.2 Watchlist CRUD & Import (7 tests)
# ---------------------------------------------------------------------------


def test_t1_wl_01_default_demo_watchlist_seeded(api: ApiClient, clean_state):
    resp = api.get_watchlist()
    assert resp.status_code == 200
    items = resp.json()["items"]
    assert isinstance(items, list) and len(items) >= 8
    symbols = {item["symbol"] for item in items}
    for expected in ("2330", "2317", "2454", "2603", "2382", "3231", "2303", "3017"):
        assert expected in symbols


def test_t1_wl_02_add_symbol_with_custom_name(api: ApiClient, clean_state):
    clean_state.track_symbol("2881")
    resp = api.add_watchlist("2881", name="富邦金")
    assert resp.status_code == 201
    item = resp.json()["item"]
    assert item["symbol"] == "2881"
    assert item["name"] == "富邦金"

    wl = api.get_watchlist().json()["items"]
    assert any(i["symbol"] == "2881" for i in wl)


def test_t1_wl_03_add_symbol_without_name(api: ApiClient, clean_state):
    clean_state.track_symbol("2882")
    resp = api.add_watchlist("2882")
    assert resp.status_code == 201
    item = resp.json()["item"]
    assert item["symbol"] == "2882"
    assert isinstance(item.get("name"), str) and len(item["name"]) > 0


def test_t1_wl_04_delete_existing_symbol(api: ApiClient, clean_state):
    clean_state.track_symbol("2881")
    assert api.add_watchlist("2881", name="富邦金").status_code == 201
    del_resp = api.delete_watchlist("2881")
    assert del_resp.status_code == 200
    body = del_resp.json()
    assert body["deleted"] is True
    assert body["symbol"] == "2881"

    wl = api.get_watchlist().json()["items"]
    assert all(i["symbol"] != "2881" for i in wl)


def test_t1_wl_05_import_watchlist_daytrade_and_swing(api: ApiClient, clean_state):
    clean_state.track_symbol("2886")
    clean_state.track_symbol("2891")
    payload = {
        "date": "2026-12-07",
        "daytrade": ["2886", "2330"],
        "swing": ["2891"],
    }
    resp = api.import_watchlist(payload)
    assert resp.status_code == 200
    body = resp.json()
    assert "2886" in body["added"]
    assert "2891" in body["added"]
    assert "2330" in body["skipped"]
    syms = {i["symbol"] for i in body["items"]}
    assert {"2886", "2891", "2330"}.issubset(syms)


def test_t1_wl_06_import_watchlist_dedup_codes(api: ApiClient, clean_state):
    clean_state.track_symbol("2412")
    clean_state.track_symbol("2884")
    resp = api.import_watchlist({"date": "2026-12-07", "dedup_codes": ["2412", "2884"]})
    assert resp.status_code == 200
    body = resp.json()
    assert "2412" in body["added"]
    assert "2884" in body["added"]
    syms = {i["symbol"] for i in body["items"]}
    assert {"2412", "2884"}.issubset(syms)


def test_t1_wl_07_import_deduplicates_overlapping_lists(api: ApiClient, clean_state):
    clean_state.track_symbol("2885")
    resp = api.import_watchlist(
        {
            "date": "2026-12-07",
            "daytrade": ["2885"],
            "swing": ["2885"],
            "dedup_codes": ["2885"],
        }
    )
    assert resp.status_code == 200
    items = api.get_watchlist().json()["items"]
    count = sum(1 for i in items if i["symbol"] == "2885")
    assert count == 1


# ---------------------------------------------------------------------------
# 1.3 Targets CRUD & TWSE Tick Math (7 tests)
# ---------------------------------------------------------------------------


def test_t1_tg_01_create_target_rule(api: ApiClient, clean_state):
    q = quote_for(api, "2330")
    price = step_twse_tick(q["referencePrice"], -1)
    resp = api.create_target(
        {
            "symbol": "2330",
            "type": "entry_long",
            "condition": "lte",
            "targetPrice": price,
            "enabled": True,
            "note": "VWAP support",
        }
    )
    assert resp.status_code == 201
    t = resp.json()["target"]
    clean_state.track_target(t["id"])
    assert isinstance(t["id"], str) and len(t["id"]) > 0
    assert t["symbol"] == "2330"
    assert t["type"] == "entry_long"
    assert t["condition"] == "lte"
    assert abs(t["targetPrice"] - price) < 1e-6
    assert t["enabled"] is True
    assert t.get("note") == "VWAP support"
    assert is_valid_unix_ms(t["createdAt"])
    assert t.get("triggeredAt") is None


def test_t1_tg_02_list_targets_and_filter_by_symbol(api: ApiClient, clean_state):
    p1 = step_twse_tick(quote_for(api, "2330")["referencePrice"], 1)
    p2 = step_twse_tick(quote_for(api, "2317")["referencePrice"], 1)
    t1 = api.create_target({"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": p1, "enabled": True}).json()["target"]
    t2 = api.create_target({"symbol": "2317", "type": "breakout", "condition": "gte", "targetPrice": p2, "enabled": True}).json()["target"]
    clean_state.track_target(t1["id"])
    clean_state.track_target(t2["id"])

    all_targets = api.get_targets().json()["targets"]
    all_ids = {t["id"] for t in all_targets}
    assert {t1["id"], t2["id"]}.issubset(all_ids)

    filtered = api.get_targets(symbol="2330").json()["targets"]
    assert any(t["id"] == t1["id"] for t in filtered)
    assert all(t["symbol"] == "2330" for t in filtered)


def test_t1_tg_03_all_seven_target_types_and_conditions(api: ApiClient, clean_state):
    ref = quote_for(api, "2317")["referencePrice"]
    cases = [
        ("entry_long", "lte", step_twse_tick(ref, -1)),
        ("entry_short", "gte", step_twse_tick(ref, 1)),
        ("take_profit", "gte", step_twse_tick(ref, 2)),
        ("stop_loss", "lte", step_twse_tick(ref, -2)),
        ("breakout", "gte", step_twse_tick(ref, 3)),
        ("breakdown", "lte", step_twse_tick(ref, -3)),
        ("custom", "gte", step_twse_tick(ref, 4)),
    ]
    for ttype, cond, price in cases:
        resp = api.create_target(
            {"symbol": "2317", "type": ttype, "condition": cond, "targetPrice": price, "enabled": True}
        )
        assert resp.status_code == 201, f"Failed for {ttype}/{cond}: {resp.text}"
        t = resp.json()["target"]
        clean_state.track_target(t["id"])
        assert t["type"] == ttype
        assert t["condition"] == cond


def test_t1_tg_04_valid_twse_ticks_across_all_6_tiers(api: ApiClient, clean_state):
    valid_prices = [9.99, 10.05, 50.10, 100.5, 501.0, 1005.0]
    for price in valid_prices:
        resp = api.create_target(
            {"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": price, "enabled": True}
        )
        assert resp.status_code == 201, f"Rejected valid tick {price}: {resp.text}"
        t = resp.json()["target"]
        clean_state.track_target(t["id"])
        assert is_valid_twse_tick(t["targetPrice"])
        assert abs(t["targetPrice"] - price) < 1e-6


def test_t1_tg_05_update_target_rule_via_put(api: ApiClient, clean_state):
    ref = quote_for(api, "2330")["referencePrice"]
    p1 = step_twse_tick(ref, 1)
    p2 = step_twse_tick(ref, 2)
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": p1, "enabled": True, "note": "init"}
    ).json()["target"]
    clean_state.track_target(t["id"])

    upd = api.update_target(
        t["id"],
        {"targetPrice": p2, "condition": "lte", "type": "take_profit", "note": "updated", "enabled": False},
    )
    assert upd.status_code == 200
    ut = upd.json()["target"]
    assert abs(ut["targetPrice"] - p2) < 1e-6
    assert ut["condition"] == "lte"
    assert ut["type"] == "take_profit"
    assert ut.get("note") == "updated"
    assert ut["enabled"] is False


def test_t1_tg_06_toggle_target_enabled(api: ApiClient, clean_state):
    p = step_twse_tick(quote_for(api, "2330")["referencePrice"], 1)
    t = api.create_target({"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": p, "enabled": True}).json()["target"]
    clean_state.track_target(t["id"])

    off = api.update_target(t["id"], {"enabled": False})
    assert off.status_code == 200 and off.json()["target"]["enabled"] is False

    on = api.update_target(t["id"], {"enabled": True})
    assert on.status_code == 200 and on.json()["target"]["enabled"] is True


def test_t1_tg_07_delete_target_rule(api: ApiClient, clean_state):
    p = step_twse_tick(quote_for(api, "2330")["referencePrice"], 1)
    t = api.create_target({"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": p, "enabled": True}).json()["target"]

    d = api.delete_target(t["id"])
    assert d.status_code == 200
    assert d.json()["deleted"] is True
    assert d.json()["id"] == t["id"]

    remaining = api.get_targets().json()["targets"]
    assert all(r["id"] != t["id"] for r in remaining)


# ---------------------------------------------------------------------------
# 1.4 Quotes, Candles & Demo Simulator (7 tests)
# ---------------------------------------------------------------------------


def test_t1_qs_01_quotes_snapshot_schema_and_twse_bounds(api: ApiClient, clean_state):
    resp = api.get_quotes()
    assert resp.status_code == 200
    body = resp.json()
    assert body["mode"] == "demo"
    quotes = body["quotes"]
    assert isinstance(quotes, dict) and len(quotes) >= 8

    for sym, q in quotes.items():
        assert q["symbol"] == sym
        assert q["referencePrice"] > 0
        exp_down, exp_up = daily_limits(q["referencePrice"])
        assert abs(q["limitUpPrice"] - exp_up) < 1e-6
        assert abs(q["limitDownPrice"] - exp_down) < 1e-6
        assert q["limitDownPrice"] <= q["lastPrice"] <= q["limitUpPrice"]
        assert is_valid_twse_tick(q["lastPrice"])
        assert q["avgPrice"] > 0
        assert q["volume"] >= 0
        assert isinstance(q["isTrial"], bool)
        assert isinstance(q["isLimitUp"], bool)
        assert isinstance(q["isLimitDown"], bool)
        assert q["source"] == "demo"
        assert is_valid_unix_ms(q["timestamp"])


def test_t1_qs_02_five_level_order_book_invariants(api: ApiClient, clean_state):
    quotes = api.get_quotes().json()["quotes"]
    for sym, q in quotes.items():
        bids = q["bids"]
        asks = q["asks"]
        assert isinstance(bids, list) and len(bids) <= 5
        assert isinstance(asks, list) and len(asks) <= 5

        bid_prices = [b["price"] for b in bids if b["price"] > 0]
        ask_prices = [a["price"] for a in asks if a["price"] > 0]
        assert bid_prices == sorted(bid_prices, reverse=True), f"{sym} bids not descending: {bid_prices}"
        assert ask_prices == sorted(ask_prices), f"{sym} asks not ascending: {ask_prices}"
        for lvl in bids + asks:
            assert lvl["size"] >= 0
        if bid_prices and ask_prices:
            assert bid_prices[0] <= ask_prices[0], f"{sym} crossed book: {bid_prices[0]} > {ask_prices[0]}"


def test_t1_qs_03_intraday_candles_ohlcv_integrity(api: ApiClient, clean_state):
    resp = api.get_candles("2330")
    assert resp.status_code == 200
    body = resp.json()
    assert body["symbol"] == "2330"
    candles = body["candles"]
    assert isinstance(candles, list) and len(candles) >= 1

    prev_t = -1
    for c in candles:
        assert c["low"] <= c["open"] <= c["high"]
        assert c["low"] <= c["close"] <= c["high"]
        assert c["volume"] >= 0
        assert c["average"] > 0
        assert c["time"] >= prev_t
        prev_t = c["time"]


def test_t1_qs_04_simulator_pause_and_resume(api: ApiClient, clean_state):
    p = api.sim_control({"running": False})
    assert p.status_code == 200 and p.json()["simRunning"] is False
    assert api.get_config().json()["simRunning"] is False

    r = api.sim_control({"running": True})
    assert r.status_code == 200 and r.json()["simRunning"] is True
    assert api.get_config().json()["simRunning"] is True


def test_t1_qs_05_simulator_speed_1_2_5(api: ApiClient, clean_state):
    for spd in (2, 5, 1):
        resp = api.sim_control({"speed": spd})
        assert resp.status_code == 200
        assert resp.json()["simSpeed"] == spd
        assert api.get_config().json()["simSpeed"] == spd


def test_t1_qs_06_simulator_reset(api: ApiClient, clean_state):
    resp = api.sim_control({"reset": True})
    assert resp.status_code == 200
    body = resp.json()
    assert isinstance(body["simRunning"], bool)
    assert body["simSpeed"] in (1, 2, 5)
    q = quote_for(api, "2330")
    assert q["limitDownPrice"] <= q["lastPrice"] <= q["limitUpPrice"]


def test_t1_qs_07_deterministic_trigger_price_in_demo_mode(api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    q = quote_for(api, "2330")
    target_p = step_twse_tick(q["referencePrice"], 2)

    resp = api.trigger_price("2330", target_p)
    assert resp.status_code == 200
    body = resp.json()
    assert body["quote"]["symbol"] == "2330"
    assert abs(body["quote"]["lastPrice"] - target_p) < 1e-6
    assert isinstance(body["triggeredAlerts"], list)

    latest = quote_for(api, "2330")
    assert abs(latest["lastPrice"] - target_p) < 1e-6


# ---------------------------------------------------------------------------
# 1.5 Alerts & WebSocket Relay (7 tests)
# ---------------------------------------------------------------------------


def test_t1_aw_01_ws_init_handshake_payload(ws_factory, clean_state):
    ws = ws_factory()
    msg = ws.recv_json(timeout=5.0)
    assert msg["type"] == "init"
    for key in ("mode", "quotes", "candles", "watchlist", "targets", "alerts", "simRunning", "simSpeed", "fugleStatus"):
        assert key in msg, f"Missing '{key}' in WS init payload"


def test_t1_aw_02_ws_ping_pong_heartbeat(ws_factory, clean_state):
    ws = ws_factory()
    ws.recv_json(timeout=5.0)  # consume init
    ws.send_json({"type": "ping"})
    pong = ws.recv_until(lambda m: m.get("type") == "pong", timeout=5.0)
    assert pong["type"] == "pong"
    assert is_valid_unix_ms(pong["time"])


def test_t1_aw_03_ws_subscribe_and_live_quote_stream(api: ApiClient, ws_factory, clean_state):
    assert api.sim_control({"running": True, "speed": 5}).status_code == 200
    ws = ws_factory()
    ws.recv_json(timeout=5.0)  # init
    ws.send_json({"type": "subscribe", "symbols": ["2330", "2317"]})
    quote_msg = ws.recv_until(lambda m: m.get("type") == "quote", timeout=6.0)
    q = quote_msg["data"]
    assert isinstance(q["symbol"], str)
    assert is_valid_twse_tick(q["lastPrice"])
    assert is_valid_unix_ms(q["timestamp"])


def test_t1_aw_04_alert_trigger_broadcasts_ws_and_persists(api: ApiClient, ws_factory, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    # Move price below target first
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200

    target_p = step_twse_tick(ref, 2)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    ws = ws_factory()
    ws.recv_json(timeout=5.0)  # init

    trig = api.trigger_price("2330", target_p)
    assert trig.status_code == 200
    triggered = alerts_for_rules(trig.json()["triggeredAlerts"], t["id"])
    assert len(triggered) == 1

    alert_msg = ws.recv_until(
        lambda m: m.get("type") == "alert" and m.get("data", {}).get("ruleId") == t["id"],
        timeout=5.0,
    )
    ev = alert_msg["data"]
    assert ev["symbol"] == "2330"
    assert abs(ev["targetPrice"] - target_p) < 1e-6
    assert abs(ev["triggerPrice"] - target_p) < 1e-6
    assert ev["acknowledged"] is False

    alerts = api.get_alerts().json()["alerts"]
    assert any(a["id"] == ev["id"] for a in alerts)


def test_t1_aw_05_acknowledge_alert(api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    matched_trig = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(matched_trig) == 1
    ev = matched_trig[0]
    ack = api.ack_alert(ev["id"])
    assert ack.status_code == 200
    assert ack.json()["alert"]["id"] == ev["id"]
    assert ack.json()["alert"]["acknowledged"] is True

    alerts = api.get_alerts().json()["alerts"]
    matched = [a for a in alerts if a["id"] == ev["id"]]
    assert matched and matched[0]["acknowledged"] is True


def test_t1_aw_06_clear_all_alerts(api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])
    assert len(alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])) == 1

    clr = api.clear_alerts()
    assert clr.status_code == 200
    assert clr.json()["cleared"] is True
    assert api.get_alerts().json()["alerts"] == []


def test_t1_aw_07_ws_status_broadcast_on_sim_control(api: ApiClient, ws_factory, clean_state):
    ws = ws_factory()
    ws.recv_json(timeout=5.0)  # init

    assert api.sim_control({"running": False, "speed": 2}).status_code == 200
    status_msg = ws.recv_until(
        lambda m: m.get("type") == "status" and m.get("simRunning") is False and m.get("simSpeed") == 2,
        timeout=5.0,
    )
    assert status_msg["mode"] == "demo"
    assert isinstance(status_msg["wsConnected"], bool)
    assert "fugleStatus" in status_msg
