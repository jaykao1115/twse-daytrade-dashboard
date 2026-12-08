"""Tier 2: Boundary, Negative & Edge-Case REST API & WebSocket Tests (F1–F9).

31 boundary/negative/edge tests (≥5 per feature area):
- 2.1 Health & Config (6)
- 2.2 Watchlist CRUD & Import (6)
- 2.3 Targets CRUD & 6-Tier TWSE Tick Boundaries (6)
- 2.4 Quotes, Candles & Simulator Boundaries (7)
- 2.5 Alerts & WebSocket Relay Edge Cases (6)
"""

from __future__ import annotations

import time

import pytest

from helpers.api_client import ApiClient
from helpers.twse_oracle import is_valid_twse_tick, step_twse_tick, tick_size_for
from helpers.ui_helpers import alerts_for_rules, quote_for
from helpers.ws_client import WebSocketClosedError, WebSocketError

pytestmark = [pytest.mark.tier2, pytest.mark.api]


# ---------------------------------------------------------------------------
# 2.1 Health & Config (6 tests)
# ---------------------------------------------------------------------------


def test_t2_hc_01_fugle_key_never_returned_raw_anywhere(api: ApiClient, ws_factory, clean_state):
    secret = "SUPER_SECRET_FUGLE_TOKEN_XYZ999"
    post_resp = api.update_config({"fugleApiKey": secret})
    assert post_resp.status_code == 200
    assert secret not in post_resp.text
    masked = post_resp.json()["fugleKeyMasked"]
    assert isinstance(masked, str) and masked != secret

    get_cfg = api.get_config()
    assert secret not in get_cfg.text

    health = api.health()
    assert secret not in health.text

    ws = ws_factory()
    init_msg = ws.recv_json(timeout=5.0)
    assert secret not in str(init_msg)


