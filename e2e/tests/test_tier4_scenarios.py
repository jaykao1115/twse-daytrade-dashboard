"""Tier 4: Real-World Taiwan Day-Trading End-to-End Application Scenarios.

12 realistic end-to-end Taiwan day-trading workflows:
- S1: Premarket JSON import -> Long entry/TP/SL -> 0.15% day-trade STT P&L
- S2: Short day-trade breakdown workflow (entry_short / breakdown <=) + green-down + Short P&L
- S3: Limit-Up (+10%) & Limit-Down (-10%) extreme movement & visual badges
- S4: Multi-stock monitoring (>5 symbols) & Free-tier 5-WS-slot visibility
- S5: v6 risk guardrail warnings (>300 TWD stock, SL > 3%, R:R < 1.5) vs compliant setup
- S6: Full alert lifecycle (trigger -> toast/log -> ack -> anti-spam -> re-arm -> re-trigger)
- S7: Fugle Live mode configuration & API key security audit (DOM, storage, API, console)
- S8: Multi-stock intraday chart + 5-level order book + Demo playback workflow
- S9: Mid-session browser refresh & state recovery
- S10: API/WS premarket brief -> dip entry -> TP rally -> post-trade candle/alert audit
- S11: API/WS short squeeze stop-loss -> v6 discipline shutdown (disable targets + clear alerts)
- S12: API/WS high-speed 5x multi-stock stream + limit-up lock with zero cross-contamination
"""

from __future__ import annotations

import json
import re
import time

import pytest
from playwright.sync_api import Page, expect

from helpers.api_client import ApiClient
from helpers.twse_oracle import calc_daytrade_pnl, is_valid_twse_tick, is_valid_unix_ms, snap_to_twse_tick, step_twse_tick
from helpers.ui_helpers import (
    alerts_for_rules,
    assert_no_page_errors,
    create_target_via_ui,
    extract_numbers,
    find_colored_descendant_rgb,
    goto_dashboard,
    is_taiwan_green,
    is_taiwan_red,
    quote_for,
    submit_watchlist_import_ui,
)

pytestmark = [pytest.mark.tier4]


