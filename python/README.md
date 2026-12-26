# Webpilot for Python

Run a browser workflow in one call and get a result for each step. Webpilot opens a fresh Chromium context for each job and closes it afterward. The Python client uses only the standard library.

**Requires Python 3.10+.** Existing clients use the [Webpilot HTTP service](https://github.com/luckysolanki902/webpilot/blob/main/docs/apps.md) on Node.js 22.13+ and the same `Webpilot` API. Version 5 adds a separate Unix client for a local Rust engine. The portable package includes both Python clients. Only the optional platform wheel bundles the engine. Both paths require Chromium.

## Try a verified draft with the 5.0 Rust engine

From the repository root, build the release binaries and install the local Python package in a virtual environment. Set `WP_CHROMIUM` to the absolute path of your trusted Chromium executable. The examples below use the checkout. A platform wheel can locate its bundled engine without `WP_NATIVE_ENGINE`.

```sh
npm run native:build
python -m pip install ./python
export WP_NATIVE_ENGINE="$PWD/native/target/release/webpilot-engine"
```

```python
import os
from webpilot.native import NativePool

with NativePool(
    chromium=os.environ["WP_CHROMIUM"],
    engine=os.getenv("WP_NATIVE_ENGINE"),
) as pool:
    result = pool.run(
        account="demo",
        url="https://www.selenium.dev/selenium/web/web-form.html",
        selector="h1",
        expected="Web form",
        fields={"my-text": "Test draft"},
    )
    print(result["checked"], result["processingMs"])
```

A pool keeps the engine and Chromium process alive. Each synchronous call uses a new isolated context. Calls on the same instance run in sequence. The account key is an opaque scheduling identifier. This client never accepts or returns cookie state. For connected accounts, use the durable backend below.

- Omit `fields` to read a unique CSS target. For a draft, `expected` must match the target text and every field name must be unique. Use a canonical HTTP(S) destination without redirects. Drafts do not submit forms, though sites may auto-save on input.
- Results contain `text`, `checked`, `truncated`, `queueMs`, `processingMs` and phase timings. The output budget defaults to 4,096 UTF-8 bytes. Set `timeout_ms` to a value from 1 to 60,000. The default is 15,000. The worker may require additional cleanup time.
- The client rejects stale or malformed receipts and never automatically replays an action. Reconcile an uncertain write before trying again. Keep the sandbox enabled and enforce egress policy outside the browser. Use the fixture-only sandbox switch exclusively for controlled, network-isolated test pages.
- For a local platform wheel, run `bash scripts/native-wheel.sh` after the native build. This stages a separate archive under `python/dist/native`, verifies the packaged executable and tests a clean installation. Use `WP_NATIVE_INTEGRATION=1` with `WP_CHROMIUM` to include the loopback browser test. A host-tagged Linux wheel still needs a compatible manylinux build and validation before public distribution.

## Durable jobs introduced in 4.0

Install this checkout with `python -m pip install ./python` from the repository root. Start the [separate trusted jobs API and worker](../docs/backend.md) with a fixed account token on port 8788. The example payload must match the plan function your server validates.

```python
import os
from webpilot import Webpilot

jobs = Webpilot(os.environ["WEBPILOT_TOKEN"], port=8788)
receipt = jobs.enqueue({"task": "read-dashboard"}, idempotency_key="read-2026-01")
status = jobs.get_job(receipt["id"])
print(status["status"])
# jobs.cancel_job(receipt["id"])
```

A queued job survives a disconnected caller. Reuse the same key for the same intent. Reconcile an `outcome_unknown` with the destination before attempting another write. The Python client carries no browser credentials beyond its loopback API credential. The following installation instructions describe the stable 3.1 synchronous service.

## Install

In your backend project, use a dedicated virtual environment. These examples use a POSIX shell.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install webpilot-cli-client==3.1.0

npm install webpilot-cli@3.1.0
npx wpilot install
```

## Run a workflow

Generate a tenant credential, allow one exact HTTPS host and start the service on loopback.

```sh
export WEBPILOT_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
export WEBPILOT_TENANTS="$(node -p 'JSON.stringify([{token:process.env.WEBPILOT_TOKEN,hosts:["example.org"],capacity:2}])')"
PORT=8787 ./node_modules/.bin/wpilot service &
service_pid=$!
unset WEBPILOT_TENANTS
```

Wait for `http://127.0.0.1:8787` to appear. Run this in the same shell so Python inherits the token.

```sh
python - <<'PY'
import os
from webpilot import Webpilot, WebpilotError

client = Webpilot(os.environ["WEBPILOT_TOKEN"], port=8787, timeout=35)
try:
    results = client.run([
        {"op": "navigate", "url": "https://example.org/", "budget": 60},
        {"op": "extract", "selector": "body", "limit": 1},
    ])
except WebpilotError as exc:
    print(exc.code, exc.completed)
    raise
print(results[-1]["text"])
PY
```

Stop the service when finished.

```sh
kill "$service_pid"
unset WEBPILOT_TOKEN
```

## Errors and limits

- Start with `navigate` and send up to 12 steps in a job. The service limits requests and individual step results to 64 KiB. See [supported operations](https://github.com/luckysolanki902/webpilot/blob/main/src/service.ts).
- A successful call returns a list of dictionaries with `status`, `text` and `durationMs`. `WebpilotError.code` reports service errors such as `BUSY` or `INVALID`. `completed` counts confirmed steps reported by the service.
- The timeout is a socket timeout in seconds. Connection failures can raise standard Python network exceptions. An `UNCONFIRMED` result or a broken connection can follow a successful write. Inspect the target before retrying. The client never retries automatically.
- Keep credentials in your backend. The client connects to `127.0.0.1` and does not follow redirects. Treat page text as untrusted input. Apply independent network controls and separate workers when handling untrusted tenants. Read the [deployment guide](https://github.com/luckysolanki902/webpilot/blob/main/deploy/README.md).

[Source](https://github.com/luckysolanki902/webpilot/tree/main/python) · [Security policy](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md) · [MIT license](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)
