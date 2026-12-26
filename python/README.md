# Webpilot for Python

## [Documentation](https://webpilot.luckysolanki.com/python/) · [Quickstart](https://webpilot.luckysolanki.com/#install-webpilot) · [API reference](https://webpilot.luckysolanki.com/api/) · [Examples](https://webpilot.luckysolanki.com/examples/)

**Run a browser workflow from Python and get a verified result for each step.**

Webpilot 5.4 lets your Python app prepare a form, extract page data or follow a queued job after the caller disconnects. Send steps to your own browser service or run the optional Rust worker locally.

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
python -m pip install 'webpilot-cli-client>=5.4,<6'
```

## How the browser engine performed

These measurements cover the browser engine. Budget separately for Python transport, account restoration and model calls.

Four jobs shared two browser slots. Each client verified all 24 warm jobs per run, with a fresh context for every job. Times include queue wait and processing.

| Per user, median / p95 (ms) | Webpilot 5.4 | Playwright 1.66.1 |
|---|---:|---:|
| Total latency · run 1 | 1,320 / 3,082 | 1,376 / 4,460 |
| Total latency · run 2 | 1,306 / 3,139 | 1,398 / 8,499 |

Webpilot had lower median queue wait and processing time in both [the first run](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-public.json) and [the repeat](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-repeat.json). Peak sampled memory across warm jobs reached 554 MiB for Webpilot and 528 MiB for Playwright.

### Browser libraries and agent tools

| Median time (ms) | Webpilot 5.4 | Playwright 1.66.1 | Puppeteer 26.3.0 |
|---|---:|---:|---:|
| First fill · immediate | 28.75 | 45.37 | — |
| First fill · default | 133.63 | 146.79 | — |
| Warm fill · immediate | 7.50 | 23.86 | 92.66 |
| Warm open and fill | 249.69 | 255.92 | 411.23 |

The Node SDK checks the fields again after 100 ms [by default](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-default.json). Immediate mode reads the values back without that wait. Fill times exclude page load. On Selenium and HTTPBin, 5 of 12 [immediate first fills](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-first.json) finished under 25 ms in fresh processes, compared with all 16 [warm fills](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-libraries.json). All passed a separate field check. Puppeteer participated only in warm trials.

In a [separate agent test](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-agent.json), Webpilot MCP and Agent Browser each verified eight of eight form visits. Agent Browser finished sooner at the median (418 vs 437 ms). Webpilot returned fewer visible tokens (170.5 vs 279.5 at the median). These counts exclude prompts and model calls.

[Explore all three comparisons](https://webpilot.luckysolanki.com/benchmarks/) · [Check the samples and methodology](https://github.com/luckysolanki902/webpilot/blob/main/docs/benchmarks.md)

## Run a workflow

On a machine with Node.js 22.13+ or 24, install Webpilot and the matching headless Chromium build. The service requires a provisioned browser even though the local CLI can download it on first use. These commands start a loopback service with a randomly generated token and allow one HTTPS host. Use a POSIX shell and keep it open for the Python command.

```sh
npm install webpilot-cli@5.4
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
