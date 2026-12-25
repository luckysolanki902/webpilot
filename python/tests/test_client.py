"""Exercise the installed client with an in-memory transport."""

import json
import unittest
from unittest.mock import patch

from webpilot import Webpilot, WebpilotError

TOKEN = "t" * 32
STEPS = [{"op": "navigate", "url": "https://example.org/λ"}]


class ClientTests(unittest.TestCase):
    def setUp(self):
        patcher = patch("webpilot.HTTPConnection", autospec=True)
        self.factory = patcher.start()
        self.addCleanup(patcher.stop)
        self.conn = self.factory.return_value
        self.response = self.conn.getresponse.return_value
        self.client = Webpilot(TOKEN)

    def test_unicode_job(self):
        results = [{"status": "ok", "text": "λ", "durationMs": 1.0}]
        self.response.status = 200
        self.response.read.return_value = json.dumps({"results": results}).encode()
        self.assertEqual(self.client.run(STEPS), results)
        self.factory.assert_called_once_with("127.0.0.1", 8787, timeout=35)
        method, path, body, headers = self.conn.request.call_args.args
        self.assertEqual((method, path), ("POST", "/v1/run"))
        self.assertEqual(json.loads(body), {"steps": STEPS})
        self.assertEqual(headers, {
            "Authorization": "Bearer " + TOKEN, "Content-Type": "application/json",
        })
        self.response.read.assert_called_once_with(1048577)
        self.conn.close.assert_called_once()

    def test_validation_no_network(self):
        for token in ["", "a" * 31, "a" * 129, TOKEN + "\r\n", None]:
            with self.subTest(token=token), self.assertRaises(ValueError):
                Webpilot(token)
        for port in [False, 0, 65536, 8787.0]:
            with self.subTest(port=port), self.assertRaises(ValueError):
                Webpilot(TOKEN, port)
        for timeout in [float("inf"), float("nan"), True, -1, 0]:
            with self.subTest(timeout=timeout), self.assertRaises(ValueError):
                Webpilot(TOKEN, timeout=timeout)
        with self.assertRaises(ValueError):
            self.client.run([{"timeout": float("nan")}])
        with self.assertRaisesRegex(WebpilotError, "TOO_LARGE"):
            self.client.run([{"text": "λ" * 32768}])
        self.factory.assert_not_called()

    def test_service_errors(self):
        for status, code, completed in [
            (400, "INVALID", 0),
            (401, "UNAUTHORIZED", 0),
            (429, "BUSY", 0),
            (504, "UNCONFIRMED", 1),
        ]:
            with self.subTest(status=status):
                self.response.status = status
                data = {"error": code}
                if completed:
                    data["completed"] = completed
                self.response.read.return_value = json.dumps(data).encode()
                with self.assertRaises(WebpilotError) as exc:
                    self.client.run(STEPS * 2)
                self.assertEqual((exc.exception.code, exc.exception.completed), (code, completed))

    def test_bad_replies_fail_closed(self):
        for status, payload in [
            (302, b""),
            (200, b"[]"),
            (200, b"null"),
            (200, b'{"results":[]}'),
            (200, b'{"results":[{"status":"failed","text":""}]}'),
            (200, b'{"results":[{"status":"ok","text":""}]}' + b" " * 1048576),
            (500, b'{"error": "BUSY", "completed": -1}'),
            (500, b'{"error": "BUSY", "completed": true}'),
            (500, b'{"error": "BUSY", "completed": 2}'),
            (500, json.dumps({"error": TOKEN}).encode()),
        ]:
            with self.subTest(status=status, length=len(payload)):
                self.conn.reset_mock()
                self.response.status = status
                self.response.read.return_value = payload
                with self.assertRaises(WebpilotError) as exc:
                    self.client.run(STEPS)
                self.assertEqual(str(exc.exception), "UNCONFIRMED")
                self.conn.request.assert_called_once()
                self.conn.close.assert_called_once()

    def test_disconnect_no_replay(self):
        self.conn.getresponse.side_effect = ConnectionResetError
        with self.assertRaises(ConnectionResetError):
            self.client.run(STEPS)
        self.conn.request.assert_called_once()
        self.conn.close.assert_called_once()
