"""Standard library client for the Webpilot loopback job API."""

import json
import math
import re
from http.client import HTTPConnection

__all__ = ["Webpilot", "WebpilotError"]

_MAX_RESPONSE = 1 << 20
_SERVICE_ERRORS = frozenset({
    "INVALID", "FAILED", "UNCONFIRMED", "BUSY", "CLOSED", "CANCELLED",
    "UNAUTHORIZED", "NOT_FOUND", "JSON_REQUIRED", "TOO_LARGE",
})


class WebpilotError(Exception):
    """Service error with the number of reported completed steps."""

    def __init__(self, code: str, completed: int = 0) -> None:
        super().__init__(code)
        self.code = code
        self.completed = completed


def _decode(status: int, payload: bytes, count: int) -> list[dict]:
    """Treat a bad response as uncertain without echoing page text or credentials."""
    if len(payload) > _MAX_RESPONSE:
        raise WebpilotError("UNCONFIRMED")
    try:
        data = json.loads(payload)
    except (ValueError, RecursionError):
        raise WebpilotError("UNCONFIRMED") from None
    if not isinstance(data, dict):
        raise WebpilotError("UNCONFIRMED")
    if status != 200:
        code = data.get("error")
        completed = data.get("completed", 0)
        if (
            isinstance(code, str)
            and code in _SERVICE_ERRORS
            and type(completed) is int
            and 0 <= completed <= count
        ):
            raise WebpilotError(code, completed)
        raise WebpilotError("UNCONFIRMED")
    results = data.get("results")
    if (
        not isinstance(results, list)
        or len(results) != count
        or any(
            not isinstance(result, dict)
            or result.get("status") not in ("ok", "verified")
            or not isinstance(result.get("text"), str)
            for result in results
        )
    ):
        raise WebpilotError("UNCONFIRMED")
    return results


class Webpilot:
    """Submit isolated jobs to a local Webpilot service on 127.0.0.1."""

    def __init__(self, token: str, port: int = 8787, timeout: float = 35) -> None:
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", token):
            raise ValueError("Invalid Webpilot token")
        if (
            type(port) is not int
            or not 0 < port < 65536
            or type(timeout) not in (int, float)
            or not math.isfinite(timeout)
            or timeout <= 0
        ):
            raise ValueError("Invalid connection settings")
        self._token = token
        self.port = port
        self.timeout = timeout

    def run(self, steps: list[dict]) -> list[dict]:
        """Run one isolated job. Never automatically retry an uncertain outcome."""
        body = json.dumps(
            {"steps": steps}, allow_nan=False, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
        if len(body) > 65536:
            raise WebpilotError("TOO_LARGE")
        conn = HTTPConnection("127.0.0.1", self.port, timeout=self.timeout)
        try:
            conn.request(
                "POST",
                "/v1/run",
                body,
                {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + self._token,
                },
            )
            response = conn.getresponse()
            return _decode(response.status, response.read(_MAX_RESPONSE + 1), len(steps))
        finally:
            conn.close()
