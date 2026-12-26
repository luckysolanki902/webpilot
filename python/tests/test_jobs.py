"""Exercise the durable contract without a network."""

import json
import unittest
from unittest.mock import patch

from webpilot import Webpilot, WebpilotError

TOKEN = "t" * 32
ID = "08eb77e3-d4a0-4c74-88f5-1ba9fda8c69a"
JOB = {"id": ID, "status": "queued", "createdAt": 42, "deadline": 100}


class JobTests(unittest.TestCase):
    def setUp(self):
        patcher = patch("webpilot.HTTPConnection", autospec=True)
        self.factory = patcher.start()
        self.addCleanup(patcher.stop)
        self.conn = self.factory.return_value
        self.response = self.conn.getresponse.return_value
        self.client = Webpilot(TOKEN, port=8788)

    def test_enqueue(self):
        self.response.status = 202
        self.response.read.return_value = json.dumps(JOB).encode()
        self.assertEqual(
            self.client.enqueue({"text": "Ω"}, idempotency_key="ref:1", deadline_ms=50),
            JOB,
        )
        self.factory.assert_called_once_with("127.0.0.1", 8788, timeout=35)
        method, route, data, headers = self.conn.request.call_args.args
        self.assertEqual((method, route), ("POST", "/jobs"))
        self.assertEqual(json.loads(data), {
            "idempotencyKey": "ref:1", "deadlineMs": 50, "payload": {"text": "Ω"},
        })
        self.assertEqual(headers["Authorization"], "Bearer " + TOKEN)
        self.response.read.assert_called_once_with(1048577)
        self.conn.close.assert_called_once()

    def test_receipts(self):
        self.response.status = 200
        for method, operation, updates in [
            ("GET", self.client.get_job, {"status": "succeeded", "result": {"ok": True}}),
            ("GET", self.client.get_job, {"status": "succeeded", "resultOmitted": True}),
            ("GET", self.client.get_job, {"status": "failed", "code": "UNCONFIRMED"}),
            ("DELETE", self.client.cancel_job, {"status": "cancelled"}),
            ("DELETE", self.client.cancel_job, {"status": "outcome_unknown"}),
        ]:
            job = {**JOB, **updates}
            self.response.read.return_value = json.dumps(job).encode()
            self.assertEqual(operation(ID), job)
            self.assertEqual(self.conn.request.call_args.args[:3], (method, "/jobs/" + ID, None))

    def test_invalid_requests_never_leave_client(self):
        for key in [123, "", "a" * 257, "\r\n"]:
            with self.assertRaises(ValueError):
                self.client.enqueue({}, idempotency_key=key)
        for duration in [0, 1.1, True, 604800001]:
            with self.assertRaises(ValueError):
                self.client.enqueue({}, idempotency_key="ok", deadline_ms=duration)
        for job_id in [None, "bad", ID + "/more", ID + "\r\n"]:
            with self.assertRaises(ValueError):
                self.client.get_job(job_id)
            with self.assertRaises(ValueError):
                self.client.cancel_job(job_id)
        with self.assertRaisesRegex(WebpilotError, "TOO_LARGE"):
            self.client.enqueue("x" * 65536, idempotency_key="ok")
        self.factory.assert_not_called()

    def test_malformed_receipts_are_uncertain(self):
        for update in [
            {"status": "missing"}, {"status": []}, {"status": 0}, {"deadline": True},
            {"id": ID[:-1] + "1"}, {"id": 42}, {"lease": "private"}, {"createdAt": -1},
            {"code": TOKEN}, {"resultOmitted": False}, {"finishedAt": None},
        ]:
            self.response.status = 200
            self.response.read.return_value = json.dumps({**JOB, **update}).encode()
            with self.assertRaisesRegex(WebpilotError, "^UNCONFIRMED$"):
                self.client.get_job(ID)

    def test_conflict_and_interruption_do_not_replay(self):
        self.response.status = 409
        self.response.read.return_value = b'{"error":"CONFLICT"}'
        with self.assertRaisesRegex(WebpilotError, "^CONFLICT$"):
            self.client.enqueue({}, idempotency_key="duplicate")
        self.conn.request.assert_called_once()
        self.conn.reset_mock()
        self.conn.getresponse.side_effect = ConnectionResetError
        with self.assertRaises(ConnectionResetError):
            self.client.cancel_job(ID)
        self.conn.request.assert_called_once()
        self.conn.close.assert_called_once()
