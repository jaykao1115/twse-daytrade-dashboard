"""Tier 3: Cross-Feature Combination Tests (Pairwise REST + WS + UI).

12 pairwise cross-feature tests verifying synchronized behavior across
Watchlist/Import, Target Editor, Simulator/Fugle Mode Switch, WS Relay,
Alert Center, Intraday SVG Chart, P&L Calculator, and Persistence:
- T3-01 .. T3-08: Browser UI + REST + WS cross-feature combinations
- T3-09 .. T3-12: Backend REST + WS multi-subsystem combinations
"""

from __future__ import annotations

import json
import re

import pytest
from playwright.sync_api import Page, expect

from helpers.api_client import ApiClient
from helpers.twse_oracle import step_twse_tick
from helpers.ui_helpers import (
    alerts_for_rules,
    assert_no_page_errors,
    create_target_via_ui,
    extract_numbers,
    goto_dashboard,
    quote_for,
    submit_watchlist_import_ui,
)

pytestmark = [pytest.mark.tier3]


def test_t3_01_add_stock_target_trigger_toast_log_chart_badge(
    page: Page, base_url: str, api: ApiClient, ws_factory, clean_state
):
    """F11 + F13 + F8 + F6 + F14 + F12: Add stock -> Target -> Trigger -> WS + Toast + Log + Chart."""
    clean_state.track_symbol("2881")
    assert api.sim_control({"running": False}).status_code == 200
    goto_dashboard(page, base_url)

    page.get_by_test_id("add-symbol-input").fill("2881")
    page.get_by_test_id("add-symbol-btn").click()
    expect(page.get_by_test_id("watchlist-row-2881")).to_be_visible(timeout=8_000)

    # Use 2330 (guaranteed simulated quote) for deterministic trigger-price if 2881 has no sim quote
    quotes = api.get_quotes().json()["quotes"]
    sym = "2881" if "2881" in quotes else "2330"
    ref = quotes[sym]["referencePrice"]
    assert api.trigger_price(sym, step_twse_tick(ref, -2)).status_code == 200

    target_p = step_twse_tick(ref, 2)
    create_target_via_ui(page, sym, "entry_long", "gte", target_p)
    page.wait_for_timeout(400)
    targets = api.get_targets(symbol=sym).json()["targets"]
    for t in targets:
        clean_state.track_target(t["id"])
    assert targets

    expect(page.get_by_test_id("intraday-chart").locator("svg line").first).to_be_visible(timeout=5_000)

    ws = ws_factory()
    ws.recv_json(timeout=5.0)
    assert api.trigger_price(sym, step_twse_tick(ref, 3)).status_code == 200

    ws_alert = ws.recv_until(lambda m: m.get("type") == "alert" and m.get("data", {}).get("symbol") == sym, timeout=5.0)
    assert ws_alert["data"]["symbol"] == sym
    expect(page.get_by_test_id("alert-toast")).to_be_visible(timeout=6_000)
    expect(page.get_by_test_id("alert-log")).to_contain_text(sym, timeout=6_000)
    assert_no_page_errors(page)


