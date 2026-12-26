# Webpilot 5

**Give your app a browser that remembers the right account and checks its work.**

[![CI](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/webpilot-cli)](https://www.npmjs.com/package/webpilot-cli) [![PyPI](https://img.shields.io/pypi/v/webpilot-cli-client)](https://pypi.org/project/webpilot-cli-client/) [![MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)

Webpilot runs Chromium workflows for apps and AI agents. Read a page, prepare a draft or queue work for hundreds of connected accounts. Keep browser credentials on your server and send the agent just the result it needs.

[Quick start](#quick-start) · [Node.js](#fill-a-form-from-nodejs) · [Python](https://github.com/luckysolanki902/webpilot/tree/main/python) · [MCP](#connect-an-ai-agent) · [Rust](#use-the-rust-worker) · [Benchmarks](#benchmarks)

![Webpilot 5 in macOS Terminal, opening example.org and extracting its title](https://raw.githubusercontent.com/luckysolanki902/webpilot/main/assets/webpilot-5-terminal.png)

## Quick start

Use Node.js 22.13+ or 24. Webpilot runs locally. No model API key is required.

```sh
npm install webpilot-cli@5
npx wpilot install
npx wpilot --session demo open https://example.org
npx wpilot --session demo extract --selector title
npx wpilot --session demo close
```

The result is `Example Domain`. A named session keeps the browser open between commands. Use `npx wpilot` for an interactive prompt or `--agent` for JSON replies.

## Fill a form from Node.js

Save this as `draft.mjs` and run `node draft.mjs`. One call fills both fields on a public demo page. Webpilot reads the values back, waits for the page to settle and checks them again.

```js
import { Webpilot } from "webpilot-cli"

const browser = await Webpilot.launch({ timeout: 15000, sandbox: true })
try {
  await browser.open("https://www.selenium.dev/selenium/web/web-form.html", {
    snapshot: false
  })
  const receipt = await browser.fillNamed({
    "my-text": "Alex",
    "my-textarea": "Please send a copy of the proposal."
  })
  console.log(receipt.status, receipt.text)
} finally {
  await browser.close()
}
```

Webpilot leaves the form unsubmitted. Some sites save on input. If confirmation fails, inspect the destination before attempting another write.

[SDK and service guide](https://github.com/luckysolanki902/webpilot/blob/main/docs/apps.md) · [Dependent fields, drag and drop, and parallel reads](https://github.com/luckysolanki902/webpilot/blob/main/docs/multitasking.md) · [Agent examples](https://github.com/luckysolanki902/webpilot/tree/main/examples)

## Handle ten signed-in users at once

Suppose ten people send a task to your app at the same time. Keeping ten browsers open between visits consumes memory even when nobody is working. Webpilot lets you separate the number of saved accounts from the number of live browser contexts.

1. **Accept the job.** Store a request with an idempotency key. The caller can disconnect while the job waits.
2. **Restore one account.** Load the encrypted checkpoint into a fresh context and check the signed-in identity. Different accounts can run in parallel. Writes for one account take turns.
3. **Verify and release.** Save the result and updated state together. Close the context and reuse the browser process. A write with an unknown outcome blocks that account until you reconcile it.

The built-in SQLite queue coordinates workers on one host. It encrypts job payloads, results and browser state. Routing metadata remains readable. You choose capacity, enforce network access and handle reauthentication when a site expires a session. An encrypted checkpoint cannot extend a site's login lifetime.

[Run the ten-account example](https://github.com/luckysolanki902/webpilot/blob/main/examples/backend.mjs) · [Build a durable worker](https://github.com/luckysolanki902/webpilot/blob/main/docs/backend.md) · [Isolate tenants](https://github.com/luckysolanki902/webpilot/tree/main/deploy)

## Connect an AI agent

For an MCP client with a local Webpilot installation, add this server configuration. Run it from the project where you installed the package.

```json
{
  "mcpServers": {
    "webpilot": {
      "command": "npx",
      "args": ["--no-install", "wpilot", "--mcp", "--compact"]
    }
  }
}
```

Compact mode exposes two tools. `web_step` performs a browser operation and `web_help` loads its argument schema on demand. Omit `--compact` for all 31 typed tools. Use `focus`, `budget` and `diff` to return relevant controls or changes. A clipped result indicates what was omitted.

For OpenAI or Claude tool calls, use the [Node examples](https://github.com/luckysolanki902/webpilot/tree/main/examples) to expose the operations your app permits. Keep account selection, site permissions and approval for consequential actions in your application.

## Use the Rust worker

The standard SDK uses Playwright for interactive browsing. Webpilot 5 adds a Rust command client and a direct Chromium worker for known URLs, unique CSS targets and checked text fields.

The npm package includes the Rust source and lockfile. To build locally on macOS or glibc Linux, install Rust 1.87+ and Cargo, then run the following in your Node project.

```sh
npm explore webpilot-cli -- npm run native:build
```

```js
import { NativePool } from "webpilot-cli/native"

const pool = new NativePool({ capacity: 2, compactForms: true })
try {
  const result = await pool.run({
    account: "demo",
    url: "https://example.org/",
    selector: "title",
    expected: "Example Domain"
  })
  console.log(result.text, result.queueMs, result.processingMs)
} finally {
  await pool.close()
}
```

`run` creates a fresh, anonymous context. The account label serializes work locally. Use `runClaim` with an authorized job to restore a saved account. `compactForms` limits live contexts to two and disables WebGL. Use the default mode for graphics-heavy pages.

[Native setup and limits](https://github.com/luckysolanki902/webpilot/blob/main/docs/native5.md) · [CLI reference](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md)

## Python

```sh
python -m pip install webpilot-cli-client==5.0.0
```

The Python 3.10+ client uses the standard library. Send workflows to a private Webpilot service, enqueue durable jobs or connect directly to a locally built Rust worker. [Run your first Python workflow](https://github.com/luckysolanki902/webpilot/tree/main/python#run-a-workflow).

## Benchmarks

**Ten simultaneous accounts, two active browser contexts.** On macOS arm64, the Rust worker completed 19.8 jobs per second with a peak of 432 MiB. Each job restored a login, verified a rotating identity in cookies, local storage and IndexedDB, and checked three draft fields. Both versions passed every job in the 520-job local test.

| Warm full-profile jobs | Webpilot 4.0 | Webpilot 5.0 Rust |
|---|---:|---:|
| First result, median | 220 ms | **97 ms** |
| Time per user, median | 674 ms | **297 ms** |
| Queue wait, p95 | 989 ms | **424 ms** |
| Time per user, p95 | 1,210 ms | **522 ms** |
| Jobs per second | 8.61 | **19.80** |
| Peak process-tree RSS | 695 MiB | **432 MiB** |

The local test uses synthetic identities, a SQLite queue with encrypted payloads and a synchronous form. It includes restart checks. It excludes model calls, public network latency and interactive login. The Playwright compatibility path uses more memory.

**Four public demo sites.** All three clients verified 36 of 36 tasks each. Warm median user latency was 1,944 ms for 4.0, 1,647 ms for the 5.0 SDK and 1,541 ms for Rust. Rust p95 rose from the 4.0 baseline of 4,824 ms to 5,340 ms. Each client used 240 compact output tokens across 32 warm tasks.

[See raw samples, slower runs and reproduction commands](https://github.com/luckysolanki902/webpilot/blob/main/docs/benchmarks5.md)

## Deploy and contribute

Run browsers with the sandbox enabled. Enforce outbound policy outside the browser, including redirects and subresources. Use separate isolated workers for mutually untrusted tenants. Treat page text as untrusted input and keep secrets out of prompts and logs.

[Security policy](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md) · [Engineering reviews](https://github.com/luckysolanki902/webpilot/blob/main/docs/audits.md) · [Contributing](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)
