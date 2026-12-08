#!/home/antigravity/.venv/bin/python
"""Opaque-box E2E test runner for twse-daytrade-dashboard.

Usage:
  /home/antigravity/.venv/bin/python e2e/run_e2e.py --list
  /home/antigravity/.venv/bin/python e2e/run_e2e.py --tier=1
  /home/antigravity/.venv/bin/python e2e/run_e2e.py --tier=1,2
  /home/antigravity/.venv/bin/python e2e/run_e2e.py --all
  E2E_BASE_URL=http://127.0.0.1:3001 /home/antigravity/.venv/bin/python e2e/run_e2e.py --all
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

E2E_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = E2E_DIR.parent
VENV_PYTHON = "/home/antigravity/.venv/bin/python"
PLAYWRIGHT_BROWSERS_PATH = "/opt/ms-playwright"

if str(E2E_DIR) not in sys.path:
    sys.path.insert(0, str(E2E_DIR))

from helpers.server_manager import ManagedServer, check_health  # noqa: E402


def _python_exe() -> str:
    if Path(VENV_PYTHON).exists():
        return VENV_PYTHON
    return sys.executable


def _parse_tiers(tier_args: list[str] | None, run_all: bool) -> list[int]:
    if run_all or tier_args is None:
        return [1, 2, 3, 4]
    tiers: list[int] = []
    for raw in tier_args:
        if not raw.strip():
            raise SystemExit("Invalid --tier value: '' (expected 1..4)")
        for part in raw.split(","):
            part = part.strip()
            if not part:
                continue
            try:
                val = int(part)
            except ValueError as exc:
                raise SystemExit(f"Invalid --tier value: {part!r} (expected 1..4)") from exc
            if val not in (1, 2, 3, 4):
                raise SystemExit(f"Invalid --tier value: {val} (expected 1..4)")
            if val not in tiers:
                tiers.append(val)
    if not tiers:
        raise SystemExit("Invalid --tier value: empty selection (expected 1..4)")
    return sorted(tiers)


def _marker_expr(tiers: list[int]) -> str:
    return " or ".join(f"tier{t}" for t in tiers)


def _base_env(base_url: str | None = None) -> dict[str, str]:
    env = os.environ.copy()
    env.setdefault("PLAYWRIGHT_BROWSERS_PATH", PLAYWRIGHT_BROWSERS_PATH)
    if base_url is not None:
        env["E2E_BASE_URL"] = base_url
    return env


def _list_tests(tiers: list[int], extra_args: list[str]) -> int:
    py = _python_exe()
    env = _base_env()
    grand_total = 0
    for tier in tiers:
        cmd = [
            py,
            "-m",
            "pytest",
            "-c",
            str(E2E_DIR / "pytest.ini"),
            "-m",
            f"tier{tier}",
            "--collect-only",
            "-q",
            *extra_args,
        ]
        proc = subprocess.run(
            cmd,
            cwd=str(E2E_DIR),
            env=env,
            capture_output=True,
            text=True,
        )
        if proc.returncode not in (0, 5):
            sys.stderr.write(proc.stdout)
            sys.stderr.write(proc.stderr)
            return proc.returncode

        node_ids = [
            line.strip()
            for line in proc.stdout.splitlines()
            if "::" in line and not line.startswith("=")
        ]
        print(f"=== Tier {tier} ({len(node_ids)} tests) ===")
        for nid in node_ids:
            print(f"  {nid}")
        grand_total += len(node_ids)

    print(f"\nTotal discovered tests: {grand_total}")
    return 0


def _run_pytest(tiers: list[int], base_url: str, extra_args: list[str]) -> int:
    py = _python_exe()
    env = _base_env(base_url=base_url)
    cmd = [
        py,
        "-m",
        "pytest",
        "-c",
        str(E2E_DIR / "pytest.ini"),
        "-m",
        _marker_expr(tiers),
        *extra_args,
    ]
    proc = subprocess.run(cmd, cwd=str(E2E_DIR), env=env)
    return proc.returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run opaque-box E2E tests for twse-daytrade-dashboard.",
    )
    parser.add_argument(
        "--tier",
        action="append",
        help="Tier(s) to run: 1, 2, 3, 4 (repeatable or comma-separated, e.g. --tier=1,2)",
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help="Run all tiers (1, 2, 3, 4)",
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="Discover and list tests per tier without starting server or browser",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help="Explicit port for auto-started server (default: free ephemeral port)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=30.0,
        help="Server readiness timeout in seconds (default: 30)",
    )

    args, extra_args = parser.parse_known_args(argv)
    if extra_args and extra_args[0] == "--":
        extra_args = extra_args[1:]

    tiers = _parse_tiers(args.tier, args.all)

    if args.list:
        return _list_tests(tiers, extra_args)

    external_url = os.environ.get("E2E_BASE_URL", "").strip()
    if external_url:
        ok, _data, err = check_health(external_url, timeout=5.0)
        if not ok:
            sys.stderr.write(
                f"ERROR: E2E_BASE_URL={external_url} failed /api/health pre-check: {err}\n"
            )
            return 2
        return _run_pytest(tiers, external_url, extra_args)

    server = ManagedServer(
        project_root=PROJECT_ROOT,
        port=args.port,
        timeout=args.timeout,
    )
    try:
        base_url = server.start()
        return _run_pytest(tiers, base_url, extra_args)
    except Exception as exc:
        sys.stderr.write(f"ERROR: Failed to start E2E target server: {exc}\n")
        return 2
    finally:
        server.stop()


if __name__ == "__main__":
    raise SystemExit(main())
