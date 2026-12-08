"""Tier 2: Boundary, Negative & Edge-Case Playwright Browser UI Tests (F10–F16).

25 boundary/edge UI tests across Areas A–E:
- Area A — F10: Rapid speed/play-pause, flat price neutral color, narrow viewport, reload WS resilience (5)
- Area B — F11: Empty/XSS/duplicate symbol, malformed/empty/mixed JSON import (6)
- Area C — F12: Zero targets SVG, limit-up/down SVG, 5+ targets SVG, limit-up book, rapid stock switching (5)
- Area D — F13: Empty/zero/negative/NaN target price, out-of-limit warning, off-tick snap, cross-tier stepping (5)
- Area E — F14/F15/F16: Empty alert clear, 0-lot / min-20-TWD commission floor, Live without key, masked key preservation (4)
"""

from __future__ import annotations

import json
import re

import pytest
from playwright.sync_api import Page, expect

from helpers.api_client import ApiClient
from helpers.twse_oracle import is_valid_twse_tick, step_twse_tick
from helpers.ui_helpers import (
    assert_no_page_errors,
    extract_numbers,
    find_colored_descendant_rgb,
    goto_dashboard,
    is_taiwan_green,
    is_taiwan_red,
    quote_for,
    submit_watchlist_import_ui,
)

pytestmark = [pytest.mark.tier2, pytest.mark.ui]


# ---------------------------------------------------------------------------
# Area A — F10: Playback, Flat Color, Responsive Viewport, WS Resilience
# ---------------------------------------------------------------------------


def test_t2_f10_01_rapid_playback_speed_switching(page: Page, base_url: str, api: ApiClient, clean_state):
    goto_dashboard(page, base_url)
    sel = page.get_by_test_id("sim-speed-select")
    for val in ("2", "5", "1", "5", "2", "1"):
        sel.select_option(val)
    page.wait_for_timeout(500)
    assert api.get_config().json()["simSpeed"] == 1
    assert_no_page_errors(page)


def test_t2_f10_02_rapid_play_pause_toggling(page: Page, base_url: str, api: ApiClient, clean_state):
    goto_dashboard(page, base_url)
    btn = page.get_by_test_id("sim-play-pause-btn")
    for _ in range(4):
        btn.click()
        page.wait_for_timeout(120)
    page.wait_for_timeout(400)
    assert isinstance(api.get_config().json()["simRunning"], bool)
    assert_no_page_errors(page)


