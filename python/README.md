# Webpilot for Python

## [Documentation](https://webpilot.luckysolanki.com/python/) · [Quickstart](https://webpilot.luckysolanki.com/#install-webpilot) · [API reference](https://webpilot.luckysolanki.com/api/) · [Examples](https://webpilot.luckysolanki.com/examples/)

**Run a browser workflow from Python and get a verified result for each step.**

Use the client to extract a page title, prepare a form or follow a queued job after the caller disconnects. Webpilot 5 keeps the existing service API and adds a direct client for the optional Rust worker.

[Source](https://github.com/luckysolanki902/webpilot) · [Service guide](https://github.com/luckysolanki902/webpilot/blob/main/docs/apps.md) · [Durable jobs](https://github.com/luckysolanki902/webpilot/blob/main/docs/backend.md) · [Security](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md)

## Choose how to run Chromium

| For | Use | Requirements |
|---|---|---|
| A short sequence of browser steps | `Webpilot.run` | Local Node.js service |
| Many connected accounts, queueing and cancellation | `Webpilot.enqueue` | A configured jobs API and worker |
| A known page and a verified read or draft | `webpilot.native.NativePool` | Local Rust engine and Chromium on macOS or Linux |

The Python package requires Python 3.10+ and uses the standard library. The portable wheel includes both clients. You supply the browser and either the service or the Rust executable.

## Install

```sh
python -m pip install 'webpilot-cli-client>=5.3,<6'
```

## How the browser engine performed

In two four-job bursts repeated six times each, Webpilot 5.2 took **1,331 ms and 1,302 ms** per user at the median. Webpilot 5.0.1 took 1,353 ms and 1,374 ms. Direct Playwright took 1,305 ms and 1,378 ms. Each client had two browser slots. All 168 queued attempts passed, including the cold bursts.

These are Node engine measurements. Budget separately for Python transport, account restoration, inference and your own queue. The Python service and Rust worker keep their existing Chromium interfaces. Use the [Node SDK](https://github.com/luckysolanki902/webpilot/blob/main/docs/browser52.md) for cross-browser testing, file pickers, traces and direct Playwright access.

[Read the 5.2 comparison, including p95, memory and output tokens](https://github.com/luckysolanki902/webpilot/blob/main/docs/measurements52.md)

## Earlier Webpilot 5.0 comparisons

Webpilot 5 used **54 median reply tokens** for a navigation task, compared with **235 for Playwright MCP**. On both machines, Webpilot had the lowest median navigation time and Agent Browser had the lowest median form time.

| Agent client | Navigation, macOS / Linux | Navigation reply tokens, macOS / Linux | Form, macOS / Linux |
|---|---:|---:|---:|
| **Webpilot 5 MCP** | **866 / 187.5 ms** | **54 / 54** | 754 / 257.5 ms |
| Playwright MCP | 1,381.5 / 755 ms | 235 / 235 | 844.5 / 627.5 ms |
| Playwright CLI | 2,085 / 1,344.5 ms | 233 / 215.5 | 3,630 / 1,997 ms |
| Agent Browser | 1,107.5 / 205 ms | 1,896 / 1,896 | **476.5 / 201.5 ms** |

All 192 scripted tasks passed. The trials measured agent clients in warm Chromium sessions. Webpilot requested a focused view of a named link. Reply counts include the text consumed by the script and exclude model inputs. Python service calls add transport overhead.

In a separate Node.js test, filling and checking a form on an open page took a median **15.07 ms with Webpilot**, 33.92 ms with Playwright and 101.84 ms with Puppeteer. Webpilot used a single batch with `stableMs: 0`. Playwright led on full navigation. All 144 checks passed.

[Compare the clients and SDKs](https://github.com/luckysolanki902/webpilot#browser-automation-benchmarks) · [Methods and raw results](https://github.com/luckysolanki902/webpilot/tree/main/bench)

## Run a workflow

On a machine with Node.js 22.13+ or 24, install Webpilot and the matching headless Chromium build. The service requires a provisioned browser even though the local CLI can download it on first use. These commands start a loopback service with a randomly generated token and allow one HTTPS host. Use a POSIX shell and keep it open for the Python command.

```sh
npm install webpilot-cli@5
npx wpilot install
export WEBPILOT_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
export WEBPILOT_TENANTS="$(node -p 'JSON.stringify([{token:process.env.WEBPILOT_TOKEN,hosts:["example.org"],capacity:2}])')"
PORT=8787 ./node_modules/.bin/wpilot service &
service_pid=$!
unset WEBPILOT_TENANTS
```

Once the service is listening, run the following script in the same environment.

```python
import os
from webpilot import Webpilot, WebpilotError

client = Webpilot(os.environ["WEBPILOT_TOKEN"], port=8787, timeout=35)
try:
    result = client.run([
        {"op": "navigate", "url": "https://example.org/", "budget": 60},
        {"op": "extract", "selector": "title", "limit": 1},
    ])
    print(result[-1]["text"])  # Example Domain
except WebpilotError as exc:
    print(exc.code, exc.completed)
    raise
```

The service creates a fresh browser context for each workflow. Begin with a navigation and send up to 12 steps. A successful call returns dictionaries containing status, text and duration. If the service loses confirmation of an edit, check the destination before trying again.

Stop the local service when you finish.

```sh
kill "$service_pid"
unset WEBPILOT_TOKEN
```

## Queue a job for a connected account

Your app chooses the account, validates the requested operation and stores the credentials on the worker. Use a separate token issued by your [jobs API](https://github.com/luckysolanki902/webpilot/blob/main/docs/backend.md). This example assumes that your server accepts a `read-dashboard` task.

```python
import os
from webpilot import Webpilot

jobs = Webpilot(os.environ["JOBS_TOKEN"], port=8788)
receipt = jobs.enqueue(
    {"task": "read-dashboard"},
    idempotency_key="dashboard-refresh-001",
)
print(jobs.get_job(receipt["id"])["status"])
```

Save the job ID to check again later. Reuse the key only for the same intent. To request cancellation, call `jobs.cancel_job(receipt["id"])`. An `outcome_unknown` job requires reconciliation before further writes for that account.

## Use the Rust engine directly

For a known URL and CSS target you can run a local worker without starting the Node service. Install Rust 1.87+ with Cargo. From the directory where you installed the npm package, run the build once. Set `WP_CHROMIUM` to the absolute path of a trusted Chromium executable.

```sh
npm explore webpilot-cli -- npm run native:build
export WP_NATIVE_ENGINE="$PWD/node_modules/webpilot-cli/native/target/release/webpilot-engine"
```

```python
import os
from webpilot.native import NativePool

with NativePool(
    os.environ["WP_CHROMIUM"],
    engine=os.environ["WP_NATIVE_ENGINE"],
) as pool:
    receipt = pool.run(
        account="demo",
        url="https://www.selenium.dev/selenium/web/web-form.html",
        selector="h1",
        expected="Web form",
        fields={"my-text": "Draft from Python"},
    )
    print(receipt["checked"], receipt["processingMs"])
```

The worker checks the destination and reads back the edited value. It leaves the form unsubmitted. A site may autosave on input. Calls on one Python pool run in sequence and share a browser process. Each gets a fresh context. The account key is a scheduling label. Use the jobs API for stored logins.

Keep Chromium sandboxed, restrict outbound access and treat website content as untrusted input. [Read the native worker guide](https://github.com/luckysolanki902/webpilot/blob/main/docs/native5.md).

[Contributing](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)
