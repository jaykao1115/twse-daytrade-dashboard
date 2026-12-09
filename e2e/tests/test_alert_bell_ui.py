"""Tier 1 Playwright UI Tests — Clickable Top-Right Alert Notification Bell & Popover.

Covers desktop (1440x900) and mobile (390x844) interactions:
1. Triggering an alert updates the clickable bell badge, opens the alert popover,
   and supports quick acknowledgement that persists to GET /api/alerts.
2. Clicking "查看完整警示紀錄" closes the popover and scrolls alert-log into view.
3. On mobile (390x844), the bell has a comfortable tap target, the popover fits
   within [0, 390] with no horizontal overflow, and quick ack works cleanly.
"""

from __future__ import annotations

import re

import pytest
from playwright.sync_api import Page, expect

from helpers.api_client import ApiClient
from helpers.twse_oracle import step_twse_tick
from helpers.ui_helpers import (
    alerts_for_rules,
    assert_no_page_errors,
    goto_dashboard,
    quote_for,
)

pytestmark = [pytest.mark.tier1, pytest.mark.ui]


def _trigger_single_alert(api: ApiClient, clean_state, symbol: str = "2330") -> dict:
    assert api.sim_control({"running": False}).status_code == 200
    assert api.clear_alerts().status_code == 200
    ref = quote_for(api, symbol)["referencePrice"]
    assert api.trigger_price(symbol, step_twse_tick(ref, -2)).status_code == 200
    target_p = step_twse_tick(ref, 1)
    target = api.create_target(
        {
            "symbol": symbol,
            "type": "breakout",
            "condition": "gte",
            "targetPrice": target_p,
            "enabled": True,
        }
    ).json()["target"]
    clean_state.track_target(target["id"])
    triggered = alerts_for_rules(
        api.trigger_price(symbol, step_twse_tick(ref, 2)).json()["triggeredAlerts"],
        target["id"],
    )
    assert len(triggered) == 1
    return triggered[0]