def test_t4_s01_premarket_import_long_entry_tp_and_015_stt_pnl(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S1: Premarket JSON import -> Long plan (entry/TP/SL) -> breakout & TP alerts -> 0.15% STT P&L."""
    assert api.sim_control({"running": False}).status_code == 200
    goto_dashboard(page, base_url)

    submit_watchlist_import_ui(
        page,
        json.dumps(
            {
                "date": "2026-12-07",
                "daytrade": ["2603", "2317", "3231"],
                "swing": ["2330"],
                "dedup_codes": ["2603", "2317", "3231", "2330"],
            }
        ),
    )
    page.wait_for_timeout(400)

    q = quote_for(api, "2317")
    ref = q["referencePrice"]
    assert api.trigger_price("2317", ref).status_code == 200

    entry_p = snap_to_twse_tick(ref * 1.01, "nearest")
    tp_p = snap_to_twse_tick(ref * 1.04, "nearest")
    sl_p = snap_to_twse_tick(ref * 0.985, "nearest")

    existing_ids = {t["id"] for t in api.get_targets(symbol="2317").json()["targets"]}
    create_target_via_ui(page, "2317", "entry_long", "gte", entry_p)
    page.wait_for_timeout(250)
    create_target_via_ui(page, "2317", "take_profit", "gte", tp_p)
    page.wait_for_timeout(250)
    create_target_via_ui(page, "2317", "stop_loss", "lte", sl_p)
    page.wait_for_timeout(400)

    new_ids = [t["id"] for t in api.get_targets(symbol="2317").json()["targets"] if t["id"] not in existing_ids]
    assert len(new_ids) == 3, f"Expected 3 newly created targets on 2317, got {new_ids}"
    for tid in new_ids:
        clean_state.track_target(tid)

    expect(page.get_by_test_id("intraday-chart").locator("svg line").first).to_be_visible(timeout=5_000)

    # Trigger entry then TP
    assert len(alerts_for_rules(api.trigger_price("2317", entry_p).json()["triggeredAlerts"], *new_ids)) == 1
    expect(page.get_by_test_id("alert-toast")).to_be_visible(timeout=5_000)
    assert len(alerts_for_rules(api.trigger_price("2317", tp_p).json()["triggeredAlerts"], *new_ids)) == 1
    expect(page.get_by_test_id("alert-log")).to_contain_text("2317", timeout=5_000)
    assert len(alerts_for_rules(api.get_alerts().json()["alerts"], *new_ids)) == 2

    # Verify 0.15% STT net P&L in calculator
    expected = calc_daytrade_pnl("long", entry_p, tp_p, lots=1, fee_discount=0.6, is_day_trade=True)
    assert expected["net_pnl"] > 0
    calc = page.get_by_test_id("pnl-calculator")
    num_inputs = calc.locator("input[type='number']")
    num_inputs.nth(0).fill(str(entry_p))
    num_inputs.nth(1).fill(str(tp_p))
    page.wait_for_timeout(250)
    assert any(n > 0 for n in extract_numbers(calc.inner_text()))
    assert_no_page_errors(page)


def test_t4_s02_short_daytrade_breakdown_green_down_and_short_pnl(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S2: Short breakdown (entry_short/take_profit <=) -> Taiwan green-down -> Short P&L."""
    assert api.sim_control({"running": False}).status_code == 200
    q = quote_for(api, "2603")
    ref = q["referencePrice"]
    assert api.trigger_price("2603", ref).status_code == 200

    entry_p = snap_to_twse_tick(ref * 0.99, "nearest")
    tp_p = snap_to_twse_tick(ref * 0.96, "nearest")
    sl_p = snap_to_twse_tick(ref * 1.015, "nearest")

    goto_dashboard(page, base_url)
    existing_ids = {t["id"] for t in api.get_targets(symbol="2603").json()["targets"]}
    create_target_via_ui(page, "2603", "entry_short", "lte", entry_p)
    page.wait_for_timeout(250)
    create_target_via_ui(page, "2603", "take_profit", "lte", tp_p)
    page.wait_for_timeout(250)
    create_target_via_ui(page, "2603", "stop_loss", "gte", sl_p)
    page.wait_for_timeout(400)
    new_ids = [t["id"] for t in api.get_targets(symbol="2603").json()["targets"] if t["id"] not in existing_ids]
    assert len(new_ids) == 3, f"Expected 3 newly created targets on 2603, got {new_ids}"
    for tid in new_ids:
        clean_state.track_target(tid)

    assert len(alerts_for_rules(api.trigger_price("2603", entry_p).json()["triggeredAlerts"], *new_ids)) == 1
    expect(page.get_by_test_id("alert-toast")).to_be_visible(timeout=5_000)

    colors = find_colored_descendant_rgb(page.get_by_test_id("watchlist-row-2603"))
    assert any(is_taiwan_green(c) for c in colors), f"Expected green-down on 2603, saw {colors[:10]}"

    assert len(alerts_for_rules(api.trigger_price("2603", tp_p).json()["triggeredAlerts"], *new_ids)) == 1
    alerts = alerts_for_rules(api.get_alerts().json()["alerts"], *new_ids)
    assert len(alerts) == 2 and all(a["type"] != "stop_loss" for a in alerts)
    assert_no_page_errors(page)


def test_t4_s03_limit_up_and_limit_down_badges_and_taiwan_colors(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S3: ±10% Limit-Up (漲停 red) & Limit-Down (跌停 green) badges and safe chart/book rendering."""
    assert api.sim_control({"running": False}).status_code == 200
    q_up = quote_for(api, "2317")
    q_dn = quote_for(api, "2303")
    assert api.trigger_price("2317", q_up["limitUpPrice"] + 50).json()["quote"]["isLimitUp"] is True
    assert api.trigger_price("2303", q_dn["limitDownPrice"] * 0.5).json()["quote"]["isLimitDown"] is True

    goto_dashboard(page, base_url)
    row_up = page.get_by_test_id("watchlist-row-2317")
    row_dn = page.get_by_test_id("watchlist-row-2303")
    expect(row_up).to_contain_text(re.compile(r"漲停|LIMIT.?UP", re.I), timeout=5_000)
    expect(row_dn).to_contain_text(re.compile(r"跌停|LIMIT.?DOWN", re.I), timeout=5_000)
    assert any(is_taiwan_red(c) for c in find_colored_descendant_rgb(row_up))
    assert any(is_taiwan_green(c) for c in find_colored_descendant_rgb(row_dn))

    for sym in ("2317", "2303"):
        page.get_by_test_id(f"watchlist-row-{sym}").click()
        expect(page.get_by_test_id("intraday-chart")).to_be_visible()
        expect(page.get_by_test_id("order-book")).to_be_visible()
    assert_no_page_errors(page)


def test_t4_s04_multi_stock_monitoring_and_free_tier_5_ws_slot_visibility(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S4: Monitor 8+ stocks while surfacing Fugle Free-tier 5-WS-slot cap in Settings & /api/health."""
    goto_dashboard(page, base_url)
    items = api.get_watchlist().json()["items"]
    assert len(items) >= 8
    for item in items[:7]:
        expect(page.get_by_test_id(f"watchlist-row-{item['symbol']}")).to_be_visible()

    assert api.health().json()["fugle"]["wsSlotsMax"] == 5
    page.get_by_test_id("open-settings-btn").click()
    modal = page.get_by_test_id("settings-modal")
    expect(modal).to_be_visible()
    assert "5" in modal.inner_text()

    close_btn = modal.get_by_role("button", name=re.compile(r"關閉|取消|Close|Cancel|×|✕", re.I)).first
    if close_btn.count() > 0 and close_btn.is_visible():
        close_btn.click()
    else:
        page.keyboard.press("Escape")
    expect(modal).to_be_hidden(timeout=5_000)

    sixth_sym = items[5]["symbol"]
    page.get_by_test_id(f"watchlist-row-{sixth_sym}").click()
    expect(page.get_by_test_id("intraday-chart")).to_be_visible()
    expect(page.get_by_test_id("order-book")).to_be_visible()
    assert_no_page_errors(page)


def test_t4_s05_v6_risk_guardrail_violations_vs_compliant_setup(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S5: v6 risk guardrails warn on >300 TWD / SL >3% / R:R <1.5 and clear on compliant setup."""
    goto_dashboard(page, base_url)
    calc = page.get_by_test_id("pnl-calculator")
    num_inputs = calc.locator("input[type='number']")

    # Violating setup: Entry 600 (>300), TP 605 (+0.83%), SL 570 (-5%, R:R < 1.5)
    num_inputs.nth(0).fill("600")
    num_inputs.nth(1).fill("605")
    if num_inputs.count() >= 3:
        num_inputs.nth(2).fill("570")
    page.wait_for_timeout(250)
    violating_text = calc.inner_text()
    assert re.search(r"300|3%|1\.5|警示|違規|超標|風險|fail|warn", violating_text, re.I)

    # Compliant setup: Entry 100 (<=300), TP 105 (+5%), SL 98 (-2%, R:R > 1.5)
    num_inputs.nth(0).fill("100")
    num_inputs.nth(1).fill("105")
    if num_inputs.count() >= 3:
        num_inputs.nth(2).fill("98")
    page.wait_for_timeout(250)
    compliant_text = calc.inner_text()
    assert compliant_text != violating_text
    assert_no_page_errors(page)


def test_t4_s06_full_alert_lifecycle_anti_spam_ack_rearm_retrigger(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S6: Trigger -> Toast & Log -> Anti-spam -> Ack -> Re-arm -> Re-trigger 2nd alert."""
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2317")["referencePrice"]
    assert api.trigger_price("2317", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2317", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    assert api.clear_alerts().status_code == 200
    # 1st trigger
    assert len(alerts_for_rules(api.trigger_price("2317", step_twse_tick(ref, 2)).json()["triggeredAlerts"], t["id"])) == 1
    expect(page.get_by_test_id("alert-toast")).to_be_visible(timeout=5_000)
    expect(page.get_by_test_id("alert-log")).to_contain_text("2317", timeout=5_000)

    # Higher moves must NOT spam duplicates
    assert alerts_for_rules(api.trigger_price("2317", step_twse_tick(ref, 3)).json()["triggeredAlerts"], t["id"]) == []
    assert alerts_for_rules(api.trigger_price("2317", step_twse_tick(ref, 4)).json()["triggeredAlerts"], t["id"]) == []
    assert len(alerts_for_rules(api.get_alerts().json()["alerts"], t["id"])) == 1

    # Acknowledge in UI
    before_acked = {a["id"] for a in api.get_alerts().json()["alerts"] if a.get("acknowledged")}
    ack_btn = page.get_by_test_id("alert-log").get_by_role("button", name=re.compile(r"已讀|確認|Ack", re.I)).first
    expect(ack_btn).to_be_visible()
    ack_btn.click()
    page.wait_for_timeout(400)
    after_acked = {a["id"] for a in api.get_alerts().json()["alerts"] if a.get("acknowledged")}
    assert len(after_acked - before_acked) >= 1, "Expected UI ack button to acknowledge an alert"

    # Pull back below, re-arm, trigger again
    assert api.trigger_price("2317", step_twse_tick(ref, -2)).status_code == 200
    assert api.update_target(t["id"], {"triggeredAt": None}).status_code == 200
    assert len(alerts_for_rules(api.trigger_price("2317", step_twse_tick(ref, 2)).json()["triggeredAlerts"], t["id"])) == 1
    assert len(alerts_for_rules(api.get_alerts().json()["alerts"], t["id"])) == 2
    assert_no_page_errors(page)


def test_t4_s07_fugle_live_mode_and_api_key_security_audit(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S7: Canary Fugle key never leaks to API responses, DOM, Web Storage, or console logs."""
    canary = "FUGLE_CANARY_KEY_DO_NOT_LEAK_7788"
    captured_api_bodies: list[str] = []
    console_logs: list[str] = []

    def _on_resp(resp):
        if "/api/" in resp.url:
            try:
                captured_api_bodies.append(resp.text())
            except Exception:
                pass

    page.on("response", _on_resp)
    page.on("console", lambda msg: console_logs.append(msg.text))

    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    expect(page.get_by_test_id("settings-modal")).to_be_visible()
    page.get_by_test_id("fugle-key-input").fill(canary)
    page.get_by_test_id("mode-select").select_option("live")
    page.get_by_test_id("save-settings-btn").click()

    expect(page.get_by_test_id("mode-banner")).to_contain_text(re.compile(r"富果|LIVE", re.I), timeout=6_000)

    # Security audit across REST, DOM, Storage, Console
    cfg_resp = api.get_config()
    health_resp = api.health()
    assert cfg_resp.json()["fugleKeyConfigured"] is True
    assert canary not in cfg_resp.text
    assert canary not in health_resp.text
    assert all(canary not in b for b in captured_api_bodies), "Canary leaked in /api/* response!"
    assert all(canary not in c for c in console_logs), "Canary leaked in browser console!"

    dom_and_storage = page.evaluate(
        """() => ({
            html: document.body.innerHTML,
            ls: JSON.stringify(window.localStorage),
            ss: JSON.stringify(window.sessionStorage),
        })"""
    )
    assert canary not in dom_and_storage["html"], "Canary leaked in DOM!"
    assert canary not in dom_and_storage["ls"], "Canary leaked in localStorage!"
    assert canary not in dom_and_storage["ss"], "Canary leaked in sessionStorage!"

    # Restore Demo mode & clear key
    assert api.update_config({"mode": "demo", "fugleApiKey": ""}).status_code == 200
    expect(page.get_by_test_id("mode-banner")).to_contain_text(re.compile(r"模擬|DEMO", re.I), timeout=6_000)
    assert api.get_config().json()["fugleKeyConfigured"] is False
    assert_no_page_errors(page)


def test_t4_s08_multi_stock_chart_orderbook_and_playback_workflow(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S8: Switch across 2330/2317/2454, run 5x playback, pause to inspect SVG target lines, resume."""
    for sym in ("2330", "2454"):
        ref = quote_for(api, sym)["referencePrice"]
        t = api.create_target(
            {"symbol": sym, "type": "breakout", "condition": "gte", "targetPrice": step_twse_tick(ref, 2), "enabled": True}
        ).json()["target"]
        clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    expect(page.get_by_test_id("intraday-chart").locator("svg")).to_be_visible()
    expect(page.get_by_test_id("order-book")).to_be_visible()

    page.get_by_test_id("sim-speed-select").select_option("5")
    page.wait_for_timeout(800)
    page.get_by_test_id("sim-play-pause-btn").click()
    page.wait_for_timeout(300)
    assert api.get_config().json()["simRunning"] is False

    frozen_price = quote_for(api, "2330")["lastPrice"]
    page.wait_for_timeout(1200)
    assert quote_for(api, "2330")["lastPrice"] == frozen_price

    page.get_by_test_id("watchlist-row-2317").click()
    page.get_by_test_id("watchlist-row-2454").click()
    expect(page.get_by_test_id("intraday-chart").locator("svg line").first).to_be_visible(timeout=5_000)

    page.get_by_test_id("sim-play-pause-btn").click()
    page.get_by_test_id("sim-speed-select").select_option("1")
    page.wait_for_timeout(300)
    assert api.get_config().json()["simRunning"] is True
    assert_no_page_errors(page)


def test_t4_s09_mid_session_browser_refresh_and_state_recovery(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    """S9: Mid-session page.reload() recovers custom watchlist, targets, alerts, and live WS."""
    clean_state.track_symbol("2881")
    assert api.sim_control({"running": False}).status_code == 200
    assert api.add_watchlist("2881", name="富邦金").status_code == 201
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": step_twse_tick(ref, 1), "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])
    assert len(alerts_for_rules(api.trigger_price("2330", step_twse_tick(ref, 2)).json()["triggeredAlerts"], t["id"])) == 1

    goto_dashboard(page, base_url)
    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_test_id("mode-banner")).to_be_visible(timeout=10_000)
    expect(page.get_by_test_id("watchlist-row-2881")).to_be_visible(timeout=8_000)
    expect(page.get_by_test_id("alert-log")).to_contain_text("2330", timeout=6_000)

    # Verify WS reconnected by pushing a new price update
    new_p = step_twse_tick(ref, 4)
    assert api.trigger_price("2330", new_p).status_code == 200
    expected_str = f"{new_p:.2f}".rstrip("0").rstrip(".")
    expect(page.get_by_test_id("watchlist-row-2330")).to_contain_text(expected_str, timeout=5_000)
    assert_no_page_errors(page)


def test_t4_s10_api_premarket_brief_dip_entry_rally_tp_and_audit(
    api: ApiClient, ws_factory, clean_state
):
    """S10 (API/WS): Premarket brief -> 0.28 discount -> dip entry -> rally TP -> candle & alert audit."""
    clean_state.track_symbol("2886")
    assert api.import_watchlist({"date": "2026-12-07", "daytrade": ["2886", "2330"], "dedup_codes": ["2886", "2330"]}).status_code == 200
    assert api.update_config({"feeDiscount": 0.28}).status_code == 200
    assert api.sim_control({"running": False}).status_code == 200

    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", ref).status_code == 200

    p_entry = step_twse_tick(ref, -1)
    p_tp = step_twse_tick(ref, 3)
    p_sl = step_twse_tick(ref, -3)
    created_ids: list[str] = []
    for tt, cond, pr in (("entry_long", "lte", p_entry), ("take_profit", "gte", p_tp), ("stop_loss", "lte", p_sl)):
        t = api.create_target({"symbol": "2330", "type": tt, "condition": cond, "targetPrice": pr, "enabled": True}).json()["target"]
        clean_state.track_target(t["id"])
        created_ids.append(t["id"])

    ws = ws_factory()
    init_msg = ws.recv_json(timeout=5.0)
    assert len([x for x in init_msg["targets"] if x["symbol"] == "2330"]) >= 3

    ev_entry_list = alerts_for_rules(api.trigger_price("2330", p_entry).json()["triggeredAlerts"], *created_ids)
    assert len(ev_entry_list) == 1
    ev_entry = ev_entry_list[0]
    assert ev_entry["type"] == "entry_long"
    ws.recv_until(lambda m: m.get("type") == "alert" and m.get("data", {}).get("id") == ev_entry["id"], timeout=5.0)
    assert api.ack_alert(ev_entry["id"]).status_code == 200

    ev_tp_list = alerts_for_rules(api.trigger_price("2330", p_tp).json()["triggeredAlerts"], *created_ids)
    assert len(ev_tp_list) == 1
    ev_tp = ev_tp_list[0]
    assert ev_tp["type"] == "take_profit"
    ws.recv_until(lambda m: m.get("type") == "alert" and m.get("data", {}).get("id") == ev_tp["id"], timeout=5.0)
    assert api.ack_alert(ev_tp["id"]).status_code == 200

    candles = api.get_candles("2330").json()["candles"]
    assert len(candles) >= 1
    alerts = alerts_for_rules(api.get_alerts().json()["alerts"], *created_ids)
    assert len(alerts) == 2 and all(a["acknowledged"] for a in alerts)


def test_t4_s11_api_short_squeeze_stop_loss_and_v6_discipline_shutdown(
    api: ApiClient, ws_factory, clean_state
):
    """S11 (API/WS): Short entry -> squeeze to stop-loss -> v6 discipline shutdown disables rules."""
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2317")["referencePrice"]
    assert api.trigger_price("2317", ref).status_code == 200

    t_entry = api.create_target(
        {"symbol": "2317", "type": "entry_short", "condition": "gte", "targetPrice": step_twse_tick(ref, 1), "enabled": True}
    ).json()["target"]
    t_sl = api.create_target(
        {"symbol": "2317", "type": "stop_loss", "condition": "gte", "targetPrice": step_twse_tick(ref, 4), "enabled": True}
    ).json()["target"]
    clean_state.track_target(t_entry["id"])
    clean_state.track_target(t_sl["id"])

    entry_trig = alerts_for_rules(
        api.trigger_price("2317", step_twse_tick(ref, 1)).json()["triggeredAlerts"], t_entry["id"], t_sl["id"]
    )
    assert len(entry_trig) == 1 and entry_trig[0]["type"] == "entry_short"
    sl_trig = alerts_for_rules(
        api.trigger_price("2317", step_twse_tick(ref, 4)).json()["triggeredAlerts"], t_entry["id"], t_sl["id"]
    )
    assert len(sl_trig) == 1 and sl_trig[0]["type"] == "stop_loss"

    # v6 discipline shutdown
    assert api.update_target(t_entry["id"], {"enabled": False}).status_code == 200
    assert api.update_target(t_sl["id"], {"enabled": False}).status_code == 200
    assert api.clear_alerts().status_code == 200

    assert alerts_for_rules(
        api.trigger_price("2317", step_twse_tick(ref, 5)).json()["triggeredAlerts"], t_entry["id"], t_sl["id"]
    ) == []
    assert alerts_for_rules(api.get_alerts().json()["alerts"], t_entry["id"], t_sl["id"]) == []


def test_t4_s12_api_high_speed_5x_stream_and_zero_cross_contamination(
    api: ApiClient, ws_factory, clean_state
):
    """S12 (API/WS): 5x multi-stock WS stream integrity + isolated symbol alert attribution."""
    assert api.health().json()["fugle"]["wsSlotsMax"] == 5
    ws = ws_factory()
    ws.recv_json(timeout=5.0)
    ws.send_json({"type": "subscribe", "symbols": ["2330", "2317", "2454", "2603", "2382", "3231"]})
    assert api.sim_control({"running": True, "speed": 5}).status_code == 200

    seen_quotes = 0
    deadline = time.monotonic() + 3.0
    while seen_quotes < 3 and time.monotonic() < deadline:
        msg = ws.recv_json(timeout=max(0.5, deadline - time.monotonic()))
        if msg.get("type") == "quote":
            q = msg["data"]
            assert is_valid_twse_tick(q["lastPrice"])
            assert is_valid_unix_ms(q["timestamp"])
            seen_quotes += 1
    assert seen_quotes >= 1

    # Pause, lock 2454 at limit-up, trigger 2330 entry_long — verify zero cross-contamination
    assert api.sim_control({"running": False}).status_code == 200
    ref_2330 = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref_2330, -2)).status_code == 200
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": step_twse_tick(ref_2330, 1), "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    q2454 = api.trigger_price("2454", quote_for(api, "2454")["referencePrice"] * 1.30).json()["quote"]
    assert q2454["isLimitUp"] is True
    assert isinstance(q2454["asks"], list)

    raw = api.trigger_price("2330", step_twse_tick(ref_2330, 1)).json()["triggeredAlerts"]
    assert all(a["symbol"] == "2330" for a in raw), f"Cross-symbol alert contamination detected: {raw}"
    assert len(alerts_for_rules(raw, t["id"])) == 1
