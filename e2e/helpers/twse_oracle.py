"""Independent, requirement-derived TWSE tick, ±10% limit, and day-trade P&L oracle.

Derived strictly from PROJECT.md (Features F1 and F4). Uses integer cents (×100)
to avoid IEEE-754 floating-point drift across all 6 TWSE price tiers.
"""

from __future__ import annotations

import math
from typing import Literal

# Unix ms bounds: between 2001-09-09 and 2286-11-20 (rejects seconds ~1e9 and µs ~1e15)
UNIX_MS_MIN = 1_000_000_000_000
UNIX_MS_MAX = 10_000_000_000_000


def to_cents(price: float) -> int:
    """Convert TWD price to integer cents."""
    return int(round(price * 100))


def from_cents(cents: int) -> float:
    """Convert integer cents back to clean TWD float."""
    return round(cents / 100.0, 2)


def tick_cents_for_cents(cents: int) -> int:
    """Return TWSE tick size in integer cents for a given price in cents.

    6-tier TWSE tick schedule:
      < 10        -> 0.01 (1 cent)
      10  .. <50  -> 0.05 (5 cents)
      50  .. <100 -> 0.10 (10 cents)
      100 .. <500 -> 0.50 (50 cents)
      500 .. <1000-> 1.00 (100 cents)
      >= 1000     -> 5.00 (500 cents)
    """
    if cents < 1000:
        return 1
    if cents < 5000:
        return 5
    if cents < 10000:
        return 10
    if cents < 50000:
        return 50
    if cents < 100000:
        return 100
    return 500


def tick_size_for(price: float) -> float:
    """Return TWSE tick size in TWD for the given price."""
    return from_cents(tick_cents_for_cents(to_cents(price)))


def is_valid_twse_tick(price: float) -> bool:
    """Return True iff price is positive, finite, and aligned to its TWSE tick tier."""
    if not isinstance(price, (int, float)) or isinstance(price, bool):
        return False
    if not math.isfinite(price) or price <= 0:
        return False
    # Check that price has at most 2 decimal places (within tiny float tolerance)
    scaled = price * 100.0
    cents = int(round(scaled))
    if abs(scaled - cents) > 1e-6:
        return False
    if cents <= 0:
        return False
    return cents % tick_cents_for_cents(cents) == 0


