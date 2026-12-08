"""Server lifecycle manager for E2E tests.

Handles free-port allocation, process-group start (`npm run start` with PORT=<port>),
`/api/health` readiness polling, log tail reporting on failure, and guaranteed
SIGTERM -> SIGKILL process-group teardown.
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

import requests

DEFAULT_PROJECT_ROOT = Path("/home/antigravity/twse-daytrade-dashboard")


def find_free_port() -> int:
    """Allocate an available ephemeral localhost TCP port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        return int(sock.getsockname()[1])


def check_health(base_url: str, timeout: float = 2.0) -> tuple[bool, dict[str, Any] | None, str | None]:
    """Check GET {base_url}/api/health returns 200 and status == 'ok'."""
    url = f"{base_url.rstrip('/')}/api/health"
    try:
        resp = requests.get(url, timeout=timeout)
        if resp.status_code != 200:
            return False, None, f"HTTP {resp.status_code}: {resp.text[:200]}"
        data = resp.json()
        if data.get("status") != "ok":
            return False, data, f"Unexpected health payload: {data}"
        return True, data, None
    except Exception as exc:
        return False, None, str(exc)


class ManagedServer:
    """Context manager that starts and cleanly tears down the production server."""

    def __init__(
        self,
        project_root: Path = DEFAULT_PROJECT_ROOT,
        port: int | None = None,
        timeout: float = 30.0,
        command: list[str] | None = None,
    ) -> None:
        self.project_root = Path(project_root)
        self.port = port if port is not None else find_free_port()
        self.timeout = timeout
        self.command = command or ["npm", "run", "start"]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self._proc: subprocess.Popen[bytes] | None = None
        self._log_file: Any = None
        self._log_path: Path | None = None

    def _read_log_tail(self, lines: int = 80) -> str:
        if self._log_path is None or not self._log_path.exists():
            return "<no server logs captured>"
        try:
            text = self._log_path.read_text(encoding="utf-8", errors="replace")
            split = text.splitlines()
            return "\n".join(split[-lines:]) if split else "<empty server log>"
        except Exception as exc:
            return f"<failed to read server log: {exc}>"

    def start(self) -> str:
        fd, tmp_name = tempfile.mkstemp(prefix="twse_e2e_server_", suffix=".log")
        self._log_path = Path(tmp_name)
        self._log_file = os.fdopen(fd, "wb")

        env = os.environ.copy()
        env["PORT"] = str(self.port)
        env.setdefault("NODE_ENV", "production")

        self._proc = subprocess.Popen(
            self.command,
            cwd=str(self.project_root),
            env=env,
            stdout=self._log_file,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )

        deadline = time.monotonic() + self.timeout
        last_err = "server not yet ready"
        while time.monotonic() < deadline:
            exit_code = self._proc.poll()
            if exit_code is not None:
                tail = self._read_log_tail()
                self.stop()
                raise RuntimeError(
                    f"Server exited early with code {exit_code}.\n--- Server log tail ---\n{tail}"
                )
            ok, _data, err = check_health(self.base_url, timeout=1.0)
            if ok:
                return self.base_url
            last_err = err or last_err
            time.sleep(0.25)

        tail = self._read_log_tail()
        self.stop()
        raise TimeoutError(
            f"Server failed to become healthy at {self.base_url}/api/health within {self.timeout}s "
            f"(last error: {last_err}).\n--- Server log tail ---\n{tail}"
        )

    def stop(self) -> None:
        if self._proc is not None:
            try:
                pgid = os.getpgid(self._proc.pid)
                os.killpg(pgid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            except Exception:
                try:
                    self._proc.terminate()
                except Exception:
                    pass

            try:
                self._proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                try:
                    pgid = os.getpgid(self._proc.pid)
                    os.killpg(pgid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                except Exception:
                    try:
                        self._proc.kill()
                    except Exception:
                        pass
                try:
                    self._proc.wait(timeout=2.0)
                except Exception:
                    pass
            self._proc = None

        if self._log_file is not None:
            try:
                self._log_file.close()
            except Exception:
                pass
            self._log_file = None

        if self._log_path is not None:
            try:
                self._log_path.unlink(missing_ok=True)
            except Exception:
                pass
            self._log_path = None

    def __enter__(self) -> str:
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()
