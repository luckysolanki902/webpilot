"""CLI launch latency from Python subprocess, compared on one warm session.
The Node execFile runner in cli5.mjs is a separate observation."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
from statistics import median
from time import perf_counter_ns
import json
import os
import secrets
import shutil
import subprocess

class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<main>Webpilot timing check</main>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", 0), Fixture)
    Thread(target=server.serve_forever, daemon=True).start()
    legacy = Path(os.environ.get("WEBPILOT40", "../b5-baseline")) / "dist/index.js"
    native = os.environ.get("WEBPILOT_CLI", "native/target/release/webpilot")
    clients = {"node4": [shutil.which("node"), str(legacy)], "rust5": [native]}
    session = ["--agent", "--session", "cli" + secrets.token_hex(5)]
    report = {"caller": "Python subprocess.run", "session": "5.0.0", "operation": "extract",
              "rows": [], "summary": {}}

    def call(client, *args):
        raw = subprocess.run(clients[client] + session + list(args), stdout=subprocess.PIPE,
                             check=True, timeout=20)
        result = json.loads(raw.stdout)
        if result["status"] != "ok":
            raise ValueError("CLI read failed")
        return result["text"]

    try:
        for name, version in [("node4", "4.0.0"), ("rust5", "5.0.0")]:
            if subprocess.check_output(clients[name]+["--version"]).decode().strip() != version:
                raise ValueError("Unexpected CLI version")
        call("rust5", "open", "http://127.0.0.1:%s/" % server.server_port)
        for pair in range(-4, 80):
            for client in (list(clients) if pair % 2 == 0 else list(reversed(clients))):
                start = perf_counter_ns()
                if call(client, "extract") != "Webpilot timing check":
                    raise ValueError("Unexpected CLI result")
                ms = (perf_counter_ns() - start) / 1e6
                if pair >= 0:
                    report["rows"].append({"client":client, "pair":pair, "ms":round(ms,3)})
        for client in clients:
            samples = sorted(x["ms"] for x in report["rows"] if x["client"] == client)
            report["summary"][client] = {"n": len(samples), "p50":median(samples), "p95":samples[75]}
        print(report["summary"])
        Path(os.environ.get("RESULTS","bench/cli5-python.json")).write_text(json.dumps(report)+"\n")
    finally:
        server.shutdown()
        server.server_close()
        call("rust5", "close")