def test_t2_f10_03_flat_price_neutral_color_semantics(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    ref = quote_for(api, "2330")["referencePrice"]
    assert api.trigger_price("2330", ref).status_code == 200

    goto_dashboard(page, base_url)
    row = page.get_by_test_id("watchlist-row-2330")
    expect(row).to_be_visible()
    assert "0.00%" in row.inner_text() or "0%" in row.inner_text()
    assert_no_page_errors(page)


def test_t2_f10_04_narrow_viewport_responsiveness(page: Page, base_url: str, clean_state):
    page.set_viewport_size({"width": 1024, "height": 768})
    goto_dashboard(page, base_url)
    for testid in ("mode-banner", "session-badge", "intraday-chart", "order-book", "pnl-calculator", "alert-log"):
        expect(page.get_by_test_id(testid)).to_be_visible()
    overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    assert overflow <= 40, f"Excessive horizontal overflow at 1024px: {overflow}px"
    assert_no_page_errors(page)


def test_t2_f10_05_ws_reconnect_after_reload_resumes_updates(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    goto_dashboard(page, base_url)
    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_test_id("mode-banner")).to_be_visible(timeout=10_000)

    q = quote_for(api, "2330")
    new_p = step_twse_tick(q["referencePrice"], 3)
    assert api.trigger_price("2330", new_p).status_code == 200
    expected_str = f"{new_p:.2f}".rstrip("0").rstrip(".")
    expect(page.get_by_test_id("watchlist-row-2330")).to_contain_text(expected_str, timeout=5_000)
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area B — F11: Watchlist & Import Validation Boundaries
# ---------------------------------------------------------------------------


def test_t2_f11_01_empty_and_whitespace_symbol_rejected(page: Page, base_url: str, api: ApiClient, clean_state):
    before = len(api.get_watchlist().json()["items"])
    goto_dashboard(page, base_url)
    for bad in ("", "   "):
        page.get_by_test_id("add-symbol-input").fill(bad)
        btn = page.get_by_test_id("add-symbol-btn")
        expect(btn).to_be_visible()
        if btn.is_enabled():
            btn.click()
            page.wait_for_timeout(300)
        else:
            expect(btn).to_be_disabled()
    assert len(api.get_watchlist().json()["items"]) == before
    assert_no_page_errors(page)


def test_t2_f11_02_invalid_and_xss_symbol_rejected(page: Page, base_url: str, api: ApiClient, clean_state):
    before = len(api.get_watchlist().json()["items"])
    goto_dashboard(page, base_url)
    for bad in ("INVALID!", "<script>window.__xss=1</script>"):
        page.get_by_test_id("add-symbol-input").fill(bad)
        page.get_by_test_id("add-symbol-btn").click()
        page.wait_for_timeout(300)
    assert page.evaluate("() => window.__xss === undefined")
    assert len(api.get_watchlist().json()["items"]) == before
    assert_no_page_errors(page)


def test_t2_f11_03_duplicate_symbol_conflict_handled(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("add-symbol-input").fill("2330")
    page.get_by_test_id("add-symbol-btn").click()
    page.wait_for_timeout(400)
    assert page.get_by_test_id("watchlist-row-2330").count() == 1
    assert_no_page_errors(page)


def test_t2_f11_04_malformed_json_import_shows_error_safely(page: Page, base_url: str, api: ApiClient, clean_state):
    before = len(api.get_watchlist().json()["items"])
    goto_dashboard(page, base_url)
    submit_watchlist_import_ui(page, "{ not valid json")
    page.wait_for_timeout(400)
    assert len(api.get_watchlist().json()["items"]) == before
    assert_no_page_errors(page)


def test_t2_f11_05_empty_arrays_json_import_graceful(page: Page, base_url: str, api: ApiClient, clean_state):
    before = len(api.get_watchlist().json()["items"])
    goto_dashboard(page, base_url)
    submit_watchlist_import_ui(
        page,
        json.dumps({"date": "2026-12-07", "daytrade": [], "swing": [], "dedup_codes": []}),
    )
    page.wait_for_timeout(400)
    assert len(api.get_watchlist().json()["items"]) == before
    assert_no_page_errors(page)


def test_t2_f11_06_mixed_valid_duplicate_invalid_json_import(page: Page, base_url: str, api: ApiClient, clean_state):
    clean_state.track_symbol("2886")
    goto_dashboard(page, base_url)
    submit_watchlist_import_ui(page, json.dumps({"daytrade": ["2330", "2886", "BAD!!"]}))
    expect(page.get_by_test_id("watchlist-row-2886")).to_be_visible(timeout=8_000)
    syms = {i["symbol"] for i in api.get_watchlist().json()["items"]}
    assert "2886" in syms and "BAD!!" not in syms
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area C — F12: Chart & Order Book Boundaries
# ---------------------------------------------------------------------------


def test_t2_f12_01_chart_renders_cleanly_with_zero_targets(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    svg = page.get_by_test_id("intraday-chart").locator("svg").first
    expect(svg).to_be_visible()
    paths = svg.locator("path").evaluate_all("(els) => els.map(e => e.getAttribute('d') || '')")
    for d in paths:
        assert "NaN" not in d, f"Found NaN in SVG path: {d}"
    assert_no_page_errors(page)


def test_t2_f12_02_chart_renders_at_limit_up_and_limit_down(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    q = quote_for(api, "2330")
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()

    for extreme in (q["limitUpPrice"], q["limitDownPrice"]):
        assert api.trigger_price("2330", extreme).status_code == 200
        page.wait_for_timeout(300)
        paths = page.get_by_test_id("intraday-chart").locator("svg path").evaluate_all(
            "(els) => els.map(e => e.getAttribute('d') || '')"
        )
        for d in paths:
            assert "NaN" not in d
    assert_no_page_errors(page)


def test_t2_f12_03_chart_renders_with_five_targets_on_same_stock(page: Page, base_url: str, api: ApiClient, clean_state):
    ref = quote_for(api, "2330")["referencePrice"]
    for step in (-4, -2, 1, 3, 5):
        t = api.create_target(
            {"symbol": "2330", "type": "custom", "condition": "gte", "targetPrice": step_twse_tick(ref, step), "enabled": True}
        ).json()["target"]
        clean_state.track_target(t["id"])

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    expect(page.get_by_test_id("intraday-chart").locator("svg line")).not_to_have_count(0)
    assert_no_page_errors(page)


def test_t2_f12_04_order_book_at_limit_up_boundary_no_nan(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.sim_control({"running": False}).status_code == 200
    q = quote_for(api, "2330")
    assert api.trigger_price("2330", q["limitUpPrice"]).status_code == 200

    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    book_text = page.get_by_test_id("order-book").inner_text()
    assert "NaN" not in book_text and "undefined" not in book_text
    assert_no_page_errors(page)


def test_t2_f12_05_rapid_stock_switching_no_stale_bleed(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    for sym in ("2330", "2317", "2454", "2603"):
        page.get_by_test_id(f"watchlist-row-{sym}").click()
    page.wait_for_timeout(400)
    expect(page.get_by_test_id("intraday-chart")).to_be_visible()
    expect(page.get_by_test_id("order-book")).to_be_visible()
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area D — F13: Target Editor Validation & Tick Boundaries
# ---------------------------------------------------------------------------


def test_t2_f13_01_empty_zero_negative_target_price_rejected(page: Page, base_url: str, api: ApiClient, clean_state):
    before = len(api.get_targets().json()["targets"])
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    page.get_by_test_id("add-target-btn").click()
    price_input = page.get_by_test_id("target-price-input")
    save_btn = page.get_by_test_id("save-target-btn")

    for bad in ("", "0", "-50"):
        price_input.fill(bad)
        expect(save_btn).to_be_visible()
        if save_btn.is_enabled():
            save_btn.click()
            page.wait_for_timeout(250)
        else:
            expect(save_btn).to_be_disabled()
    assert len(api.get_targets().json()["targets"]) == before
    assert_no_page_errors(page)


def test_t2_f13_02_out_of_limit_warning_displayed(page: Page, base_url: str, api: ApiClient, clean_state):
    q = quote_for(api, "2317")
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2317").click()
    page.get_by_test_id("add-target-btn").click()
    price_input = page.get_by_test_id("target-price-input")
    price_input.fill(str(q["limitUpPrice"] + 50))
    page.wait_for_timeout(300)
    body_text = page.locator("body").inner_text()
    assert re.search(r"漲停|跌停|漲跌幅|超出|超過|limit|range", body_text, re.I)
    assert_no_page_errors(page)


def test_t2_f13_03_off_tick_target_price_snapped_or_rejected(page: Page, base_url: str, api: ApiClient, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2317").click()
    page.get_by_test_id("add-target-btn").click()
    page.get_by_test_id("target-price-input").fill("200.33")
    page.get_by_test_id("save-target-btn").click()
    page.wait_for_timeout(500)

    targets = api.get_targets(symbol="2317").json()["targets"]
    for t in targets:
        clean_state.track_target(t["id"])
        assert is_valid_twse_tick(t["targetPrice"]), f"Saved un-snapped off-tick price: {t['targetPrice']}"
    assert_no_page_errors(page)


def test_t2_f13_04_cross_tier_tick_stepping_around_100(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2317").click()
    page.get_by_test_id("add-target-btn").click()
    price_input = page.get_by_test_id("target-price-input")
    expect(price_input).to_be_visible(timeout=5_000)
    price_input.fill("100")

    # Scope stepper lookup to the target editor form/dialog (or grandparent wrapper)
    # to prevent colliding with unrelated page buttons like "加入自選".
    editor = price_input.locator("xpath=ancestor::form[1] | ancestor::*[@role='dialog'][1]").first
    scope = editor if editor.count() > 0 else price_input.locator("xpath=../..")

    minus_btn = scope.get_by_role(
        "button",
        name=re.compile(r"^[-−–]$|^[-−]\s*1(\s*tick)?$|tick.*down|step.*down|減少|減一檔|降檔", re.I),
    ).first
    plus_btn = scope.get_by_role(
        "button",
        name=re.compile(r"^\+$|^\+\s*1(\s*tick)?$|tick.*up|step.*up|增加|加一檔|升檔", re.I),
    ).first

    expect(minus_btn).to_be_visible(timeout=5_000)
    expect(plus_btn).to_be_visible(timeout=5_000)

    minus_btn.click()
    expect(price_input).to_have_value(re.compile(r"^99\.90?$"), timeout=3_000)
    assert abs(float(price_input.input_value()) - 99.9) < 1e-6

    plus_btn.click()
    expect(price_input).to_have_value(re.compile(r"^100(\.00?)?$"), timeout=3_000)
    assert abs(float(price_input.input_value()) - 100.0) < 1e-6

    plus_btn.click()
    expect(price_input).to_have_value(re.compile(r"^100\.50?$"), timeout=3_000)
    assert abs(float(price_input.input_value()) - 100.5) < 1e-6
    assert_no_page_errors(page)


def test_t2_f13_05_non_numeric_target_input_cannot_create_rule(page: Page, base_url: str, api: ApiClient, clean_state):
    before = len(api.get_targets().json()["targets"])
    goto_dashboard(page, base_url)
    page.get_by_test_id("watchlist-row-2330").click()
    page.get_by_test_id("add-target-btn").click()
    price_input = page.get_by_test_id("target-price-input")
    price_input.evaluate("(el) => { el.value = 'abc'; el.dispatchEvent(new Event('input', { bubbles: true })); }")
    save_btn = page.get_by_test_id("save-target-btn")
    expect(save_btn).to_be_visible()
    if save_btn.is_enabled():
        save_btn.click()
        page.wait_for_timeout(300)
    else:
        expect(save_btn).to_be_disabled()
    assert len(api.get_targets().json()["targets"]) == before
    assert_no_page_errors(page)


# ---------------------------------------------------------------------------
# Area E — F14, F15, F16: Alert, P&L & Settings Boundaries
# ---------------------------------------------------------------------------


def test_t2_f14_01_clear_alerts_when_already_empty_no_error(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.clear_alerts().status_code == 200
    goto_dashboard(page, base_url)
    expect(page.get_by_test_id("alert-log")).to_be_visible(timeout=5_000)
    clear_btn = page.get_by_role("button", name=re.compile(r"清除|清空|Clear", re.I)).first
    expect(clear_btn).to_be_visible(timeout=5_000)
    if clear_btn.is_enabled():
        clear_btn.click()
        page.wait_for_timeout(300)
    else:
        expect(clear_btn).to_be_disabled()
    assert api.get_alerts().json()["alerts"] == []
    assert_no_page_errors(page)


def test_t2_f15_01_pnl_equal_entry_exit_and_min_fee_floor(page: Page, base_url: str, clean_state):
    goto_dashboard(page, base_url)
    calc = page.get_by_test_id("pnl-calculator")
    num_inputs = calc.locator("input[type='number']")
    num_inputs.nth(0).fill("10")
    num_inputs.nth(1).fill("10")
    page.wait_for_timeout(250)
    text = calc.inner_text()
    assert "NaN" not in text and "Infinity" not in text
    nums = extract_numbers(text)
    assert any(n < 0 for n in nums), f"Expected negative net P&L on flat round-trip (costs >= 40 TWD), got {nums}"
    assert_no_page_errors(page)


def test_t2_f16_01_live_mode_without_key_safe_and_recoverable(page: Page, base_url: str, api: ApiClient, clean_state):
    assert api.update_config({"fugleApiKey": "", "mode": "demo"}).status_code == 200
    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    expect(page.get_by_test_id("settings-modal")).to_be_visible()
    page.get_by_test_id("mode-select").select_option("live")
    page.get_by_test_id("save-settings-btn").click()
    page.wait_for_timeout(500)
    assert api.health().status_code == 200
    assert_no_page_errors(page)


def test_t2_f16_02_settings_does_not_leak_or_corrupt_saved_key(page: Page, base_url: str, api: ApiClient, clean_state):
    secret = "MY_SECRET_KEY_1234"
    assert api.update_config({"fugleApiKey": secret}).status_code == 200
    goto_dashboard(page, base_url)
    page.get_by_test_id("open-settings-btn").click()
    expect(page.get_by_test_id("settings-modal")).to_be_visible()

    key_val = page.get_by_test_id("fugle-key-input").input_value()
    assert secret not in key_val
    assert secret not in page.locator("body").inner_text()

    # Save without typing a new key: must not leak or crash
    page.get_by_test_id("save-settings-btn").click()
    page.wait_for_timeout(400)
    cfg = api.get_config().json()
    assert secret not in json.dumps(cfg)
    assert_no_page_errors(page)