def test_t2_hc_02_partial_config_update_preserves_in_memory_key(api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": "fugle_keep_me_8888"}).status_code == 200
    upd = api.update_config({"feeDiscount": 0.5})
    assert upd.status_code == 200
    cfg = upd.json()
    assert cfg["fugleKeyConfigured"] is True
    assert cfg["fugleKeyMasked"] is not None
    assert abs(cfg["feeDiscount"] - 0.5) < 1e-6


def test_t2_hc_03_clear_key_with_empty_string(api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": "fugle_temp_key_777"}).status_code == 200
    clr = api.update_config({"fugleApiKey": ""})
    assert clr.status_code == 200
    assert clr.json()["fugleKeyConfigured"] is False
    assert clr.json()["fugleKeyMasked"] is None
    assert api.health().json()["fugle"]["configured"] is False


def test_t2_hc_04_live_mode_without_api_key_safe_handling(api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": ""}).status_code == 200
    resp = api.update_config({"mode": "live"})
    assert resp.status_code in (200, 400, 422), f"Unexpected status {resp.status_code}: {resp.text}"
    health = api.health()
    assert health.status_code == 200 and health.json()["status"] == "ok"
    if resp.status_code == 200:
        assert health.json()["wsConnected"] is False
    # Recoverable back to demo
    back = api.update_config({"mode": "demo"})
    assert back.status_code == 200 and back.json()["mode"] == "demo"


def test_t2_hc_05_live_mode_with_invalid_key_does_not_crash(api: ApiClient, clean_state):
    resp = api.update_config({"fugleApiKey": "invalid_key_000", "mode": "live"})
    assert resp.status_code in (200, 400)
    time.sleep(0.3)
    health = api.health()
    assert health.status_code == 200 and health.json()["status"] == "ok"
    back = api.update_config({"mode": "demo", "fugleApiKey": ""})
    assert back.status_code == 200 and back.json()["mode"] == "demo"


def test_t2_hc_06_invalid_config_parameters_rejected_safely(api: ApiClient, clean_state):
    for bad in ({"mode": "invalid"}, {"feeDiscount": -1}, {"feeDiscount": 0}, {"feeDiscount": "abc"}):
        resp = api.update_config(bad)
        assert resp.status_code != 500, f"500 error on {bad}: {resp.text}"
        if resp.status_code == 200:
            cfg = api.get_config().json()
            assert cfg["mode"] in ("demo", "live")
            assert cfg["feeDiscount"] > 0


# ---------------------------------------------------------------------------
# 2.2 Watchlist CRUD & Import (6 tests)
# ---------------------------------------------------------------------------


def test_t2_wl_01_empty_whitespace_missing_symbol_rejected(api: ApiClient, clean_state):
    before = len(api.get_watchlist().json()["items"])
    for payload in ({}, {"symbol": ""}, {"symbol": "   "}):
        resp = api.add_watchlist_raw(payload)
        assert resp.status_code in (400, 422), f"Expected 400/422 for {payload}, got {resp.status_code}"
    assert len(api.get_watchlist().json()["items"]) == before


def test_t2_wl_02_xss_path_traversal_special_chars_rejected(api: ApiClient, clean_state):
    bad_symbols = ["<script>alert(1)</script>", "../etc", "2330;DROP", "BAD!!SYM"]
    for sym in bad_symbols:
        resp = api.add_watchlist(sym)
        assert resp.status_code in (400, 422), f"Expected 400/422 for {sym!r}, got {resp.status_code}"
    stored = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    for sym in bad_symbols:
        assert sym not in stored


def test_t2_wl_03_duplicate_watchlist_entry_returns_409(api: ApiClient, clean_state):
    resp = api.add_watchlist("2330")
    assert resp.status_code == 409
    items = api.get_watchlist().json()["items"]
    assert sum(1 for i in items if i["symbol"] == "2330") == 1


def test_t2_wl_04_delete_nonexistent_symbol_no_500(api: ApiClient, clean_state):
    before = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    resp = api.delete_watchlist("9999")
    assert resp.status_code in (200, 404)
    after = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    assert before == after


def test_t2_wl_05_malformed_json_on_import_returns_400(api: ApiClient, clean_state):
    resp = api.import_watchlist_raw("{ invalid json")
    assert resp.status_code == 400
    assert api.health().status_code == 200


def test_t2_wl_06_tainted_symbols_in_import_never_stored(api: ApiClient, clean_state):
    resp = api.import_watchlist({"daytrade": ["<img src=x>", ""], "swing": "not-an-array"})
    assert resp.status_code in (200, 400, 422)
    stored = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    assert "<img src=x>" not in stored
    assert "" not in stored


# ---------------------------------------------------------------------------
# 2.3 Targets CRUD & 6-Tier TWSE Tick Boundaries (6 tests)
# ---------------------------------------------------------------------------


def test_t2_tg_01_six_tier_boundary_exactness(api: ApiClient, clean_state):
    boundary_prices = [
        9.99, 10.00, 10.05,
        49.95, 50.00, 50.10,
        99.90, 100.00, 100.50,
        499.50, 500.00, 501.00,
        999.00, 1000.00, 1005.00,
    ]
    for price in boundary_prices:
        resp = api.create_target(
            {"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": price, "enabled": True}
        )
        assert resp.status_code == 201, f"Boundary tick {price} failed: {resp.text}"
        t = resp.json()["target"]
        clean_state.track_target(t["id"])
        assert abs(t["targetPrice"] - price) < 1e-6


def test_t2_tg_02_off_tick_prices_snapped_or_rejected(api: ApiClient, clean_state):
    off_ticks = [10.02, 50.05, 100.2, 500.5, 1002.0]
    for price in off_ticks:
        resp = api.create_target(
            {"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": price, "enabled": True}
        )
        assert resp.status_code in (201, 400, 422), f"Unexpected {resp.status_code} for {price}"
        if resp.status_code == 201:
            t = resp.json()["target"]
            clean_state.track_target(t["id"])
            assert is_valid_twse_tick(t["targetPrice"]), f"Un-snapped invalid tick saved: {t['targetPrice']}"
            assert abs(t["targetPrice"] - price) <= tick_size_for(price) + 1e-6


def test_t2_tg_03_zero_negative_null_string_target_price_rejected(api: ApiClient, clean_state):
    before = len(api.get_targets().json()["targets"])
    for bad_price in (0, -50, None, "abc"):
        resp = api.create_target(
            {"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": bad_price, "enabled": True}
        )
        assert resp.status_code in (400, 422), f"Expected 400/422 for price={bad_price!r}, got {resp.status_code}"
    assert len(api.get_targets().json()["targets"]) == before


def test_t2_tg_04_invalid_type_condition_or_symbol_rejected(api: ApiClient, clean_state):
    bad_payloads = [
        {"symbol": "2330", "type": "invalid_type", "condition": "gte", "targetPrice": 100, "enabled": True},
        {"symbol": "2330", "type": "custom", "condition": "eq", "targetPrice": 100, "enabled": True},
        {"symbol": "", "type": "custom", "condition": "gte", "targetPrice": 100, "enabled": True},
    ]
    for payload in bad_payloads:
        resp = api.create_target(payload)
        assert resp.status_code in (400, 422), f"Expected 400/422 for {payload}, got {resp.status_code}"


def test_t2_tg_05_nonexistent_target_id_put_and_delete_404(api: ApiClient, clean_state):
    put_resp = api.update_target("does-not-exist-999", {"enabled": False})
    assert put_resp.status_code == 404
    del_resp = api.delete_target("does-not-exist-999")
    assert del_resp.status_code == 404


def test_t2_tg_06_invalid_put_preserves_existing_target(api: ApiClient, clean_state):
    p = step_twse_tick(quote_for(api, "2330")["referencePrice"], 1)
    t = api.create_target({"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": p, "enabled": True}).json()["target"]
    clean_state.track_target(t["id"])

    bad = api.update_target(t["id"], {"targetPrice": -10})
    assert bad.status_code in (400, 422)
    stored = [x for x in api.get_targets().json()["targets"] if x["id"] == t["id"]][0]
    assert abs(stored["targetPrice"] - p) < 1e-6


# ---------------------------------------------------------------------------
# 2.4 Quotes, Candles & Simulator Boundaries (7 tests)
# ---------------------------------------------------------------------------


def test_t2_qs_01_trigger_price_clamped_at_limit_up(api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    resp = api.trigger_price("2330", ref * 1.50)
    assert resp.status_code == 200
    q = resp.json()["quote"]
    assert abs(q["lastPrice"] - q["limitUpPrice"]) < 1e-6
    assert q["isLimitUp"] is True
    assert q["isLimitDown"] is False
    assert is_valid_twse_tick(q["limitUpPrice"])
    assert q["limitUpPrice"] <= ref * 1.10 + 1e-9


def test_t2_qs_02_trigger_price_clamped_at_limit_down(api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    resp = api.trigger_price("2330", ref * 0.50)
    assert resp.status_code == 200
    q = resp.json()["quote"]
    assert abs(q["lastPrice"] - q["limitDownPrice"]) < 1e-6
    assert q["isLimitDown"] is True
    assert q["isLimitUp"] is False
    assert is_valid_twse_tick(q["limitDownPrice"])
    assert q["limitDownPrice"] >= ref * 0.90 - 1e-9


def test_t2_qs_03_trigger_price_rejected_in_live_mode(api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": "dummy_live_key_1234", "mode": "live"}).status_code == 200
    resp = api.trigger_price("2330", 100)
    assert resp.status_code == 400


def test_t2_qs_04_trigger_price_invalid_symbol_or_price_400(api: ApiClient, clean_state):
    for sym, pr in (("INVALID_SYM", 100), ("2330", 0), ("2330", -5), ("2330", "bad")):
        resp = api.trigger_price(sym, pr)
        assert resp.status_code in (400, 422), f"Expected 400/422 for ({sym}, {pr}), got {resp.status_code}"


def test_t2_qs_05_invalid_simulator_speed_rejected(api: ApiClient, clean_state):
    for bad_spd in (3, 0, -1):
        resp = api.sim_control({"speed": bad_spd})
        assert resp.status_code != 500
        assert api.get_config().json()["simSpeed"] in (1, 2, 5)


def test_t2_qs_06_unknown_symbol_candles_no_500(api: ApiClient, clean_state):
    resp = api.get_candles("UNKNOWN999")
    assert resp.status_code in (200, 404)
    if resp.status_code == 200:
        assert resp.json().get("candles") == []


def test_t2_qs_07_sparse_order_book_and_market_order_tagging(api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    for extreme in (ref * 1.50, ref * 0.50):
        q = api.trigger_price("2330", extreme).json()["quote"]
        assert isinstance(q["bids"], list)
        assert isinstance(q["asks"], list)
        for lvl in q["bids"] + q["asks"]:
            if lvl["price"] == 0:
                assert lvl.get("isMarketOrder") is True
            else:
                assert not lvl.get("isMarketOrder")


# ---------------------------------------------------------------------------
# 2.5 Alerts & WebSocket Relay Edge Cases (6 tests)
# ---------------------------------------------------------------------------


def test_t2_aw_01_edge_triggering_anti_spam(api: ApiClient, ws_factory, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    first = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(first) == 1

    second = alerts_for_rules(api.trigger_price("2330", step_twse_tick(target_p, 1)).json()["triggeredAlerts"], t["id"])
    assert len(second) == 0

    alerts = [a for a in api.get_alerts().json()["alerts"] if a["ruleId"] == t["id"]]
    assert len(alerts) == 1


def test_t2_aw_02_manual_rearm_fires_distinct_alert(api: ApiClient, ws_factory, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    ev1_list = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(ev1_list) == 1
    ev1 = ev1_list[0]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    assert api.update_target(t["id"], {"triggeredAt": None}).status_code == 200

    ws = ws_factory()
    ws.recv_json(timeout=5.0)
    ev2_list = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(ev2_list) == 1
    assert ev2_list[0]["id"] != ev1["id"]

    ws_ev = ws.recv_until(
        lambda m: m.get("type") == "alert" and m.get("data", {}).get("id") == ev2_list[0]["id"],
        timeout=5.0,
    )
    assert ws_ev["data"]["ruleId"] == t["id"]


def test_t2_aw_03_disabled_target_never_fires(api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": False}
    ).json()["target"]
    clean_state.track_target(t["id"])

    trig = alerts_for_rules(api.trigger_price("2330", step_twse_tick(ref, 2)).json()["triggeredAlerts"], t["id"])
    assert trig == []
    assert all(a["ruleId"] != t["id"] for a in api.get_alerts().json()["alerts"])


def test_t2_aw_04_ack_nonexistent_alert_returns_404(api: ApiClient, clean_state):
    resp = api.ack_alert("non-existent-alert-999")
    assert resp.status_code == 404


def test_t2_aw_05_malformed_ws_frames_do_not_crash_server(api: ApiClient, ws_factory, clean_state):
    ws = ws_factory()
    ws.recv_json(timeout=5.0)
    try:
        ws.send_text("{{{bad json")
        ws.send_json({"type": "unknown_cmd"})
        ws.send_json({"type": "ping"})
        pong = ws.recv_until(lambda m: m.get("type") == "pong", timeout=3.0)
        assert pong["type"] == "pong"
    except (WebSocketClosedError, WebSocketError):
        # Acceptable if server closes only the misbehaving socket; verify fresh socket still works
        ws2 = ws_factory()
        assert ws2.recv_json(timeout=5.0)["type"] == "init"
        ws2.send_json({"type": "ping"})
        assert ws2.recv_until(lambda m: m.get("type") == "pong", timeout=3.0)["type"] == "pong"

    assert api.health().status_code == 200


def test_t2_aw_06_multi_client_ws_fan_out(api: ApiClient, ws_factory, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    ws_a = ws_factory()
    ws_b = ws_factory()
    ws_a.recv_json(timeout=5.0)
    ws_b.recv_json(timeout=5.0)

    ev_list = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(ev_list) == 1
    ev = ev_list[0]
    msg_a = ws_a.recv_until(lambda m: m.get("type") == "alert" and m.get("data", {}).get("id") == ev["id"], timeout=5.0)
    msg_b = ws_b.recv_until(lambda m: m.get("type") == "alert" and m.get("data", {}).get("id") == ev["id"], timeout=5.0)
    assert msg_a["data"]["id"] == msg_b["data"]["id"] == ev["id"]
