"""Contract tests use isolated fake engines unless explicitly opted in."""

import json
import os
from pathlib import Path
import shlex
import sys
import tempfile
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from unittest.mock import patch

from webpilot import WebpilotError
from webpilot.native import NativePool, _receipt, _wait

JOB = {"account": "test", "selector": "h1", "url": "https://example.org"}
RESULT = {
    "text": "Webpilot 🚀", "truncated": False, "checked": 0,
    "queueMs": 1, "processingMs": 10, "acquireMs": 1,
    "openMs": 5, "readMs": 3, "fillMs": 1,
}


class NativeResponseTests(unittest.TestCase):
    def test_incomplete_results_are_never_accepted(self):
        for changes in (
            {"cookies": ["secret"]}, {"queueMs": True}, {"fillMs": -1},
            {"readMs": float("inf")}, {"checked": 2}, {"checked": True},
            {"text": ""}, {"text": "🚀" * 6}, {"truncated": 0}, {"openMs": None},
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                _receipt({"id": 1, "result": {**RESULT, **changes}}, 1, 0, 16)
        with self.assertRaises(ValueError):
            _receipt({"id": 1, "result": {**RESULT, "checked": 1, "truncated": True}}, 1, 1, 16)

    def test_expired_deadline_never_reads(self):
        with self.assertRaises(TimeoutError):
            _wait(-1, 1, time.monotonic() - 0.001)


@unittest.skipUnless(os.name == "posix", "requires Unix pipes")
class NativePoolTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.engine = self.folder / "fake"
        self.engine.write_text(
            "#!/bin/sh\nexec " + shlex.quote(sys.executable) + " -I "
            + shlex.quote(str(self.folder / "fake.py")) + ' "$@"\n'
        )
        self.engine.chmod(0o700)

    def pool(self, body="", greeting=None, fixture=False):
        welcome = greeting or {"ready": True, "version": "5.0.0"}
        (self.folder / "fake.py").write_text(
            "import os, json, sys\n"
            "assert 'WEBPILOT_TOKEN' not in os.environ\n"
            "assert len(sys.argv) == 4 and sys.argv[2] == '1'\n"
            f"assert sys.argv[3] == {('fixture-no-sandbox' if fixture else 'sandbox')!r}\n"
            f"print(json.dumps({welcome!r}), flush=True)\n"
            f"result = {RESULT!r}\n"
            "def ok(row):\n"
            "    print(json.dumps({'id': row['id'], 'result': result}), flush=True)\n"
            + body
        )
        with patch.dict(os.environ, {"WEBPILOT_TOKEN": "private"}):
            pool = NativePool(self.engine, engine=self.engine, fixture_no_sandbox=fixture)
        self.addCleanup(pool.close)
        return pool

    def test_sequential_calls_reuse_one_engine_and_preserve_field_order(self):
        with self.pool(
            "first = json.loads(input())\n"
            "assert first['url'] == 'https://example.org/' and first['fields'] == []\n"
            "assert 0 < first['timeoutMs'] <= 15000 and first['maxBytes'] == 4096\n"
            "ok(first)\n"
            "second = json.loads(input())\n"
            "assert second['id'] != first['id'] and 'cookies' not in second\n"
            "assert second['fields'] == [['last', '🪷'], ['first', 'Ada']]\n"
            "assert second['stableMs'] == 0 and 0 < second['timeoutMs'] <= 300\n"
            "result['checked'] = 2\n"
            "ok(second)\n"
        ) as pool:
            self.assertEqual(pool.run(**JOB), RESULT)
            reply = pool.run(**JOB, expected="Webpilot 🚀", fields={"last": "🪷", "first": "Ada"},
                             stable_ms=0, timeout_ms=300)
            self.assertEqual(reply["checked"], 2)
        pool.close()
        with self.assertRaisesRegex(WebpilotError, "^CLOSED$"):
            pool.run(**JOB)

    def test_invalid_tasks_rejected_before_writing(self):
        with self.pool("ok(json.loads(input()))\n") as pool:
            for bad in (
                {"url": "file:///tmp/other"}, {"url": "http://user:private@host/"},
                {"url": "http://a b/"}, {"url": "http://host:90000/"},
                {"account": "u/2"}, {"account": None}, {"selector": " "},
                {"timeout_ms": 0}, {"stable_ms": True}, {"max_bytes": 65537},
                {"expected": ""}, {"fields": []}, {"fields": {"key": "missing expected"}},
                {"expected": "ok", "fields": {"bad name": "Ada"}},
                {"expected": "ok", "fields": {"key": "a\0b"}},
                {"expected": "ok", "fields": {"key": "Ω" * 5000}},
                {"expected": "ok", "fields": {str(i): "x" for i in range(33)}},
            ):
                with self.subTest(bad=list(bad)), self.assertRaisesRegex(ValueError, "^Invalid native task$"):
                    pool.run(**{**JOB, **bad})
            with self.assertRaisesRegex(WebpilotError, "^TOO_LARGE$"):
                pool.run(**JOB, expected="ok", fields={str(i): "x"*8192 for i in range(20)})
            self.assertEqual(pool.run(**JOB), RESULT)

    def test_queued_timeout_does_not_dispatch_or_consume_an_id(self):
        with self.pool("row = json.loads(input())\nassert row['id'] == 1\nok(row)\n") as pool:
            with pool._lock:
                with self.assertRaisesRegex(WebpilotError, "^TIMEOUT$"):
                    pool.run(**JOB, timeout_ms=5)
            self.assertEqual(pool.run(**JOB), RESULT)

    def test_inherited_clients_cannot_consume_or_close_parent_requests(self):
        with self.pool("ok(json.loads(input()))\n") as pool:
            with patch("os.getpid", return_value=-1):
                with self.assertRaisesRegex(WebpilotError, "^CLOSED$"):
                    pool.run(**JOB)
                pool.close()
            self.assertEqual(pool.run(**JOB), RESULT)

    def test_interrupted_read_retires_the_pipe(self):
        with self.pool("input()\n") as pool:
            with patch.object(pool, "_read", side_effect=KeyboardInterrupt):
                with self.assertRaises(KeyboardInterrupt):
                    pool.run(**JOB)
            with self.assertRaisesRegex(WebpilotError, "^CLOSED$"):
                pool.run(**JOB)

    def test_truncated_identity_receipt_is_uncertain(self):
        with self.pool("result['truncated'] = True\nok(json.loads(input()))\n") as pool:
            with self.assertRaisesRegex(WebpilotError, "^UNCONFIRMED$"):
                pool.run(**JOB, expected=RESULT["text"])

    def test_duplicate_fields_do_not_override_the_original_status(self):
        body = """input()
print('{"id":2,"id":1,"result":' + json.dumps(result) + '}')
"""
        with self.pool(body) as pool:
            with self.assertRaisesRegex(WebpilotError, "^UNCONFIRMED$"):
                pool.run(**JOB)

    def test_preserves_known_errors_and_recovers(self):
        with self.pool(
            "row = json.loads(input())\n"
            "print(json.dumps({'id': row['id'], 'error':'TIMEOUT'}), flush=True)\n"
            "ok(json.loads(input()))\n"
        ) as pool:
            with self.assertRaisesRegex(WebpilotError, "^TIMEOUT$"):
                pool.run(**JOB)
            self.assertEqual(pool.run(**JOB), RESULT)

    def test_disconnected_or_malformed_replies_fail_closed_without_replay(self):
        for body in (
            "sys.exit(0)", "print('not JSON')", "print('x' * 524289)",
            "print(json.dumps({'id':1,'error':'sensitive detail'}))",
            "print(json.dumps({'id':1,'result':result,'cookies':['private']}))",
            "print(json.dumps({'id':True,'result':result}))",
            "print(json.dumps({'id':2,'result':result}))",
        ):
            with self.subTest(body=body), self.pool("input()\n" + body + "\n") as pool:
                with self.assertRaisesRegex(WebpilotError, "^UNCONFIRMED$"):
                    pool.run(**JOB)
                with self.assertRaisesRegex(WebpilotError, "^CLOSED$"):
                    pool.run(**JOB)

    def test_rejects_bad_welcome_or_engine(self):
        with self.assertRaisesRegex(WebpilotError, "^UNAVAILABLE$"):
            self.pool(greeting={"version": "4.0.0", "ready": True})
        with self.assertRaisesRegex(WebpilotError, "^UNAVAILABLE$"):
            self.pool(greeting={"version": "5.0.0", "ready": True, "error": "bad"})
        with self.assertRaisesRegex(WebpilotError, "^UNAVAILABLE$"):
            NativePool(self.engine, engine=self.folder / "missing")
        with self.assertRaises(ValueError):
            NativePool("relative", engine=self.engine)
        with self.assertRaises(ValueError):
            NativePool(self.engine, engine=self.engine, fixture_no_sandbox=1)

    def test_fixture_flag_accepts_only_explicit_ipv4_loopback_port(self):
        with self.pool("ok(json.loads(input()))\n", fixture=True) as pool:
            for url in ("http://localhost:80/", "http://127.0.0.1/", "https://example.org/",
                        "http://example.org:81/", "http://127.0.0.1@remote.example:8080/"):
                with self.assertRaises(ValueError):
                    pool.run(**{**JOB, "url": url})
            self.assertEqual(pool.run(**{**JOB, "url": "http://127.0.0.1:8080/"}), RESULT)


@unittest.skipUnless(os.getenv("WP_NATIVE_INTEGRATION") == "1", "explicit Chromium test")
class NativeIntegrationTests(unittest.TestCase):
    def test_read_verified_draft_and_wrong_account(self):
        class Fixture(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.end_headers()
                self.wfile.write(b'<h1>Account A</h1><form><input name="last"><input name="first"></form>')

            def log_message(self, *args):
                pass

        server = HTTPServer(("127.0.0.1", 0), Fixture)
        self.addCleanup(server.server_close)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        with NativePool(os.environ["WP_CHROMIUM"], engine=os.getenv("WP_NATIVE_ENGINE"),
                        fixture_no_sandbox=os.getenv("WP_NATIVE_TEST_NO_SANDBOX") == "1") as pool:
            task = {**JOB, "url": f"http://127.0.0.1:{server.server_port}/"}
            self.assertEqual(pool.run(**task)["text"], "Account A")
            draft = pool.run(**task, expected="Account A", fields={"last": "Lovelace", "first": "Ada"})
            self.assertEqual(draft["checked"], 2)
            self.assertNotIn("cookies", draft)
            with self.assertRaisesRegex(WebpilotError, "^UNCONFIRMED$"):
                pool.run(**task, expected="Account B", fields={"last": "wrong"})
