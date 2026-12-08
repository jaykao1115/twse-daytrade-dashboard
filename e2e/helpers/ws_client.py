"""Zero-dependency stdlib RFC 6455 WebSocket client for opaque-box E2E tests.

Supports:
- ws:// and wss:// connections with Sec-WebSocket-Accept validation
- Masked client-to-server text/ping/pong/close frames
- 7-bit, 16-bit (126), and 64-bit (127) payload lengths
- Fragmented text frames (continuation opcode 0x0)
- Automatic PONG replies to server PING frames
- recv_json(timeout) and recv_until(predicate, timeout)
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import socket
import ssl
import struct
import time
from typing import Any, Callable
from urllib.parse import urlparse

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class WebSocketError(Exception):
    """Raised on WebSocket protocol or connection errors."""


class WebSocketClosedError(WebSocketError):
    """Raised when the remote peer closes the WebSocket connection."""


class WebSocketTimeoutError(TimeoutError, WebSocketError):
    """Raised when waiting for a frame or matching message times out."""


class WsClient:
    """Minimal, RFC 6455-compliant synchronous WebSocket client."""

    def __init__(self, url: str, timeout: float = 5.0) -> None:
        self.url = url
        self.default_timeout = timeout
        self._sock: socket.socket | None = None
        self._buf = bytearray()
        self.closed = True

    def connect(self, timeout: float | None = None) -> "WsClient":
        parsed = urlparse(self.url)
        if parsed.scheme not in ("ws", "wss"):
            raise WebSocketError(f"Unsupported scheme: {parsed.scheme!r}")

        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or (443 if parsed.scheme == "wss" else 80)
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        connect_timeout = timeout if timeout is not None else self.default_timeout
        raw_sock = socket.create_connection((host, port), timeout=connect_timeout)
        if parsed.scheme == "wss":
            ctx = ssl.create_default_context()
            sock: socket.socket = ctx.wrap_socket(raw_sock, server_hostname=host)
        else:
            sock = raw_sock
        sock.settimeout(connect_timeout)

        key = base64.b64encode(os.urandom(16)).decode("ascii")
        expected_accept = base64.b64encode(
            hashlib.sha1((key + _WS_GUID).encode("ascii")).digest()
        ).decode("ascii")

        host_header = f"{host}:{port}" if parsed.port else host
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host_header}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n"
            f"\r\n"
        )
        sock.sendall(request.encode("ascii"))

        header_buf = bytearray()
        while b"\r\n\r\n" not in header_buf:
            chunk = sock.recv(4096)
            if not chunk:
                sock.close()
                raise WebSocketError("Connection closed during WebSocket handshake")
            header_buf.extend(chunk)
            if len(header_buf) > 65536:
                sock.close()
                raise WebSocketError("WebSocket handshake header too large")

        sep_idx = header_buf.index(b"\r\n\r\n")
        header_bytes = bytes(header_buf[:sep_idx])
        leftover = header_buf[sep_idx + 4 :]

        lines = header_bytes.decode("iso-8859-1").split("\r\n")
        if not lines or " 101 " not in lines[0]:
            sock.close()
            raise WebSocketError(f"WebSocket handshake rejected: {lines[0] if lines else 'empty'}")

        headers: dict[str, str] = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()

        if headers.get("sec-websocket-accept") != expected_accept:
            sock.close()
            raise WebSocketError("Invalid Sec-WebSocket-Accept header")

        self._sock = sock
        self._buf = bytearray(leftover)
        self.closed = False
        return self

    def _read_exact(self, n: int, deadline: float) -> bytes:
        assert self._sock is not None
        while len(self._buf) < n:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise WebSocketTimeoutError("Timed out reading from WebSocket")
            self._sock.settimeout(remaining)
            try:
                chunk = self._sock.recv(max(4096, n - len(self._buf)))
            except socket.timeout as exc:
                raise WebSocketTimeoutError("Timed out reading from WebSocket") from exc
            if not chunk:
                self.closed = True
                raise WebSocketClosedError("WebSocket closed by remote peer")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        if self.closed or self._sock is None:
            raise WebSocketClosedError("Cannot send on closed WebSocket")
        fin_opcode = 0x80 | (opcode & 0x0F)
        length = len(payload)
        mask_key = os.urandom(4)

        header = bytearray([fin_opcode])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask_key)

        masked = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
        self._sock.sendall(bytes(header) + masked)

    def send_text(self, text: str) -> None:
        self._send_frame(0x1, text.encode("utf-8"))

    def send_json(self, obj: Any) -> None:
        self.send_text(json.dumps(obj))

    def ping(self, payload: bytes = b"ping") -> None:
        self._send_frame(0x9, payload)

    def _recv_frame(self, deadline: float) -> tuple[bool, int, bytes]:
        b1, b2 = self._read_exact(2, deadline)
        fin = bool(b1 & 0x80)
        opcode = b1 & 0x0F
        masked = bool(b2 & 0x80)
        length = b2 & 0x7F
        if length == 126:
            (length,) = struct.unpack("!H", self._read_exact(2, deadline))
        elif length == 127:
            (length,) = struct.unpack("!Q", self._read_exact(8, deadline))
        mask_key = self._read_exact(4, deadline) if masked else None
        payload = self._read_exact(length, deadline) if length else b""
        if mask_key is not None:
            payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
        return fin, opcode, payload

    def recv_text(self, timeout: float | None = None) -> str:
        t = self.default_timeout if timeout is None else timeout
        deadline = time.monotonic() + t
        fragments: list[bytes] = []
        in_fragment = False

        while True:
            fin, opcode, payload = self._recv_frame(deadline)
            if opcode == 0x8:  # Close
                self.close()
                raise WebSocketClosedError("Received close frame from server")
            if opcode == 0x9:  # Ping -> reply Pong
                self._send_frame(0xA, payload)
                continue
            if opcode == 0xA:  # Pong -> ignore in text stream
                continue
            if opcode == 0x1:  # Text
                if fin and not in_fragment:
                    return payload.decode("utf-8")
                fragments = [payload]
                in_fragment = True
            elif opcode == 0x0 and in_fragment:  # Continuation
                fragments.append(payload)
                if fin:
                    return b"".join(fragments).decode("utf-8")
            elif opcode == 0x2:  # Binary (decode best-effort)
                return payload.decode("utf-8", errors="replace")

    def recv_json(self, timeout: float | None = None) -> dict[str, Any]:
        raw = self.recv_text(timeout=timeout)
        return json.loads(raw)

    def recv_until(
        self,
        predicate: Callable[[dict[str, Any]], bool],
        timeout: float = 5.0,
    ) -> dict[str, Any]:
        """Receive JSON frames until predicate(msg) returns True, or raise WebSocketTimeoutError."""
        deadline = time.monotonic() + timeout
        seen_types: list[str] = []
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise WebSocketTimeoutError(
                    f"Timed out waiting for matching WS message after {timeout}s (seen: {seen_types})"
                )
            msg = self.recv_json(timeout=remaining)
            seen_types.append(str(msg.get("type", "?")))
            if predicate(msg):
                return msg

    def close(self) -> None:
        if not self.closed and self._sock is not None:
            try:
                self._send_frame(0x8, b"")
            except Exception:
                pass
        if self._sock is not None:
            try:
                self._sock.close()
            except Exception:
                pass
            self._sock = None
        self.closed = True

    def __enter__(self) -> "WsClient":
        if self.closed:
            self.connect()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()


def http_to_ws_url(base_url: str, path: str = "/ws") -> str:
    """Convert an HTTP(S) base URL to its corresponding WS(S) URL."""
    base = base_url.rstrip("/")
    if base.startswith("https://"):
        ws_base = "wss://" + base[len("https://") :]
    elif base.startswith("http://"):
        ws_base = "ws://" + base[len("http://") :]
    else:
        ws_base = base
    return f"{ws_base}{path}"
