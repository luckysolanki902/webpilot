"""Standard library client for the Webpilot loopback job API."""
import json
from http.client import HTTPConnection


class WebpilotError(Exception):
    def __init__(self, code, completed=0):
        super().__init__(code)
        self.code = code
        self.completed = completed


class Webpilot:
    def __init__(self, token: str, port: int = 8787, timeout: float = 35):
        if not isinstance(port, int) or not 0 < port < 65536 or timeout <= 0:
            raise ValueError("Invalid connection settings")
        self._token = token
        self.port = port
        self.timeout = timeout

    def run(self, steps: list[dict]) -> list[dict]:
        """Run one isolated job. Never automatically retry an uncertain outcome."""
        conn = HTTPConnection("127.0.0.1", self.port, timeout=self.timeout)
        try:
            conn.request("POST", "/v1/run", json.dumps({"steps": steps}, allow_nan=False),
                         {"Content-Type": "application/json", "Authorization": "Bearer " + self._token})
            response = conn.getresponse()
            data = json.loads(response.read(1048576))
            if response.status != 200:
                raise WebpilotError(data.get("error", "FAILED"), data.get("completed", 0))
            return data["results"]
        finally:
            conn.close()
