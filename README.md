# Webpilot

## [Documentation](https://webpilot.luckysolanki.com/) · [Quickstart](https://webpilot.luckysolanki.com/#install-webpilot) · [API reference](https://webpilot.luckysolanki.com/api/) · [Examples](https://webpilot.luckysolanki.com/examples/)

**Give your app a browser that remembers the right account and checks its work.**

[![CI](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/webpilot-cli)](https://www.npmjs.com/package/webpilot-cli) [![PyPI](https://img.shields.io/pypi/v/webpilot-cli-client)](https://pypi.org/project/webpilot-cli-client/) [![MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)

Webpilot 5.4 runs browser workflows in Chromium, Firefox and WebKit. Fill a form in one call, verify the values and return a compact receipt to your AI agent. Queue jobs by account so users can pick up where they left off while credentials stay on your server.

Attach a file, check the response to a click and save a receipt. Reuse your Playwright page, run screenshot tests and inspect an execution trace when a job fails. [Explore all 16 capabilities and their limits](https://github.com/luckysolanki902/webpilot/blob/main/docs/browser52.md).

[Quick start](#quick-start) · [Node.js](#fill-a-form-from-nodejs) · [Python](https://github.com/luckysolanki902/webpilot/tree/main/python) · [MCP](#connect-an-ai-agent) · [Rust](#use-the-rust-worker) · [Comparisons](#browser-automation-benchmarks) · [Concurrency](#planning-for-ten-concurrent-accounts)

![Webpilot 5 in macOS Terminal, opening example.org and extracting its title](https://raw.githubusercontent.com/luckysolanki902/webpilot/main/assets/webpilot-5-terminal.png)

## Quick start

Use Node.js 22.13+ or 24. Webpilot runs locally. No model API key is required.

```sh
npm install webpilot-cli@5.4
npx wpilot --session demo open https://example.org
npx wpilot --session demo extract --selector title
npx wpilot --session demo close
```

The result is `Example Domain`. A named session keeps the browser open between commands on macOS and Linux. For an interactive prompt, run `npx wpilot` and type `goto https://example.org/`. Use `--agent` for JSON replies.

**Browser setup** · The CLI, Node SDK and local stdio MCP server download matching Chromium on first use if it’s missing. For CI or a private service, run `npx wpilot install --browser chromium` when building the image. Set `WEBPILOT_SKIP_BROWSER_INSTALL=1` to disable automatic downloads. [Browser setup and troubleshooting](https://webpilot.luckysolanki.com/troubleshooting/#browser-will-not-start)

## Browser automation benchmarks

### Webpilot, Playwright and Puppeteer

Webpilot filled and verified an open form in **7.50 ms** at the median in a warm session, compared with **23.86 ms** for Playwright and **92.66 ms** for Puppeteer. Including page load, the gap between Webpilot and Playwright narrowed to about 6 ms.

| Median time (ms) | Webpilot 5.4 | Playwright 1.66.1 | Puppeteer 26.3.0 |
|---|---:|---:|---:|
| Open and fill a form | 249.69 | 255.92 | 411.23 |
| Fill and check a loaded form | 7.50 | 23.86 | 92.66 |
| Open a page and follow a link | 853.61 | 885.52 | 977.63 |
| Select a file | 6.72 | 18.79 | — |
| Answer a JavaScript prompt | 62.92 | 63.32 | — |
| Print a PDF with default settings | 50.47 | 277.26 | — |
| Print a PDF with matched output | 180.13 | 257.53 | — |
| Queued user latency · run 1 | 1,319.77 | 1,376.42 | — |
| Queued user latency · run 2 | 1,306.36 | 1,398.35 | — |

- **[Forms and navigation](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-libraries.json)** · Each client verified all 16 forms and 16 link visits in the same Chromium build. Webpilot batched fields with `stableMs: 0`. Playwright and Puppeteer filled them sequentially. All clients checked the values immediately and passed a separate check 100 ms later. With page load included, Playwright had the lower p95 for forms (894 vs 965 ms) and links (2,362 vs 2,969 ms).
- **[Files, prompts and PDFs](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-actions.json)** · Six trials per action on loaded pages. Use the matched PDF row for equivalent output. The slowest matched print took 585 ms in Webpilot and 322 ms in Playwright. A dash marks an untested combination.
- **[Queue](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-public.json) and [repeat](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-repeat.json)** · Four jobs shared two slots. Each client verified all 24 warm jobs per run. Webpilot had lower median and p95 user latency in both runs. Peak sampled memory across warm jobs reached 554 MiB for Webpilot and 528 MiB for Playwright.

### First fill in a fresh browser

By default, Webpilot checks the fields again after **100 ms** to catch delayed changes. Use `fillNamed(fields, { stableMs: 0 })` for immediate readback when your app can handle later changes. The Playwright comparison uses the same checks and delay for each mode.

| Median / p95 (ms) | Webpilot 5.4 | Playwright 1.66.1 |
|---|---:|---:|
| First fill · immediate | 28.75 / 33.17 | 45.37 / 57.32 |
| First fill · default | 133.63 / 140.32 | 146.79 / 155.15 |
| Launch through first fill · immediate | 1,000.11 / 1,108.45 | 868.31 / 1,159.51 |
| Launch through first fill · default | 1,133.78 / 11,726.12 | 1,179.05 / 4,042.51 |

Each visit started a new Node process and browser. First fill starts after the page opens. Launch timings include browser startup and navigation after imports. Both clients passed all 12 visits per mode on Selenium and HTTPBin. All 24 Webpilot receipts matched an independent token count.

**5 of 12** [immediate first fills](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-first.json) finished under 25 ms, compared with **16 of 16** warm fills. At this sample size p95 is the slowest visit. One [default run](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-default.json) spent 11.42 seconds opening the page.

### Webpilot MCP and Agent Browser

Each tool opened a public demo form, filled it with synthetic data and checked the values in a running session. The timer includes navigation and verification. Neither tool submitted the form.

| Agent interface | Median | p95 | Median reply tokens | Verified |
|---|---:|---:|---:|---:|
| Webpilot MCP 5.4 | 437 ms | 991 ms | 170.5 | 8/8 |
| Agent Browser 0.45.1 | 418 ms | 966 ms | 279.5 | 8/8 |

Agent Browser finished 19 ms sooner at the median. Webpilot returned 39% fewer tokens at the median. The [recorded trials](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk54-agent.json) count visible tool output with `o200k_base`. They exclude prompts, model calls and billing.

[Explore the benchmarks](https://webpilot.luckysolanki.com/benchmarks/) · [Method and raw samples](https://github.com/luckysolanki902/webpilot/blob/main/docs/benchmarks.md) · [Engineering reviews](https://github.com/luckysolanki902/webpilot/blob/main/docs/audits.md)

## Bring an existing Playwright project

Use `Webpilot.fromPage(page)` to add checked steps to an existing page, or `pilot.withPage(callback)` to run a native Playwright action in a Webpilot session. Import the upstream SDK and its types from `webpilot-cli/playwright`. For visual regression tests and reports, import `test` and `expect` from `webpilot-cli/test` and run `npx wpilot test`.

```sh
npx wpilot playwright --help
npx wpilot playwright-cli --help
npx wpilot playwright-mcp --help
```

These commands launch Microsoft’s tools with their own permissions. Use them only with trusted code. Choose `wpilot --mcp` for Webpilot’s restricted tools. [Compare permissions and select the standalone Microsoft packages](https://github.com/luckysolanki902/webpilot/blob/main/docs/browser52.md#use-the-upstream-interfaces).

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

Compact mode exposes two tools. `web_step` performs a browser operation and `web_help` loads its argument schema on demand. Omit `--compact` for individual typed tools. Request routing, recording and JavaScript evaluation require explicit launch options. [MCP permissions](https://github.com/luckysolanki902/webpilot/blob/main/docs/browser52.md#mcp-permissions) Use `focus`, `budget` and `diff` to return relevant controls or changes. A clipped result indicates what was omitted.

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
python -m pip install 'webpilot-cli-client>=5.4,<6'
```

The Python 3.10+ client uses the standard library. Send workflows to a private Webpilot service, enqueue durable jobs or connect directly to a locally built Rust worker. [Run your first Python workflow](https://github.com/luckysolanki902/webpilot/tree/main/python#run-a-workflow).

## Planning for ten concurrent accounts

Queue each job with its account key and cap active browser contexts to fit your worker. Run independent accounts in parallel and serialize jobs that share a login. Include queue wait, profile restoration, page loading, validation and cleanup in your latency budget. [Try the ten-account example](https://webpilot.luckysolanki.com/backend/#try-ten-isolated-accounts) and [measure queue time and memory](https://webpilot.luckysolanki.com/benchmarks/).

## Deploy and contribute

Run browsers with the sandbox enabled. Enforce outbound policy outside the browser, including redirects and subresources. Use separate isolated workers for mutually untrusted tenants. Treat page text as untrusted input and keep secrets out of prompts and logs.

[Security policy](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md) · [Engineering reviews](https://github.com/luckysolanki902/webpilot/blob/main/docs/audits.md) · [Contributing](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)