def snap_to_twse_tick(
    price: float,
    mode: Literal["nearest", "floor", "ceil"] = "nearest",
) -> float:
    """Snap a positive price to a valid TWSE tick."""
    if not math.isfinite(price) or price <= 0:
        raise ValueError(f"Price must be positive finite, got {price!r}")
    raw_cents = price * 100.0
    if mode == "floor":
        # Floor to integer cent first, then align down to tier tick
        c = int(math.floor(raw_cents + 1e-9))
        if c < 1:
            return 0.01
        tick = tick_cents_for_cents(c)
        snapped = (c // tick) * tick
        return from_cents(max(1, snapped))
    if mode == "ceil":
        c = int(math.ceil(raw_cents - 1e-9))
        if c < 1:
            return 0.01
        tick = tick_cents_for_cents(c)
        snapped = ((c + tick - 1) // tick) * tick
        return from_cents(snapped)
    # nearest
    c = max(1, int(round(raw_cents)))
    tick = tick_cents_for_cents(c)
    low = (c // tick) * tick
    high = low + tick
    if low == 0:
        return from_cents(tick)
    snapped = high if (c - low) >= (high - c) else low
    return from_cents(snapped)


def step_twse_tick(price: float, steps: int) -> float:
    """Step a TWSE price up (steps > 0) or down (steps < 0) by exact TWSE ticks,
    handling cross-tier boundaries (10, 50, 100, 500, 1000) accurately.
    """
    cents = to_cents(snap_to_twse_tick(price, "nearest"))
    if steps == 0:
        return from_cents(cents)
    direction = 1 if steps > 0 else -1
    for _ in range(abs(steps)):
        if direction > 0:
            tick = tick_cents_for_cents(cents)
            cents += tick
        else:
            # At exact boundary (e.g., 100.00 -> 10000 cents), stepping down uses the lower tier's tick!
            tick = tick_cents_for_cents(cents - 1) if cents > 1 else 1
            cents = max(1, cents - tick)
    return from_cents(cents)


def daily_limits(reference_price: float) -> tuple[float, float]:
    """Compute (limit_down, limit_up) per TWSE ±10% rules:
    - limit_up: floor(reference_price * 1.10) to nearest valid TWSE tick (<= ref * 1.10)
    - limit_down: ceil(reference_price * 0.90) to nearest valid TWSE tick (>= ref * 0.90)
    """
    ref_cents = to_cents(reference_price)
    # Exact integer arithmetic for ±10% (ref_cents * 11 / 10 and ref_cents * 9 / 10)
    up_raw = (ref_cents * 110) / 100.0
    down_raw = (ref_cents * 90) / 100.0
    limit_up = snap_to_twse_tick(up_raw / 100.0, "floor")
    limit_down = snap_to_twse_tick(down_raw / 100.0, "ceil")
    return (limit_down, limit_up)


def is_valid_unix_ms(ts: object) -> bool:
    """Check that timestamp is a valid Unix millisecond integer/float (not seconds or µs)."""
    if not isinstance(ts, (int, float)) or isinstance(ts, bool):
        return False
    return UNIX_MS_MIN < ts < UNIX_MS_MAX


def calc_daytrade_pnl(
    direction: Literal["long", "short"],
    entry: float,
    exit_price: float,
    lots: int = 1,
    fee_discount: float = 0.6,
    is_day_trade: bool = True,
) -> dict[str, float]:
    """Calculate whole-lot (1張 = 1000 shares) Taiwan day-trade P&L per PROJECT.md F4."""
    shares = lots * 1000
    if shares <= 0 or entry <= 0 or exit_price <= 0:
        return {
            "gross_pnl": 0.0,
            "buy_fee": 0.0,
            "sell_fee": 0.0,
            "stt": 0.0,
            "total_cost": 0.0,
            "net_pnl": 0.0,
            "roi_pct": 0.0,
        }
    buy_price = entry if direction == "long" else exit_price
    sell_price = exit_price if direction == "long" else entry

    buy_notional = buy_price * shares
    sell_notional = sell_price * shares
    gross_pnl = sell_notional - buy_notional

    fee_rate = 0.001425 * fee_discount
    buy_fee = max(20, math.floor(buy_notional * fee_rate))
    sell_fee = max(20, math.floor(sell_notional * fee_rate))
    stt_rate = 0.0015 if is_day_trade else 0.0030
    stt = math.floor(sell_notional * stt_rate)

    total_cost = float(buy_fee + sell_fee + stt)
    net_pnl = gross_pnl - total_cost
    base_notional = entry * shares
    roi_pct = (net_pnl / base_notional) * 100.0 if base_notional > 0 else 0.0
    return {
        "gross_pnl": gross_pnl,
        "buy_fee": float(buy_fee),
        "sell_fee": float(sell_fee),
        "stt": float(stt),
        "total_cost": total_cost,
        "net_pnl": net_pnl,
        "roi_pct": roi_pct,
    }


def calc_net_rr(
    direction: Literal["long", "short"],
    entry: float,
    tp: float,
    sl: float,
    lots: int = 1,
    fee_discount: float = 0.6,
    is_day_trade: bool = True,
) -> float:
    """Compute net reward-to-risk ratio."""
    reward = calc_daytrade_pnl(direction, entry, tp, lots, fee_discount, is_day_trade)["net_pnl"]
    risk = -calc_daytrade_pnl(direction, entry, sl, lots, fee_discount, is_day_trade)["net_pnl"]
    if risk <= 0:
        return 0.0
    return reward / risk
