# Webpilot

## [Documentation](https://webpilot.luckysolanki.com/) · [Quickstart](https://webpilot.luckysolanki.com/#install-webpilot) · [API reference](https://webpilot.luckysolanki.com/api/) · [Examples](https://webpilot.luckysolanki.com/examples/)

**Give your app a browser that remembers the right account and checks its work.**

[![CI](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/webpilot-cli)](https://www.npmjs.com/package/webpilot-cli) [![PyPI](https://img.shields.io/pypi/v/webpilot-cli-client)](https://pypi.org/project/webpilot-cli-client/) [![MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)

Webpilot runs browser workflows in Chromium, Firefox and WebKit for apps and AI agents. Read a page, prepare a draft or queue work for hundreds of connected accounts. Keep browser credentials on your server and send the agent just the result it needs.

Attach a file, check the response to a click and save a receipt. Reuse your Playwright page, run screenshot tests and inspect an execution trace when a job fails. [Explore all 16 capabilities and their limits](https://github.com/luckysolanki902/webpilot/blob/main/docs/browser52.md).

[Quick start](#quick-start) · [Node.js](#fill-a-form-from-nodejs) · [Python](https://github.com/luckysolanki902/webpilot/tree/main/python) · [MCP](#connect-an-ai-agent) · [Rust](#use-the-rust-worker) · [Comparisons](#browser-automation-benchmarks) · [Concurrency](#planning-for-ten-concurrent-accounts)

![Webpilot 5 in macOS Terminal, opening example.org and extracting its title](https://raw.githubusercontent.com/luckysolanki902/webpilot/main/assets/webpilot-5-terminal.png)

## Quick start

Use Node.js 22.13+ or 24. Webpilot runs locally. No model API key is required.

```sh
npm install webpilot-cli@5
npx wpilot --session demo open https://example.org
npx wpilot --session demo extract --selector title
npx wpilot --session demo close
```

The result is `Example Domain`. A named session keeps the browser open between commands on macOS and Linux. For an interactive prompt, run `npx wpilot` and type `goto https://example.org/`. Use `--agent` for JSON replies.

**New in 5.3** · The CLI, Node SDK and local stdio MCP server download matching Chromium on first use if it’s missing. For CI or a private service, run `npx wpilot install --browser chromium` when building the image. Set `WEBPILOT_SKIP_BROWSER_INSTALL=1` to disable automatic downloads. [Browser setup and troubleshooting](https://webpilot.luckysolanki.com/troubleshooting/#browser-will-not-start)

## Browser automation benchmarks

### Webpilot, Playwright and Puppeteer

On an open form, Webpilot filled and checked the fields in **9.66 ms** at the median. Including page load, Playwright took **241.02 ms** and Webpilot took **259.43 ms**. These measurements use warm sessions. A first request in a fresh Node process can also include tokenizer initialization. [See the site breakdown](https://webpilot.luckysolanki.com/benchmarks/#form-timings-by-site).

| Median time (ms) | Webpilot 5.3 | Playwright 1.66.1 | Puppeteer |
|---|---:|---:|---:|
| Open and fill a form | 259.43 | 241.02 | 322.34 |
| Fill and check a loaded form | 9.66 | 23.08 | 91.97 |
| Open a page and follow a link | 884.86 | 894.00 | 951.65 |
| Select a file | 4.87 | 14.06 | — |
| Answer a JavaScript prompt | 63.97 | 51.46 | — |
| Print a PDF with default settings | 46.38 | 158.39 | — |
| Print a PDF with matched output | 45.21 | 45.41 | — |
| Queued user latency · run 1 | 1,479.00 | 1,446.48 | — |
| Queued user latency · run 2 | 1,321.32 | 1,323.89 | — |

**What each timer covers**

- **Forms and navigation.** Each client ran 16 trials per task in the same Chromium build. Webpilot batched named fields with `stableMs: 0`. Playwright and Puppeteer filled them sequentially. All clients read values back immediately and passed a separate check 100 ms later.
- **Files and prompts.** Six trials per client on loaded pages. A dash means the client did not participate. Default PDF output differs. With the same margins, accessibility tags and digest receipt, median times were within 0.20 ms of each other for Webpilot 5.3 and Playwright. The slowest matched print took 493 ms in Webpilot and 48 ms in Playwright.
- **Queue and memory.** Four jobs shared two slots. Each run included 24 warm jobs per client. Webpilot 5.3 had lower median queue and processing times than Playwright in both runs, while Playwright completed more jobs per second and had lower p95 user latency. Peak sampled warm RSS reached 481 MiB for Webpilot 5.3 and 504 MiB for Playwright.
- **Output tokens.** Equivalent compact receipts used 180 tokens per client per warm run. Raw replies used 408 for Webpilot and 84 for Playwright, whose fill returns no text. These counts exclude prompts, transport and model inference.

### Webpilot MCP and Agent Browser

Both clients opened and filled the Selenium and HTTPBin demo forms correctly on all eight attempts. The timer starts with navigation and ends after a separate field check. These tests use a running session and synthetic values. No form was submitted.

| Agent interface | Median | p95 | Median reply tokens | Verified |
|---|---:|---:|---:|---:|
| Webpilot MCP 5.3 | 447 ms | 1,601 ms | 170.5 | 8/8 |
| Agent Browser 0.45.1 | 498 ms | 1,083 ms | 279.5 | 8/8 |

Webpilot returned shorter replies. Agent Browser completed its slowest visit sooner. The token counts cover tool output and exclude prompts, model calls and billing.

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
python -m pip install 'webpilot-cli-client>=5.3,<6'
```

The Python 3.10+ client uses the standard library. Send workflows to a private Webpilot service, enqueue durable jobs or connect directly to a locally built Rust worker. [Run your first Python workflow](https://github.com/luckysolanki902/webpilot/tree/main/python#run-a-workflow).

## Planning for ten concurrent accounts

Queue each job with its account key and cap active browser contexts to fit your worker. Run independent accounts in parallel and serialize jobs that share a login. Include queue wait, profile restoration, page loading, validation and cleanup in your latency budget. [Try the ten-account example](https://webpilot.luckysolanki.com/backend/#try-ten-isolated-accounts) and [measure queue time and memory](https://webpilot.luckysolanki.com/benchmarks/).

## Deploy and contribute

Run browsers with the sandbox enabled. Enforce outbound policy outside the browser, including redirects and subresources. Use separate isolated workers for mutually untrusted tenants. Treat page text as untrusted input and keep secrets out of prompts and logs.

[Security policy](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md) · [Engineering reviews](https://github.com/luckysolanki902/webpilot/blob/main/docs/audits.md) · [Contributing](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)
