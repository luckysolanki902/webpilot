"""Standard library client for the Webpilot loopback job API."""

import json
import math
import re
from http.client import HTTPConnection

__all__ = ["Webpilot", "WebpilotError"]

_MAX_RESPONSE = 1 << 20
_SERVICE_ERRORS = frozenset({
    "INVALID", "FAILED", "UNCONFIRMED", "BUSY", "CLOSED", "CANCELLED",
    "UNAUTHORIZED", "NOT_FOUND", "JSON_REQUIRED", "TOO_LARGE", "CONFLICT",
})


class WebpilotError(Exception):
    """Service error with the number of reported completed steps."""

    def __init__(self, code: str, completed: int = 0) -> None:
        super().__init__(code)
        self.code = code
        self.completed = completed


_JOB_ID = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
_JOB_STATES = frozenset({
    "queued", "running", "succeeded", "failed", "cancelled", "expired", "outcome_unknown",
})
_JOB_FIELDS = frozenset({
    "id", "status", "createdAt", "deadline", "startedAt", "finishedAt",
    "resolvedAt", "code", "result", "resultOmitted",
})


def _response(status: int, payload: bytes, count: int, expected: int) -> dict:
    """Treat a bad response as uncertain without echoing page text or credentials."""
    if len(payload) > _MAX_RESPONSE:
        raise WebpilotError("UNCONFIRMED")
    try:
        data = json.loads(payload)
    except (ValueError, RecursionError):
        raise WebpilotError("UNCONFIRMED") from None
    if not isinstance(data, dict):
        raise WebpilotError("UNCONFIRMED")
    if status != expected:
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
    return data


def _decode(status: int, payload: bytes, count: int) -> list[dict]:
    data = _response(status, payload, count, 200)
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
        status, data = self._request("POST", "/v1/run", {"steps": steps})
        return _decode(status, data, len(steps))

    def _request(self, method: str, route: str, data: dict | None = None) -> tuple[int, bytes]:
        body = None
        if data is not None:
            body = json.dumps(
                data, allow_nan=False, ensure_ascii=False, separators=(",", ":")
            ).encode("utf-8")
            if len(body) > 65536:
                raise WebpilotError("TOO_LARGE")
        conn = HTTPConnection("127.0.0.1", self.port, timeout=self.timeout)
        try:
            conn.request(
                method,
                route,
                body,
                {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + self._token,
                },
            )
            response = conn.getresponse()
            return response.status, response.read(_MAX_RESPONSE + 1)
        finally:
            conn.close()

    def enqueue(
        self, payload: object, *, idempotency_key: str, deadline_ms: int | None = None
    ) -> dict:
        """Persist a job on serveJobs (default port 8788). Reuse the same key on retry."""
        if not isinstance(idempotency_key, str) or not re.fullmatch(
            r"[a-zA-Z0-9_.:-]{1,256}", idempotency_key
        ):
            raise ValueError("Invalid idempotency key")
        body = {"payload": payload, "idempotencyKey": idempotency_key}
        if deadline_ms is not None:
            if type(deadline_ms) is not int or not 1 <= deadline_ms <= 604800000:
                raise ValueError("Invalid job deadline")
            body["deadlineMs"] = deadline_ms
        return self._job("POST", data=body)

    def get_job(self, job_id: str) -> dict:
        """Read the latest receipt, with no automatic retries or waiting."""
        return self._job("GET", job_id)

    def cancel_job(self, job_id: str) -> dict:
        """Request cancellation. Check the returned status for an uncertain outcome."""
        return self._job("DELETE", job_id)

    def _job(self, method: str, job_id: str = "", data: dict | None = None) -> dict:
        if method != "POST" and (
            not isinstance(job_id, str) or not _JOB_ID.fullmatch(job_id)
        ):
            raise ValueError("Invalid job ID")
        status, raw = self._request(method, "/jobs" + ("/" + job_id if job_id else ""), data)
        job = _response(status, raw, 0, 202 if method == "POST" else 200)
        if (
            not job.keys() <= _JOB_FIELDS
            or not isinstance(job.get("id"), str)
            or not _JOB_ID.fullmatch(job["id"])
            or (job_id and job["id"] != job_id)
            or not isinstance(job.get("status"), str)
            or job["status"] not in _JOB_STATES
            or type(job.get("createdAt")) is not int
            or type(job.get("deadline")) is not int
            or job["createdAt"] < 0
            or job["deadline"] <= job["createdAt"]
            or any(
                k in job and type(job[k]) is not int
                for k in ("startedAt", "finishedAt", "resolvedAt")
            )
            or ("code" in job and (
                not isinstance(job["code"], str)
                or job["code"] not in _SERVICE_ERRORS | {"NEEDS_LOGIN", "WRONG_ACCOUNT", "TIMEOUT", "EXPIRED"}
            ))
            or ("resultOmitted" in job and job["resultOmitted"] is not True)
            or ("result" in job and "resultOmitted" in job)
        ):
            raise WebpilotError("UNCONFIRMED")
        return job
