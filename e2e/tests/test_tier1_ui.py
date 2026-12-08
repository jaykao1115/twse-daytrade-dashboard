"""Tier 1: Isolated Happy-Path Playwright Browser UI Tests (F10–F16).

35 isolated happy-path tests (5 per frontend feature area):
- Area A — F10: Dark Terminal UI, Taiwan Colors, Mode Banner, Taipei Clock, Playback (5)
- Area B — F11: Watchlist & Target-Price Monitor (5)
- Area C — F12: Intraday SVG Chart & 5-Level Order Book (5)
- Area D — F13: Multi-Target Rules Editor (5)
- Area E1 — F14: Real-Time Alert Center (5)
- Area E2 — F15: Day-Trade P&L & v6 Guardrails Calculator (5)
- Area E3 — F16: Settings & Fugle API Key Modal (5)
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
    find_colored_descendant_rgb,
    find_first_visible_excluding,
    goto_dashboard,
    is_taiwan_green,
    is_taiwan_red,
    parse_rgb,
    quote_for,
    relative_luminance,
    submit_watchlist_import_ui,
)

pytestmark = [pytest.mark.tier1, pytest.mark.ui]


# ---------------------------------------------------------------------------
# Area A — F10: Dark Terminal UI, Taiwan Colors, Mode Banner, Clock, Playback
# ---------------------------------------------------------------------------


def test_t1_f10_01_dark_terminal_theme_and_zh_hant(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    bg_color = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
    r, g, b = parse_rgb(bg_color)
    assert relative_luminance(r, g, b) < 0.2, f"Expected dark background, got {bg_color}"

    body_text = page.locator("body").inner_text()
    assert re.search(r"[\u4e00-\u9fff]", body_text), "Expected Traditional Chinese (zh-Hant) UI text"
    assert_no_page_errors(page)


def test_t1_f10_02_prominent_demo_mode_banner(page: Page, base_url: str, api: ApiClient, clean_state):
    goto_dashboard(page, base_url)
    banner = page.get_by_test_id("mode-banner")
    expect(banner).to_be_visible()
    expect(banner).to_contain_text(re.compile(r"模擬|DEMO", re.I))
    assert api.get_config().json()["mode"] == "demo"
    assert_no_page_errors(page)


def test_t1_f10_03_taipei_clock_and_market_session_badge(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    badge = page.get_by_test_id("session-badge")
    expect(badge).to_be_visible()
    text = badge.inner_text()
    assert re.search(
        r"盤前|盤中|尾盤|收盤|PRE_MARKET|CONTINUOUS|CLOSING_AUCTION|CLOSED|\d{2}:\d{2}",
        text,
        re.I,
    ), f"Unexpected session-badge text: {text!r}"
    assert_no_page_errors(page)


def test_t1_f10_04_taiwan_red_up_green_down_semantics(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    q_up = quote_for(api, "2330")
    q_dn = quote_for(api, "2317")
    assert api.trigger_price("2330", step_twse_tick(q_up["referencePrice"], 4)).status_code == 200
    assert api.trigger_price("2317", step_twse_tick(q_dn["referencePrice"], -4)).status_code == 200

    goto_dashboard(page, base_url)
    up_colors = find_colored_descendant_rgb(page.get_by_test_id("watchlist-row-2330"))
    dn_colors = find_colored_descendant_rgb(page.get_by_test_id("watchlist-row-2317"))

    assert any(is_taiwan_red(c) for c in up_colors), f"Expected Taiwan red on 2330 up move, saw {up_colors[:10]}"
    assert any(is_taiwan_green(c) for c in dn_colors), f"Expected Taiwan green on 2317 down move, saw {dn_colors[:10]}"
    assert_no_page_errors(page)


def test_t1_f10_05_demo_playback_play_pause_and_speed(page: Page, base_url: str, api: ApiClient, clean_state):
    goto_dashboard(page, base_url)
    btn = page.get_by_test_id("sim-play-pause-btn")
    speed_sel = page.get_by_test_id("sim-speed-select")
    expect(btn).to_be_visible()
    expect(speed_sel).to_be_visible()

    btn.click()
    page.wait_for_timeout(400)
    assert api.get_config().json()["simRunning"] is False

    btn.click()
    page.wait_for_timeout(400)
    assert api.get_config().json()["simRunning"] is True

    speed_sel.select_option("5")
    page.wait_for_timeout(400)
    assert api.get_config().json()["simSpeed"] == 5
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area B — F11: Watchlist & Target-Price Monitor
# ---------------------------------------------------------------------------


def test_t1_f11_01_default_simulated_watchlist_renders_live_quotes(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    for sym in ("2330", "2317", "2454", "2603", "2382"):
        row = page.get_by_test_id(f"watchlist-row-{sym}")
        expect(row).to_be_visible()
        text = row.inner_text()
        assert sym in text
        assert len(extract_numbers(text)) >= 2
    assert_no_page_errors(page)


def test_t1_f11_02_add_new_stock_symbol_via_form(page: Page, base_url: str, api: ApiClient, clean_state):
    clean_state.track_symbol("2881")
    goto_dashboard(page, base_url)
    page.get_by_test_id("add-symbol-input").fill("2881")
    page.get_by_test_id("add-symbol-btn").click()

    expect(page.get_by_test_id("watchlist-row-2881")).to_be_visible(timeout=8_000)
    syms = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    assert "2881" in syms
    assert_no_page_errors(page)


def test_t1_f11_03_select_watchlist_row_updates_active_detail(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    q_2603 = quote_for(api, "2603")
    goto_dashboard(page, base_url)

    page.get_by_test_id("watchlist-row-2330").click()
    expect(page.get_by_test_id("intraday-chart")).to_be_visible()
    book = page.get_by_test_id("order-book")
    expect(book).to_be_visible()
    book_2330 = book.inner_text()

    page.get_by_test_id("watchlist-row-2603").click()
    expect(book).not_to_have_text(book_2330, timeout=5_000)
    expected_p = q_2603["bids"][0]["price"] if q_2603["bids"] and q_2603["bids"][0]["price"] > 0 else q_2603["lastPrice"]
    expected_str = f"{expected_p:.2f}".rstrip("0").rstrip(".")
    expect(book).to_contain_text(expected_str, timeout=5_000)
    assert_no_page_errors(page)


def test_t1_f11_04_remove_stock_from_watchlist(page: Page, base_url: str, api: ApiClient, clean_state):
    clean_state.track_symbol("2882")
    assert api.add_watchlist("2882", name="國泰金").status_code == 201
    goto_dashboard(page, base_url)
    row = page.get_by_test_id("watchlist-row-2882")
    expect(row).to_be_visible()

    remove_btn = row.locator("button").last
    remove_btn.click()
    expect(row).not_to_be_visible(timeout=8_000)
    syms = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    assert "2882" not in syms
    assert_no_page_errors(page)


def test_t1_f11_05_watchlist_json_import_via_modal(page: Page, base_url: str, api: ApiClient, clean_state):
    for sym in ("2891", "2412", "2884"):
        clean_state.track_symbol(sym)
    goto_dashboard(page, base_url)
    payload = json.dumps(
        {
            "date": "2026-12-07",
            "daytrade": ["2891", "2412"],
            "swing": ["2884"],
            "dedup_codes": ["2891", "2412", "2884"],
        }
    )
    submit_watchlist_import_ui(page, payload)

    for sym in ("2891", "2412", "2884"):
        expect(page.get_by_test_id(f"watchlist-row-{sym}")).to_be_visible(timeout=8_000)
    syms = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    assert {"2891", "2412", "2884"}.issubset(syms)
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area C — F12: Intraday SVG Chart & 5-Level Order Book
# ---------------------------------------------------------------------------


def test_t1_f12_01_intraday_svg_chart_renders_price_and_vwap(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    chart = page.get_by_test_id("intraday-chart")
    expect(chart).to_be_visible()
    svg = chart.locator("svg").first
    expect(svg).to_be_visible()
    box = svg.bounding_box()
    assert box is not None and box["width"] > 100 and box["height"] > 80
    assert svg.locator("path, polyline").count() >= 1
    assert_no_page_errors(page)


def test_t1_f12_02_horizontal_target_line_appears_on_svg_chart(page: Page, base_url: str, api: ApiClient, clean_state):
    ref = quote_for(api, "2330")["referencePrice"]
    target_p = step_twse_tick(ref, 2)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    chart = page.get_by_test_id("intraday-chart")
    expect(chart.locator("svg line").first).to_be_visible(timeout=5_000)
    chart_text = chart.inner_text()
    assert str(int(target_p)) in chart_text or f"{target_p:.2f}".rstrip("0").rstrip(".") in chart_text
    assert_no_page_errors(page)


def test_t1_f12_03_five_level_order_book_renders_bids_and_asks(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    book = page.get_by_test_id("order-book")
    expect(book).to_be_visible()
    nums = extract_numbers(book.inner_text())
    assert len(nums) >= 4, f"Expected numeric bid/ask levels in order book, got {nums}"
    assert_no_page_errors(page)


def test_t1_f12_04_order_book_updates_live_on_trigger_price(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    book = page.get_by_test_id("order-book")
    expect(book).to_be_visible()

    q = quote_for(api, "2330")
    new_price = step_twse_tick(q["referencePrice"], 5)
    assert api.trigger_price("2330", new_price).status_code == 200
    expected_str = f"{new_price:.2f}".rstrip("0").rstrip(".")
    expect(book).to_contain_text(expected_str, timeout=5_000)
    assert_no_page_errors(page)


def test_t1_f12_05_target_level_highlight_in_order_book(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    q = quote_for(api, "2330")
    lvl_price = q["bids"][0]["price"] if q["bids"] and q["bids"][0]["price"] > 0 else q["lastPrice"]
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "lte", "targetPrice": lvl_price, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    book = page.get_by_test_id("order-book")
    expect(book).to_be_visible()
    expected_str = f"{lvl_price:.2f}".rstrip("0").rstrip(".")
    expect(book).to_contain_text(expected_str, timeout=5_000)
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area D — F13: Multi-Target Rules Editor
# ---------------------------------------------------------------------------


def test_t1_f13_01_create_entry_long_target_via_ui(page: Page, base_url: str, api: ApiClient, clean_state):
    ref = quote_for(api, "2330")["referencePrice"]
    target_p = step_twse_tick(ref, 2)
    goto_dashboard(page, base_url)
    create_target_via_ui(page, "2330", "entry_long", "gte", target_p)

    page.wait_for_timeout(500)
    targets = api.get_targets(symbol="2330").json()["targets"]
    matched = [t for t in targets if t["type"] == "entry_long" and abs(t["targetPrice"] - target_p) < 1e-6]
    assert matched, f"Target not created via UI; got {targets}"
    clean_state.track_target(matched[0]["id"])
    assert_no_page_errors(page)


def test_t1_f13_02_create_multiple_targets_on_same_stock(page: Page, base_url: str, api: ApiClient, clean_state):
    ref = quote_for(api, "2317")["referencePrice"]
    goto_dashboard(page, base_url)
    create_target_via_ui(page, "2317", "entry_long", "gte", step_twse_tick(ref, 1))
    page.wait_for_timeout(300)
    create_target_via_ui(page, "2317", "take_profit", "gte", step_twse_tick(ref, 4))
    page.wait_for_timeout(300)
    create_target_via_ui(page, "2317", "stop_loss", "lte", step_twse_tick(ref, -2))
    page.wait_for_timeout(500)

    targets = api.get_targets(symbol="2317").json()["targets"]
    for t in targets:
        clean_state.track_target(t["id"])
    types = {t["type"] for t in targets}
    assert {"entry_long", "take_profit", "stop_loss"}.issubset(types)
    assert_no_page_errors(page)


def test_t1_f13_03_twse_tick_stepper_adjusts_by_exact_tick(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2317").click()
    page.get_by_test_id("add-target-btn").click()
    price_input = page.get_by_test_id("target-price-input")
    expect(price_input).to_be_visible()
    price_input.fill("200")

    editor = price_input.locator("xpath=ancestor::form[1] | ancestor::*[@role='dialog'][1]").first
    scope = editor if editor.count() > 0 else price_input.locator("xpath=../..")
    plus_btn = scope.get_by_role(
        "button",
        name=re.compile(r"^\+$|^\+\s*1(\s*tick)?$|tick.*up|step.*up|增加|加一檔|升檔", re.I),
    ).first
    minus_btn = scope.get_by_role(
        "button",
        name=re.compile(r"^[-−–]$|^[-−]\s*1(\s*tick)?$|tick.*down|step.*down|減少|減一檔|降檔", re.I),
    ).first
    if plus_btn.count() > 0 and plus_btn.is_visible():
        plus_btn.click()
        assert abs(float(price_input.input_value()) - 200.5) < 1e-6
        minus_btn.click()
        assert abs(float(price_input.input_value()) - 200.0) < 1e-6
    else:
        # Keyboard arrow fallback if numeric stepper uses native step
        price_input.press("ArrowUp")
        val = float(price_input.input_value())
        assert abs(val - 200.5) < 1e-6
    assert_no_page_errors(page)


def test_t1_f13_04_toggle_target_rule_enabled_disabled(page: Page, base_url: str, api: ApiClient, clean_state):
    ref = quote_for(api, "2330")["referencePrice"]
    t = api.create_target(
        {
            "symbol": "2330",
            "type": "custom",
            "condition": "gte",
            "targetPrice": step_twse_tick(ref, 2),
            "enabled": True,
            "note": "TOGGLE_RULE_E2E",
        }
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    page.wait_for_timeout(300)

    toggle_sel = "input[type='checkbox'], button[role='switch']"
    rule_row = (
        page.locator("li, tr, [role='listitem'], div")
        .filter(has_text="TOGGLE_RULE_E2E")
        .filter(has=page.locator(toggle_sel))
        .last
    )
    if rule_row.count() > 0 and rule_row.locator(toggle_sel).first.is_visible():
        toggle = rule_row.locator(toggle_sel).first
    else:
        toggle = find_first_visible_excluding(
            page.locator(toggle_sel),
            "[data-testid='pnl-calculator'], [data-testid^='watchlist-row-'], [data-testid='settings-modal']",
        )

    assert toggle is not None, "Expected a visible target-rule enable/disable toggle outside pnl-calculator"
    expect(toggle).to_be_visible(timeout=5_000)
    toggle.click()
    page.wait_for_timeout(500)

    updated = [x for x in api.get_targets(symbol="2330").json()["targets"] if x["id"] == t["id"]]
    assert updated and updated[0]["enabled"] is False
    assert_no_page_errors(page)


def test_t1_f13_05_delete_target_rule_via_ui(page: Page, base_url: str, api: ApiClient, clean_state):
    ref = quote_for(api, "2330")["referencePrice"]
    t = api.create_target(
        {
            "symbol": "2330",
            "type": "custom",
            "condition": "gte",
            "targetPrice": step_twse_tick(ref, 2),
            "enabled": True,
            "note": "DEL_ME",
        }
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    page.wait_for_timeout(300)

    del_pattern = re.compile(r"刪除|Delete|移除|Remove|×|✕|🗑", re.I)
    rule_row = (
        page.locator("li, tr, [role='listitem'], div")
        .filter(has_text="DEL_ME")
        .filter(has=page.get_by_role("button", name=del_pattern))
        .last
    )
    if rule_row.count() > 0 and rule_row.get_by_role("button", name=del_pattern).first.is_visible():
        del_btn = rule_row.get_by_role("button", name=del_pattern).first
    else:
        del_btn = find_first_visible_excluding(
            page.get_by_role("button", name=del_pattern),
            "[data-testid^='watchlist-row-'], [data-testid='alert-log'], [data-testid='pnl-calculator'], [data-testid='settings-modal']",
        )

    assert del_btn is not None, "Expected a visible target-rule delete button outside watchlist rows"
    expect(del_btn).to_be_visible(timeout=5_000)
    del_btn.click()
    page.wait_for_timeout(500)

    remaining = api.get_targets(symbol="2330").json()["targets"]
    assert all(x["id"] != t["id"] for x in remaining)
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area E1 — F14: Real-Time Alert Center
# ---------------------------------------------------------------------------


def test_t1_f14_01_edge_triggered_alert_displays_toast(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    assert api.trigger_price("2330", step_twse_tick(ref, 2)).status_code == 200

    toast = page.get_by_test_id("alert-toast")
    expect(toast).to_be_visible(timeout=6_000)
    expect(toast).to_contain_text("2330")
    assert_no_page_errors(page)


def test_t1_f14_02_triggered_alert_appends_to_alert_log(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "breakout", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    assert api.trigger_price("2330", step_twse_tick(ref, 2)).status_code == 200

    log = page.get_by_test_id("alert-log")
    expect(log).to_contain_text("2330", timeout=6_000)
    assert_no_page_errors(page)


def test_t1_f14_03_acknowledge_alert_from_alert_log(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": target_p, "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])
    assert api.clear_alerts().status_code == 200
    ev_list = alerts_for_rules(api.trigger_price("2330", target_p).json()["triggeredAlerts"], t["id"])
    assert len(ev_list) == 1

    goto_dashboard(page, base_url)
    log = page.get_by_test_id("alert-log")
    expect(log).to_contain_text("2330", timeout=6_000)
    before_acked = {a["id"] for a in api.get_alerts().json()["alerts"] if a.get("acknowledged")}
    ack_btn = log.get_by_role("button", name=re.compile(r"已讀|確認|Ack", re.I)).first
    expect(ack_btn).to_be_visible()
    ack_btn.click()
    page.wait_for_timeout(500)

    after_acked = {a["id"] for a in api.get_alerts().json()["alerts"] if a.get("acknowledged")}
    assert len(after_acked - before_acked) >= 1, "Expected clicking acknowledge in alert-log to mark an alert acknowledged"
    assert_no_page_errors(page)


def test_t1_f14_04_clear_all_alerts_empties_log(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", step_twse_tick(ref, -2)).status_code == 200
    t = api.create_target(
        {"symbol": "2330", "type": "entry_long", "condition": "gte", "targetPrice": step_twse_tick(ref, 1), "enabled": True}
    ).json()["target"]
    clean_state.track_target(t["id"])
    assert api.trigger_price("2330", step_twse_tick(ref, 2)).status_code == 200

    goto_dashboard(page, base_url)
    expect(page.get_by_test_id("alert-log")).to_contain_text("2330", timeout=6_000)
    clear_btn = page.get_by_role("button", name=re.compile(r"清除|清空|Clear", re.I)).first
    expect(clear_btn).to_be_visible()
    clear_btn.click()
    page.wait_for_timeout(500)

    assert api.get_alerts().json()["alerts"] == []
    assert_no_page_errors(page)


def test_t1_f14_05_audio_mute_toggle_works_without_errors(page: Page, base_url: str, api: ApiClient, clean_state):
    goto_dashboard(page, base_url)
    mute_pattern = re.compile(r"靜音|取消靜音|音效|聲音|提示音|Mute|Unmute|Audio|Sound|🔇|🔊|🔈", re.I)
    mute_btn = page.get_by_role("button", name=mute_pattern).first
    expect(mute_btn).to_be_visible(timeout=5_000)

    def _snapshot(btn) -> tuple[str, str | None, str | None, str | None, str]:
        return (
            btn.inner_text().strip(),
            btn.get_attribute("aria-pressed"),
            btn.get_attribute("aria-label"),
            btn.get_attribute("title"),
            btn.inner_html(),
        )

    before_state = _snapshot(mute_btn)
    mute_btn.click()
    page.wait_for_timeout(200)
    expect(mute_btn).to_be_visible(timeout=5_000)
    after_state = _snapshot(mute_btn)
    assert after_state != before_state, (
        f"Expected audio mute button state/label/ARIA/icon to toggle on click; stayed {before_state!r}"
    )

    mute_btn.click()
    page.wait_for_timeout(200)
    restored_state = _snapshot(mute_btn)
    assert restored_state == before_state, (
        f"Expected second click on mute button to restore initial state {before_state!r}, got {restored_state!r}"
    )
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area E2 — F15: Day-Trade P&L & v6 Guardrails Calculator
# ---------------------------------------------------------------------------


def test_t1_f15_01_long_daytrade_pnl_calculation_015_stt(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    calc = page.get_by_test_id("pnl-calculator")
    expect(calc).to_be_visible()

    num_inputs = calc.locator("input[type='number']")
    assert num_inputs.count() >= 2, "Expected numeric entry/exit inputs in pnl-calculator"
    num_inputs.nth(0).fill("100")
    num_inputs.nth(1).fill("105")
    page.wait_for_timeout(200)

    text = calc.inner_text()
    nums = extract_numbers(text)
    # Gross P&L is 5000 or net P&L is ~4669 (positive)
    assert any(4000 <= n <= 5000 for n in nums), f"Expected ~4669..5000 profit in P&L calc, got {nums}"
    assert_no_page_errors(page)


def test_t1_f15_02_short_daytrade_pnl_calculation(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    calc = page.get_by_test_id("pnl-calculator")
    expect(calc).to_be_visible()

    short_btn = calc.get_by_role("button", name=re.compile(r"做空|放空|空|Short", re.I)).first
    if short_btn.count() > 0 and short_btn.is_visible():
        short_btn.click()
    else:
        sel = calc.locator("select").first
        assert sel.count() > 0 and sel.is_visible(), "Expected Short direction button or select inside pnl-calculator"
        sel.select_option("short")

    num_inputs = calc.locator("input[type='number']")
    num_inputs.nth(0).fill("100")
    num_inputs.nth(1).fill("95")
    page.wait_for_timeout(200)

    nums = extract_numbers(calc.inner_text())
    assert any(4000 <= n <= 5000 for n in nums), f"Expected positive short profit (~4669), got {nums}"
    assert_no_page_errors(page)


def test_t1_f15_03_toggle_daytrade_015_vs_regular_030_stt(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    calc = page.get_by_test_id("pnl-calculator")
    expect(calc).to_be_visible()
    num_inputs = calc.locator("input[type='number']")
    assert num_inputs.count() >= 2, "Expected numeric entry/exit inputs in pnl-calculator"
    num_inputs.nth(0).fill("100")
    num_inputs.nth(1).fill("105")
    page.wait_for_timeout(200)
    before_text = calc.inner_text()
    before_nums = extract_numbers(before_text)

    toggled = False
    checkbox_or_switch = calc.locator("input[type='checkbox'], button[role='switch']").first
    reg_btn = calc.get_by_role("button", name=re.compile(r"0\.30|一般|非當沖|Regular", re.I)).first
    stt_btn = calc.get_by_role("button", name=re.compile(r"0\.15|當沖稅|證交稅|STT|Day.?Trade", re.I)).first
    radios = calc.locator("input[type='radio']")
    selects = calc.locator("select")

    if checkbox_or_switch.count() > 0 and checkbox_or_switch.is_visible():
        expect(checkbox_or_switch).to_be_visible()
        checkbox_or_switch.click()
        toggled = True
    elif reg_btn.count() > 0 and reg_btn.is_visible():
        expect(reg_btn).to_be_visible()
        reg_btn.click()
        toggled = True
    elif stt_btn.count() > 0 and stt_btn.is_visible():
        expect(stt_btn).to_be_visible()
        stt_btn.click()
        toggled = True
    elif radios.count() >= 2:
        for i in range(radios.count()):
            r = radios.nth(i)
            if r.is_visible() and not r.is_checked():
                r.click()
                toggled = True
                break
    elif selects.count() > 0:
        for i in range(selects.count()):
            sel = selects.nth(i)
            if not sel.is_visible():
                continue
            opts = sel.locator("option")
            for j in range(opts.count()):
                opt_text = opts.nth(j).inner_text()
                opt_val = opts.nth(j).get_attribute("value") or ""
                if re.search(r"0\.30|0\.3|regular|一般|非當沖", f"{opt_text} {opt_val}", re.I):
                    sel.select_option(index=j)
                    toggled = True
                    break
            if toggled:
                break

    assert toggled, "Expected a visible 0.15%/0.30% STT toggle (checkbox/switch/button/radio/select) in pnl-calculator"

    page.wait_for_timeout(200)
    after_text = calc.inner_text()
    after_nums = extract_numbers(after_text)
    assert after_text != before_text and after_nums != before_nums, (
        f"Expected P&L output numbers to change when toggling 0.15%/0.30% STT; "
        f"before={before_nums}, after={after_nums}"
    )
    assert_no_page_errors(page)


def test_t1_f15_04_net_rr_and_breakeven_display(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    calc = page.get_by_test_id("pnl-calculator")
    num_inputs = calc.locator("input[type='number']")
    num_inputs.nth(0).fill("100")
    num_inputs.nth(1).fill("106")
    if num_inputs.count() >= 3:
        num_inputs.nth(2).fill("98")
    page.wait_for_timeout(200)
    text = calc.inner_text()
    assert re.search(r"R:?R|損益比|損平|損益兩平|Breakeven", text, re.I)
    assert_no_page_errors(page)


def test_t1_f15_05_pnl_calculator_auto_fill_from_selected_stock(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    q = quote_for(api, "2317")
    ref = q["referencePrice"]
    last_p = q["lastPrice"]
    entry_p = step_twse_tick(ref, 0)
    tp_p = step_twse_tick(ref, 4)
    sl_p = step_twse_tick(ref, -2)
    for tt, cond, pr in (("entry_long", "lte", entry_p), ("take_profit", "gte", tp_p), ("stop_loss", "lte", sl_p)):
        t = api.create_target({"symbol": "2317", "type": tt, "condition": cond, "targetPrice": pr, "enabled": True}).json()["target"]
        clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2317").click()
    page.wait_for_timeout(300)
    calc = page.get_by_test_id("pnl-calculator")
    expect(calc).to_be_visible()

    autofill_btn = calc.get_by_role("button", name=re.compile(r"帶入|自動|套用|同步|Auto|Fill|Sync", re.I)).first
    if autofill_btn.count() > 0 and autofill_btn.is_visible():
        autofill_btn.click()
        page.wait_for_timeout(300)

    num_inputs = calc.locator("input[type='number']")
    input_vals: list[float] = []
    for i in range(num_inputs.count()):
        raw = num_inputs.nth(i).input_value().strip()
        if raw:
            try:
                input_vals.append(float(raw))
            except ValueError:
                pass

    rendered_vals = extract_numbers(calc.inner_text())
    observed_vals = input_vals + rendered_vals
    expected_prices = {entry_p, tp_p, sl_p, last_p}
    assert any(abs(obs - exp) < 1e-6 for obs in observed_vals for exp in expected_prices), (
        f"Expected pnl-calculator to auto-fill at least one of 2317's target/quote prices "
        f"{sorted(expected_prices)}; got inputs={input_vals}, rendered={rendered_vals}"
    )
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area E3 — F16: Settings & Fugle API Key Modal
# ---------------------------------------------------------------------------


def test_t1_f16_01_open_and_close_settings_modal(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    modal = page.get_by_test_id("settings-modal")
    expect(modal).to_be_visible()
    expect(page.get_by_test_id("mode-select")).to_be_visible()
    expect(page.get_by_test_id("fugle-key-input")).to_be_visible()
    expect(page.get_by_test_id("save-settings-btn")).to_be_visible()

    close_btn = modal.get_by_role("button", name=re.compile(r"關閉|取消|Close|Cancel|×|✕", re.I)).first
    if close_btn.count() > 0 and close_btn.is_visible():
        close_btn.click()
    else:
        page.keyboard.press("Escape")
    expect(modal).not_to_be_visible(timeout=5_000)
    assert_no_page_errors(page)


def test_t1_f16_02_save_fugle_api_key_shows_masked_status(page: Page, base_url: str, api: ApiClient, clean_state):
    secret = "FUGLE_TEST_SECRET_9999"
    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    expect(page.get_by_test_id("settings-modal")).to_be_visible()
    page.get_by_test_id("fugle-key-input").fill(secret)
    page.get_by_test_id("save-settings-btn").click()
    page.wait_for_timeout(500)

    cfg = api.get_config().json()
    assert cfg["fugleKeyConfigured"] is True
    assert cfg["fugleKeyMasked"] is not None and cfg["fugleKeyMasked"] != secret
    assert secret not in page.locator("body").inner_text()
    assert_no_page_errors(page)


def test_t1_f16_03_clear_fugle_api_key_from_settings(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": "FUGLE_TO_CLEAR_1234"}).status_code == 200
    assert api.get_config().json()["fugleKeyConfigured"] is True

    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    modal = page.get_by_test_id("settings-modal")
    expect(modal).to_be_visible()

    clear_btn = modal.get_by_role("button", name=re.compile(r"清除|移除|Clear", re.I)).first
    if clear_btn.count() > 0 and clear_btn.is_visible():
        clear_btn.click()
        page.wait_for_timeout(400)
        # If Clear only clears local input state pending Save, submit via UI Save button
        save_btn = page.get_by_test_id("save-settings-btn")
        if api.get_config().json()["fugleKeyConfigured"] and save_btn.is_visible():
            save_btn.click()
            page.wait_for_timeout(400)
    else:
        page.get_by_test_id("fugle-key-input").fill("")
        page.get_by_test_id("save-settings-btn").click()
        page.wait_for_timeout(400)

    cfg = api.get_config().json()
    assert cfg["fugleKeyConfigured"] is False, (
        f"Expected UI clear action to clear Fugle API key, but /api/config returned: {cfg}"
    )
    assert cfg["fugleKeyMasked"] is None
    assert_no_page_errors(page)


def test_t1_f16_04_settings_displays_ws_slot_usage_and_rate_limit(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    modal = page.get_by_test_id("settings-modal")
    expect(modal).to_be_visible()
    text = modal.inner_text()
    assert re.search(r"/\s*5|\b5\b", text) and re.search(
        r"WS|WebSocket|訂閱|插槽|額度|速率|Rate|Limit", text, re.I
    ), f"Expected Free-tier 5 WS slots / rate-limit info in settings modal, got: {text}"
    assert_no_page_errors(page)


def test_t1_f16_05_update_fee_discount_in_settings(page: Page, base_url: str, api: ApiClient, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    modal = page.get_by_test_id("settings-modal")
    expect(modal).to_be_visible()

    labeled_fee = modal.get_by_label(re.compile(r"折數|手續費|Discount|Fee", re.I)).first
    named_fee = modal.locator(
        "input[name*='fee' i], input[name*='discount' i], input[id*='fee' i], input[id*='discount' i]"
    ).first
    if labeled_fee.count() > 0 and labeled_fee.is_visible():
        fee_input = labeled_fee
    elif named_fee.count() > 0 and named_fee.is_visible():
        fee_input = named_fee
    else:
        fee_input = modal.locator("input[type='number']").first

    expect(fee_input).to_be_visible(timeout=5_000)
    fee_input.fill("0.28")
    page.get_by_test_id("save-settings-btn").click()
    page.wait_for_timeout(500)

    cfg = api.get_config().json()
    assert abs(cfg["feeDiscount"] - 0.28) < 1e-6, (
        f"Expected feeDiscount=0.28 after saving settings, got {cfg['feeDiscount']}"
    )
    assert_no_page_errors(page)
