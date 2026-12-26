"""Synchronous Unix client for the optional Webpilot Chromium engine."""

from __future__ import annotations

import json
import math
import os
import re
import selectors
import signal
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from . import WebpilotError

__all__ = ["NativePool"]

_VERSION = "5.0.0"
_MAX_INPUT = 131072
_MAX_OUTPUT = 512 * 1024
_IDENTIFIER = re.compile(r"[a-zA-Z0-9_.:-]{1,256}")
_TIMINGS = {"queueMs", "processingMs", "acquireMs", "openMs", "readMs", "fillMs"}
_ERRORS = {"TIMEOUT", "INVALID", "FAILED", "BUSY", "CANCELLED", "UNCONFIRMED", "CLOSED"}


def _text(value: str, maximum: int) -> bool:
    return (isinstance(value, str) and bool(value) and "\x00" not in value
            and len(value) <= maximum and len(value.encode("utf-8")) <= maximum)


def _url(raw: str, fixture: bool) -> str:
    if not _text(raw, 8192) or any(c.isspace() or ord(c) < 32 or c in "\\\x7f" for c in raw):
        raise ValueError
    parts = urlsplit(raw)
    host = parts.hostname
    if (not host or parts.scheme not in ("http", "https") or parts.username is not None
            or (fixture and (host != "127.0.0.1" or parts.scheme != "http" or not parts.port))):
        raise ValueError
    host = "[" + host + "]" if ":" in host else host.encode("idna").decode()
    if parts.port is not None and parts.port != (443 if parts.scheme == "https" else 80):
        host += ":" + str(parts.port)
    return urlunsplit((parts.scheme, host, parts.path or "/", parts.query, parts.fragment))


def _id(value: str) -> bool:
    return isinstance(value, str) and _IDENTIFIER.fullmatch(value) is not None


def _unique_object(pairs: list[tuple[str, object]]) -> dict:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj


def _receipt(msg: dict, request_id: int, fields: int, budget: int, *, exact: bool = False) -> dict:
    if type(msg.get("id")) is not int or msg["id"] != request_id:
        raise ValueError
    if set(msg) == {"id", "error"} and msg["error"] in _ERRORS:
        raise WebpilotError(msg["error"])
    if set(msg) != {"id", "result"}:
        raise ValueError
    row = msg["result"]
    if (not isinstance(row, dict) or set(row) != _TIMINGS | {"text", "truncated", "checked"}
            or not _text(row["text"], budget) or type(row["truncated"]) is not bool
            or type(row["checked"]) is not int or row["checked"] != fields
            or ((fields or exact) and row["truncated"])
            or any(type(row[k]) not in (int, float) or not math.isfinite(row[k])
                   or row[k] < 0 for k in _TIMINGS)):
        raise ValueError
    return row


def _wait(fd: int, event: int, deadline: float) -> None:
    remaining = deadline - time.monotonic()
    if remaining > 0:
        with selectors.DefaultSelector() as poll:
            poll.register(fd, event)
            if poll.select(remaining):
                return
    raise TimeoutError