def test_t3_02_target_creation_and_pnl_v6_guardrail_check(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """F13 + F15 + F4: High-priced stock (>300 TWD) triggers v6 guardrail in P&L calculator."""
    goto_dashboard(page, base_url)
    q2330 = quote_for(api, "2330")
    calc = page.get_by_test_id("pnl-calculator")
    num_inputs = calc.locator("input[type='number']")
    entry = max(400.0, float(q2330["referencePrice"]))
    num_inputs.nth(0).fill(str(entry))
    num_inputs.nth(1).fill(str(entry + 5))
    if num_inputs.count() >= 3:
        num_inputs.nth(2).fill(str(round(entry * 0.95, 1)))
    page.wait_for_timeout(300)
    assert re.search(r"300|風險|警示|超標|違規|guardrail|warning", calc.inner_text(), re.I)
    assert_no_page_errors(page)


def test_t3_03_demo_playback_and_live_demo_mode_switch_sync(
    page: Page, base_url: str, api: ApiClient, ws_factory, clean_state
):
    """F10 + F16 + F6 + F7 + F8: Speed/pause + Demo->Live->Demo synchronized across UI, REST, WS."""
    goto_dashboard(page, base_url)
    page.get_by_test_id("sim-speed-select").select_option("5")
    page.get_by_test_id("sim-play-pause-btn").click()
    page.wait_for_timeout(400)
    assert api.get_config().json()["simSpeed"] == 5

    ws = ws_factory()
    ws.recv_json(timeout=5.0)

    page.get_by_test_id("open-settings-btn").click()
    expect(page.get_by_test_id("settings-modal")).to_be_visible()
    page.get_by_test_id("fugle-key-input").fill("dummy_live_key_t3")
    page.get_by_test_id("mode-select").select_option("live")
    page.get_by_test_id("save-settings-btn").click()

    ws.recv_until(lambda m: m.get("type") == "status" and m.get("mode") == "live", timeout=5.0)
    expect(page.get_by_test_id("mode-banner")).to_contain_text(re.compile(r"富果|LIVE", re.I), timeout=5_000)
    assert api.trigger_price("2330", 100).status_code == 400

    # Switch back to Demo
    page.get_by_test_id("open-settings-btn").click()
    page.get_by_test_id("mode-select").select_option("demo")
    page.get_by_test_id("save-settings-btn").click()
    ws.recv_until(lambda m: m.get("type") == "status" and m.get("mode") == "demo", timeout=5.0)
    expect(page.get_by_test_id("mode-banner")).to_contain_text(re.compile(r"模擬|DEMO", re.I), timeout=5_000)
    assert_no_page_errors(page)


def test_t3_04_target_disable_re_enable_trigger_interaction(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """F13 + F8 + F14: Disabled target fires 0 alerts; re-enabled target fires 1 alert."""
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2317")["referencePrice"]
    assert api.trigger_price("2317", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2317", "type": "entry_long", "condition": "gte", "targetPrice": target_p, "enabled": False}
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    assert alerts_for_rules(api.trigger_price("2317", step_twse_tick(ref, 3)).json()["triggeredAlerts"], t["id"]) == []
    assert alerts_for_rules(api.get_alerts().json()["alerts"], t["id"]) == []

    # Reset price below, re-enable, trigger again
    assert api.trigger_price("2317", step_twse_tick(ref, -2)).status_code == 200
    assert api.update_target(t["id"], {"enabled": True}).status_code == 200
    assert len(alerts_for_rules(api.trigger_price("2317", step_twse_tick(ref, 3)).json()["triggeredAlerts"], t["id"])) == 1
    expect(page.get_by_test_id("alert-log")).to_contain_text("2317", timeout=6_000)
    assert_no_page_errors(page)


def test_t3_05_import_watchlist_then_select_chart_and_orderbook(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """F5 + F11 + F12: Import JSON -> select imported symbol -> chart & order book render."""
    clean_state.track_symbol("2891")
    clean_state.track_symbol("3034")
    goto_dashboard(page, base_url)
    submit_watchlist_import_ui(page, json.dumps({"date": "2026-12-07", "daytrade": ["2891", "3034"]}))
    expect(page.get_by_test_id("watchlist-row-3034")).to_be_visible(timeout=8_000)
    page.get_by_test_id("watchlist-row-3034").click()
    expect(page.get_by_test_id("intraday-chart")).to_be_visible()
    expect(page.get_by_test_id("order-book")).to_be_visible()
    assert_no_page_errors(page)


def test_t3_06_settings_fee_discount_updates_pnl_calculator(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """F16 + F15: Changing feeDiscount in Settings recalculates net P&L."""
    # Establish a deterministic baseline (1.0 = no discount) well above the 20 TWD fee floor
    assert api.update_config({"feeDiscount": 1.0}).status_code == 200
    goto_dashboard(page, base_url)
    calc = page.get_by_test_id("pnl-calculator")
    expect(calc).to_be_visible(timeout=5_000)
    num_inputs = calc.locator("input[type='number']")
    num_inputs.nth(0).fill("200")
    num_inputs.nth(1).fill("205")
    page.wait_for_timeout(250)
    before_nums = extract_numbers(calc.inner_text())
    assert before_nums, "Expected numeric P&L output at baseline feeDiscount=1.0"

    # Update feeDiscount to 0.28 (at 200->205 1 lot, fees are 79/81 TWD, well above 20 TWD floor)
    assert api.update_config({"feeDiscount": 0.28}).status_code == 200
    assert abs(api.get_config().json()["feeDiscount"] - 0.28) < 1e-6

    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_test_id("mode-banner")).to_be_visible(timeout=10_000)
    expect(page.get_by_test_id("watchlist-row-2330")).to_be_visible(timeout=10_000)
    calc = page.get_by_test_id("pnl-calculator")
    expect(calc).to_be_visible(timeout=10_000)
    num_inputs = calc.locator("input[type='number']")
    num_inputs.nth(0).fill("200")
    num_inputs.nth(1).fill("205")
    page.wait_for_timeout(250)
    after_nums = extract_numbers(calc.inner_text())
    assert after_nums, "Expected numeric P&L output at updated feeDiscount=0.28"
    assert after_nums != before_nums, (
        f"Expected P&L calculator output to update when feeDiscount changed 1.0 -> 0.28 "
        f"(before={before_nums}, after={after_nums})"
    )
    assert_no_page_errors(page)


def test_t3_07_persistence_across_browser_reload(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """F9 + F11 + F13 + F14: Watchlist + target + acknowledged alert survive page.reload()."""
    clean_state.track_symbol("2885")
    assert api.sim_control({"running": False}).status_code == 200
    assert api.add_watchlist("2885", name="元大金").status_code == 201
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": step_twse_tick(ref, 1), "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])
    ev_list = alerts_for_rules(api.trigger_price("2330", step_twse_tick(ref, 2)).json()["triggeredAlerts"], t["id"])
    assert len(ev_list) == 1
    ev = ev_list[0]
    assert api.ack_alert(ev["id"]).status_code == 200

    goto_dashboard(page, base_url)
    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_test_id("watchlist-row-2885")).to_be_visible(timeout=8_000)
    expect(page.get_by_test_id("alert-log")).to_contain_text("2330", timeout=6_000)
    assert any(x["id"] == t["id"] for x in api.get_targets(symbol="2330").json()["targets"])
    assert_no_page_errors(page)


def test_t3_08_multi_tab_ws_fan_out_synchronization(
    browser, base_url: str, api: ApiClient, clean_state
):
    """F6 + F11 + F14: Triggering alert in Tab A updates Tab B live via /ws without reload."""
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 2)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    try:
        page_a = ctx.new_page()
        page_b = ctx.new_page()
        goto_dashboard(page_a, base_url)
        goto_dashboard(page_b, base_url)

        assert api.trigger_price("2330", target_p).status_code == 200
        expect(page_b.get_by_test_id("alert-toast")).to_be_visible(timeout=6_000)
        expect(page_b.get_by_test_id("alert-log")).to_contain_text("2330", timeout=6_000)
    finally:
        ctx.close()


def test_t3_09_api_import_target_trigger_ack_rearm_retrigger(
    api: ApiClient, ws_factory, clean_state
):
    """F5 + F3 + F8 + F9 + F6: Full REST+WS lifecycle with re-arm & second distinct alert."""
    clean_state.track_symbol("2886")
    assert api.import_watchlist({"date": "2026-12-07", "daytrade": ["2886"]}).status_code == 200
    assert api.sim_control({"running": False}).status_code == 200

    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    ws = ws_factory()
    init_msg = ws.recv_json(timeout=5.0)
    assert any(item["symbol"] == "2886" for item in init_msg["watchlist"])

    ev1_list = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(ev1_list) == 1
    ev1 = ev1_list[0]
    ws.recv_until(lambda m: m.get("type") == "alert" and m.get("data", {}).get("id") == ev1["id"], timeout=5.0)
    assert api.ack_alert(ev1["id"]).json()["alert"]["acknowledged"] is True

    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    assert api.update_target(t["id"], {"triggeredAt": None}).status_code == 200
    ev2_list = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(ev2_list) == 1
    ev2 = ev2_list[0]
    assert ev2["id"] != ev1["id"]
    ws.recv_until(lambda m: m.get("type") == "alert" and m.get("data", {}).get("id") == ev2["id"], timeout=5.0)


def test_t3_10_api_multi_target_independent_state_same_symbol(api: ApiClient, clean_state):
    """F3 + F8 + F9: entry_long, stop_loss, take_profit on same symbol fire independently."""
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", ref).status_code == 200

    p_entry = step_twse_tick(ref, -2)
    p_sl = step_twse_tick(ref, -5)
    p_tp = step_twse_tick(ref, 2)
    created_ids: list[str] = []
    for tt, cond, pr in (("entry_long", "lte", p_entry), ("stop_loss", "lte", p_sl), ("take_profit", "gte", p_tp)):
        t = api.create_target({"symbol": "2330", "type": tt, "condition": cond, "targetPrice": pr, "enabled": True}).json()["target"]
        clean_state.track_target(t["id"])
        created_ids.append(t["id"])

    a1 = alerts_for_rules(api.trigger_price("2330", p_entry).json()["triggeredAlerts"], *created_ids)
    assert [a["type"] for a in a1] == ["entry_long"]

    a2 = alerts_for_rules(api.trigger_price("2330", p_tp).json()["triggeredAlerts"], *created_ids)
    assert [a["type"] for a in a2] == ["take_profit"]

    a3 = alerts_for_rules(api.trigger_price("2330", p_sl).json()["triggeredAlerts"], *created_ids)
    assert [a["type"] for a in a3] == ["stop_loss"]


def test_t3_11_api_watchlist_add_subscribe_target_delete_resilience(api: ApiClient, ws_factory, clean_state):
    """F9 + F6 + F8: Deleting a subscribed symbol with an active target keeps server & WS healthy."""
    clean_state.track_symbol("2881")
    assert api.add_watchlist("2881", name="富邦金").status_code == 201
    ws = ws_factory()
    ws.recv_json(timeout=5.0)
    ws.send_json({"type": "subscribe", "symbols": ["2330", "2881"]})
    t = api.create_target({"symbol": "2881", "type": "custom", "condition": "gte", "targetPrice": 100.0, "enabled": True}).json()["target"]
    clean_state.track_target(t["id"])

    assert api.delete_watchlist("2881").status_code == 200
    assert api.health().json()["status"] == "ok"
    assert api.get_quotes().status_code == 200
    ws.send_json({"type": "ping"})
    assert ws.recv_until(lambda m: m.get("type") == "pong", timeout=5.0)["type"] == "pong"


def test_t3_12_api_limit_up_and_limit_down_targets_clamping_trigger(api: ApiClient, clean_state):
    """F1 + F3 + F8: Exact ±10% limit targets fire when extreme trigger-price clamps to limits."""
    assert api.sim_control({"running": False}).status_code == 200
    q = quote_for(api, "2317")
    ref = q["referencePrice"]
    assert api.trigger_price("2317", ref).status_code == 200

    t_up = api.create_target(
        {"symbol": "2317", "type": "breakout", "condition": "gte", "targetPrice": q["limitUpPrice"], "enabled": True}
    ).json()["target"]
    t_dn = api.create_target(
        {"symbol": "2317", "type": "breakdown", "condition": "lte", "targetPrice": q["limitDownPrice"], "enabled": True}
    ).json()["target"]
    clean_state.track_target(t_up["id"])
    clean_state.track_target(t_dn["id"])

    res_up = api.trigger_price("2317", ref * 1.30).json()
    assert res_up["quote"]["isLimitUp"] is True
    assert any(a["ruleId"] == t_up["id"] for a in res_up["triggeredAlerts"])

    res_dn = api.trigger_price("2317", ref * 0.70).json()
    assert res_dn["quote"]["isLimitDown"] is True
    assert any(a["ruleId"] == t_dn["id"] for a in res_dn["triggeredAlerts"])