def test_alert_bell_desktop_open_and_quick_ack(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    page.set_viewport_size({"width": 1440, "height": 900})
    alert = _trigger_single_alert(api, clean_state, "2330")

    goto_dashboard(page, base_url)

    bell_btn = page.get_by_test_id("alert-bell-btn")
    expect(bell_btn).to_be_visible(timeout=6_000)
    expect(bell_btn).to_be_enabled()
    expect(bell_btn).to_have_text("1", timeout=6_000)
    assert bell_btn.evaluate("el => el.tagName") == "BUTTON"
    assert bell_btn.get_attribute("aria-expanded") == "false"

    bell_btn.click()
    assert bell_btn.get_attribute("aria-expanded") == "true"

    popover = page.get_by_test_id("alert-popover")
    expect(popover).to_be_visible(timeout=5_000)
    expect(popover).to_contain_text("2330")

    ack_btn = popover.get_by_role("button", name=re.compile(r"^確認$")).first
    expect(ack_btn).to_be_visible(timeout=5_000)
    ack_btn.click()

    expect(bell_btn).to_have_text("0", timeout=6_000)

    persisted = api.get_alerts().json()["alerts"]
    matching = [a for a in persisted if a["id"] == alert["id"]]
    assert len(matching) == 1
    assert matching[0]["acknowledged"] is True
    assert_no_page_errors(page)


def test_alert_bell_jump_to_alert_log(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    # Use a 600px viewport height so alert-log starts below the fold
    page.set_viewport_size({"width": 1440, "height": 600})
    _trigger_single_alert(api, clean_state, "2330")

    goto_dashboard(page, base_url)

    alert_log = page.get_by_test_id("alert-log")
    expect(alert_log).to_be_attached(timeout=6_000)

    # Confirm alert-log starts below the initial viewport fold so scroll is non-tautological
    initial_rect = alert_log.evaluate(
        """(el) => {
            const r = el.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, innerHeight: window.innerHeight };
        }"""
    )
    assert initial_rect["top"] >= initial_rect["innerHeight"] - 1, (
        f"Expected alert-log to start below the fold at 1440x600, got {initial_rect}"
    )

    bell_btn = page.get_by_test_id("alert-bell-btn")
    expect(bell_btn).to_be_visible(timeout=6_000)
    bell_btn.click()

    popover = page.get_by_test_id("alert-popover")
    expect(popover).to_be_visible(timeout=5_000)

    jump_btn = page.get_by_test_id("alert-popover-jump-log-btn")
    expect(jump_btn).to_be_visible(timeout=5_000)
    jump_btn.click()

    expect(popover).to_have_count(0, timeout=5_000)

    # Assert temporary amber highlight ring is applied immediately after jump
    expect(alert_log).to_have_class(re.compile(r"\bring-2\b"), timeout=2_000)

    # Poll until smooth scroll brings alert-log into the viewport
    page.wait_for_function(
        """() => {
            const el = document.querySelector('[data-testid="alert-log"]');
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return window.scrollY > 0 && r.bottom > 0 && r.top < window.innerHeight;
        }""",
        timeout=5_000,
    )
    expect(alert_log).to_be_visible(timeout=5_000)
    assert_no_page_errors(page)


@pytest.mark.parametrize("viewport", [(640, 800), (1024, 768), (1280, 800)])
def test_alert_bell_responsive_popover_bounds_no_clipping(
    page: Page, base_url: str, api: ApiClient, clean_state, viewport: tuple[int, int]
):
    width, height = viewport
    page.set_viewport_size({"width": width, "height": height})
    _trigger_single_alert(api, clean_state, "2330")

    goto_dashboard(page, base_url)

    bell_btn = page.get_by_test_id("alert-bell-btn")
    expect(bell_btn).to_be_visible(timeout=6_000)
    bell_btn.click()

    popover = page.get_by_test_id("alert-popover")
    expect(popover).to_be_visible(timeout=5_000)
    expect(popover).to_contain_text("2330")

    rect = popover.evaluate(
        """(el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, width: r.width };
        }"""
    )
    assert rect["left"] >= 0, (
        f"Popover left edge clipped at {width}x{height}: {rect}"
    )
    assert rect["right"] <= width + 0.5, (
        f"Popover right edge overflowed {width}x{height}: {rect}"
    )

    overflow_px = page.evaluate(
        "() => document.documentElement.scrollWidth - window.innerWidth"
    )
    assert overflow_px <= 2, (
        f"Expected no horizontal overflow at {width}x{height}, got {overflow_px}px"
    )
    assert_no_page_errors(page)


def test_alert_bell_mobile_touch_target_no_overflow_and_quick_ack(
    page: Page, base_url: str, api: ApiClient, clean_state
):
    page.set_viewport_size({"width": 390, "height": 844})
    alert = _trigger_single_alert(api, clean_state, "2330")

    goto_dashboard(page, base_url)

    bell_btn = page.get_by_test_id("alert-bell-btn")
    expect(bell_btn).to_be_visible(timeout=6_000)
    expect(bell_btn).to_have_text("1", timeout=6_000)

    bell_box = bell_btn.bounding_box()
    assert bell_box is not None
    assert bell_box["width"] >= 40, f"Expected mobile bell width >= 40px, got {bell_box['width']}"
    assert bell_box["height"] >= 32, f"Expected mobile bell height >= 32px, got {bell_box['height']}"

    bell_btn.click()

    popover = page.get_by_test_id("alert-popover")
    expect(popover).to_be_visible(timeout=5_000)
    expect(popover).to_contain_text("2330")

    pop_box = popover.bounding_box()
    assert pop_box is not None
    assert pop_box["x"] >= 0, f"Popover left edge overflowed viewport: {pop_box}"
    assert pop_box["x"] + pop_box["width"] <= 390.5, (
        f"Popover right edge overflowed 390px mobile viewport: {pop_box}"
    )

    overflow_px = page.evaluate(
        "() => document.documentElement.scrollWidth - window.innerWidth"
    )
    assert overflow_px <= 2, f"Expected no horizontal overflow on mobile, got {overflow_px}px"

    ack_btn = popover.get_by_role("button", name=re.compile(r"^確認$")).first
    expect(ack_btn).to_be_visible(timeout=5_000)
    ack_btn.click()

    expect(bell_btn).to_have_text("0", timeout=6_000)

    persisted = api.get_alerts().json()["alerts"]
    matching = [a for a in persisted if a["id"] == alert["id"]]
    assert len(matching) == 1
    assert matching[0]["acknowledged"] is True
    assert_no_page_errors(page)