class NativePool:
    """One long-lived engine with a fresh browser context for each call.

    Use a context manager. Calls on one client are serialized. No subprocess,
    browser or action is automatically restarted after a protocol error.
    """

    def __init__(
        self, chromium: str | os.PathLike[str], *, engine: str | os.PathLike[str] | None = None,
        fixture_no_sandbox: bool = False,
    ) -> None:
        if os.name != "posix":
            raise WebpilotError("UNAVAILABLE")
        worker = Path(engine) if engine is not None else Path(__file__).with_name("webpilot-engine")
        chrome = Path(chromium)
        if type(fixture_no_sandbox) is not bool or not worker.is_absolute() or not chrome.is_absolute():
            raise ValueError("Expected absolute paths and a boolean fixture flag")
        if any(not path.is_file() or not os.access(path, os.X_OK) for path in (worker, chrome)):
            raise WebpilotError("UNAVAILABLE")
        self._pid = os.getpid()
        self._fixture = fixture_no_sandbox
        self._next = 0
        self._lock = threading.Lock()
        self._closed = False
        env = {"LANG": "en_US.UTF-8"}
        if os.getenv("TMPDIR"):
            env["TMPDIR"] = os.environ["TMPDIR"]
        try:
            self._child = subprocess.Popen(
                [str(worker), str(chrome), "1", "fixture-no-sandbox" if self._fixture else "sandbox"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                start_new_session=True, env=env, bufsize=0,
            )
        except OSError:
            raise WebpilotError("UNAVAILABLE") from None
        try:
            assert self._child.stdin is not None and self._child.stdout is not None
            self._input = self._child.stdin.fileno()
            self._output = self._child.stdout.fileno()
            os.set_blocking(self._input, False)
            os.set_blocking(self._output, False)
            msg = self._read(time.monotonic() + 10)
            if set(msg) != {"ready", "version"} or msg.get("ready") is not True or msg.get("version") != _VERSION:
                raise ValueError
        except Exception:
            self.close()
            raise WebpilotError("UNAVAILABLE") from None

    def __enter__(self) -> NativePool:
        if self._closed or self._pid != os.getpid():
            raise WebpilotError("CLOSED")
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def _read(self, deadline: float) -> dict:
        data = bytearray()
        while len(data) < _MAX_OUTPUT:
            _wait(self._output, selectors.EVENT_READ, deadline)
            block = os.read(self._output, min(65536, _MAX_OUTPUT - len(data)))
            if not block:
                raise EOFError
            data.extend(block)
            if b"\n" in block:
                if not data.endswith(b"\n") or data.count(b"\n") != 1:
                    raise ValueError
                msg = json.loads(data.decode(), object_pairs_hook=_unique_object)
                if not isinstance(msg, dict):
                    raise ValueError
                return msg
        raise ValueError

    def run(
        self, *, account: str, url: str, selector: str, expected: str | None = None,
        fields: dict[str, str] | None = None, timeout_ms: int = 15000,
        stable_ms: int = 100, max_bytes: int = 4096,
    ) -> dict:
        """Read an exact selector or prepare a verified named draft. Never submit."""
        try:
            if (not _id(account) or not _text(selector, 2048) or not selector.strip()
                    or (expected is not None and not _text(expected, 8192))
                    or (fields is not None and not isinstance(fields, dict))
                    or (fields and not expected) or len(fields or {}) > 32
                    or any(not _id(k) or not _text(v, 8192) for k, v in (fields or {}).items())
                    or type(timeout_ms) is not int or not 1 <= timeout_ms <= 60000
                    or type(stable_ms) is not int or not 0 <= stable_ms <= 5000
                    or type(max_bytes) is not int or not 16 <= max_bytes <= 65536):
                raise ValueError
            draft = list((fields or {}).items())
            task = {
                "account": account, "url": _url(url, self._fixture), "selector": selector,
                "expected": expected, "fields": draft, "timeoutMs": timeout_ms,
                "stableMs": stable_ms, "maxBytes": max_bytes,
            }
        except ValueError:
            raise ValueError("Invalid native task") from None

        # A fork copies file descriptors and lock state. One process must own
        # both directions of this pipe to avoid consuming another job’s reply.
        if self._closed or self._pid != os.getpid():
            raise WebpilotError("CLOSED")
        start = time.monotonic()
        if not self._lock.acquire(timeout=timeout_ms / 1000):
            raise WebpilotError("TIMEOUT")
        try:
            if self._closed:
                raise WebpilotError("CLOSED")
            remaining_ms = timeout_ms - int((time.monotonic() - start) * 1000)
            if remaining_ms <= 0:
                raise WebpilotError("TIMEOUT")
            task["timeoutMs"] = remaining_ms
            self._next += 1
            task["id"] = self._next
            data = memoryview((json.dumps(task, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
            if len(data) > _MAX_INPUT:
                raise WebpilotError("TOO_LARGE")
            # The worker enforces the job deadline. Leave time for browser
            # creation and disposal before treating a silent pipe as uncertain.
            deadline = start + timeout_ms / 1000 + 9
            try:
                while data:
                    _wait(self._input, selectors.EVENT_WRITE, deadline)
                    count = os.write(self._input, data)
                    if not count:
                        raise EOFError
                    data = data[count:]
                return _receipt(self._read(deadline), self._next, len(draft), max_bytes,
                                exact=expected is not None)
            except WebpilotError:
                raise
            except Exception:
                self._stop()
                raise WebpilotError("UNCONFIRMED") from None
            except BaseException:
                # An interrupt after dispatch must retire the pipe too.
                self._stop()
                raise
        finally:
            self._lock.release()

    def _stop(self) -> None:
        if self._closed:
            return
        self._closed = True
        assert self._child.stdin is not None and self._child.stdout is not None
        self._child.stdin.close()
        self._child.stdout.close()
        try:
            self._child.wait(timeout=4)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(self._child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            self._child.wait(timeout=2)

    def close(self) -> None:
        """Request normal engine shutdown, then reap an unresponsive process group."""
        if self._pid != os.getpid():
            return
        with self._lock:
            self._stop()
