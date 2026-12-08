"""Shared opaque-box Playwright UI helpers anchored strictly to PROJECT.md §5 selectors."""

from __future__ import annotations

import json
import re
import tempfile
from pathlib import Path
from typing import Any

from playwright.sync_api import Locator, Page, expect


def goto_dashboard(page: Page, base_url: str) -> None:
    """Open dashboard root and wait for initial mode banner & watchlist to hydrate."""
    page.goto(base_url, wait_until="domcontentloaded")
    expect(page.get_by_test_id("mode-banner")).to_be_visible(timeout=10_000)
    expect(page.get_by_test_id("watchlist-row-2330")).to_be_visible(timeout=10_000)


def assert_no_page_errors(page: Page) -> None:
    errors = getattr(page, "_e2e_page_errors", [])
    assert not errors, f"Uncaught page errors detected: {errors}"


def parse_rgb(css_color: str) -> tuple[int, int, int]:
    """Parse rgb(...) or rgba(...) CSS string into (r, g, b)."""
    m = re.search(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)", css_color or "")
    if not m:
        return (0, 0, 0)
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def relative_luminance(r: int, g: int, b: int) -> float:
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255.0


def is_taiwan_red(css_color: str) -> bool:
    """Taiwan Up / Red (#ef4444 family): red channel strongly dominates green."""
    r, g, _b = parse_rgb(css_color)
    return r > 170 and r > g * 1.4


def is_taiwan_green(css_color: str) -> bool:
    """Taiwan Down / Green (#22c55e family): green channel strongly dominates red."""
    r, g, _b = parse_rgb(css_color)
    return g > 130 and g > r * 1.4


def find_colored_descendant_rgb(container: Locator) -> list[str]:
    """Return computed text/bg colors of descendant elements inside container."""
    return container.evaluate(
        """(el) => {
            const colors = [];
            const nodes = [el, ...el.querySelectorAll('*')];
            for (const n of nodes) {
                const st = getComputedStyle(n);
                if (st.color) colors.push(st.color);
                if (st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)') {
                    colors.push(st.backgroundColor);
                }
            }
            return colors;
        }"""
    )


def create_target_via_ui(
    page: Page,
    symbol: str,
    target_type: str,
    condition: str,
    price: float,
    note: str | None = None,
) -> None:
    """Select symbol, open target editor, fill canonical data-testid controls, and save."""
    page.get_by_test_id(f"watchlist-row-{symbol}").click()
    page.get_by_test_id("add-target-btn").click()
    price_input = page.get_by_test_id("target-price-input")
    expect(price_input).to_be_visible(timeout=5_000)

    page.get_by_test_id("target-type-select").select_option(target_type)
    page.get_by_test_id("target-condition-select").select_option(condition)
    price_input.fill(str(price))

    if note is not None:
        note_input = page.locator(
            "input[placeholder*='備註'], input[placeholder*='note' i], input[name='note'], "
            "textarea[placeholder*='備註'], textarea[placeholder*='note' i], textarea[name='note']"
        ).first
        expect(note_input).to_be_visible(timeout=5_000)
        note_input.fill(note)

    page.get_by_test_id("save-target-btn").click()


def submit_watchlist_import_ui(page: Page, payload_text: str) -> None:
    """Click import-watchlist-btn and submit JSON via textarea or file input."""
    page.get_by_test_id("import-watchlist-btn").click()
    textarea = page.locator("textarea").first
    file_input = page.locator("input[type='file']").first

    if textarea.count() > 0 and textarea.is_visible():
        textarea.fill(payload_text)
        confirm_btn = page.get_by_role("button", name=re.compile(r"匯入|確認|Import|Submit", re.I)).last
        confirm_btn.click()
    elif file_input.count() > 0:
        with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False, encoding="utf-8") as tmp:
            tmp.write(payload_text)
            tmp_path = Path(tmp.name)
        try:
            file_input.set_input_files(str(tmp_path))
            confirm_btn = page.get_by_role("button", name=re.compile(r"匯入|確認|Import|Submit", re.I))
            if confirm_btn.count() > 0 and confirm_btn.last.is_visible():
                confirm_btn.last.click()
        finally:
            tmp_path.unlink(missing_ok=True)
    else:
        raise AssertionError("Watchlist import modal exposed neither a textarea nor a file input")


def extract_numbers(text: str) -> list[float]:
    """Extract all signed decimal numbers (including comma-formatted) from text."""
    raw = re.findall(r"[+-]?\d[\d,]*(?:\.\d+)?", text or "")
    out: list[float] = []
    for token in raw:
        try:
            out.append(float(token.replace(",", "")))
        except ValueError:
            pass
    return out


def quote_for(api: Any, symbol: str) -> dict[str, Any]:
    """Fetch current QuoteSnapshot for symbol from GET /api/quotes."""
    resp = api.get_quotes()
    assert resp.status_code == 200
    quotes = resp.json().get("quotes", {})
    assert symbol in quotes, f"Symbol {symbol} not found in /api/quotes: {list(quotes.keys())}"
    return quotes[symbol]


def json_contains_secret(obj: Any, secret: str) -> bool:
    return secret in json.dumps(obj, ensure_ascii=False)


def find_first_visible_excluding(locator: Locator, excluded_ancestor_selector: str) -> Locator | None:
    """Return the first visible match of `locator` that has no ancestor matching `excluded_ancestor_selector`."""
    count = locator.count()
    for i in range(count):
        cand = locator.nth(i)
        if not cand.is_visible():
            continue
        is_excluded = cand.evaluate(
            "(el, sel) => el.closest(sel) !== null",
            excluded_ancestor_selector,
        )
        if not is_excluded:
            return cand
    return None


def alerts_for_rules(alerts: list[dict[str, Any]], *rule_ids: str) -> list[dict[str, Any]]:
    """Filter AlertEvent list to only alerts belonging to the specified target rule ID(s)."""
    allowed = set(rule_ids)
    return [a for a in alerts if isinstance(a, dict) and a.get("ruleId") in allowed]
