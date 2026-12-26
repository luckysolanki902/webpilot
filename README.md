# Webpilot

## [Documentation](https://webpilot.luckysolanki.com/) · [Quickstart](https://webpilot.luckysolanki.com/#install-webpilot) · [API reference](https://webpilot.luckysolanki.com/api/) · [Examples](https://webpilot.luckysolanki.com/examples/)

**Give your app a browser that remembers the right account and checks its work.**

[![CI](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/webpilot-cli)](https://www.npmjs.com/package/webpilot-cli) [![PyPI](https://img.shields.io/pypi/v/webpilot-cli-client)](https://pypi.org/project/webpilot-cli-client/) [![MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)

Webpilot runs browser workflows in Chromium, Firefox and WebKit for apps and AI agents. Read a page, prepare a draft or queue work for hundreds of connected accounts. Keep browser credentials on your server and send the agent just the result it needs.

Attach a file, check the response to a click and save a receipt. Reuse your Playwright page, run screenshot tests and inspect an execution trace when a job fails. [Explore all 16 capabilities and their limits](https://github.com/luckysolanki902/webpilot/blob/main/docs/browser52.md).

**9.20 ms to fill and check an open form**, compared with 17.96 ms for direct Playwright and 82.91 ms for Puppeteer. All 12 Webpilot immediate checks finished in under 25 ms. [See where each client won across 276 real-site trials](#browser-automation-benchmarks).

[Quick start](#quick-start) · [Node.js](#fill-a-form-from-nodejs) · [Python](https://github.com/luckysolanki902/webpilot/tree/main/python) · [MCP](#connect-an-ai-agent) · [Rust](#use-the-rust-worker) · [Comparisons](#browser-automation-benchmarks) · [Concurrency](#ten-account-benchmark)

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

### Webpilot 5.2 vs 5.0.1 and Playwright

All **276 scripted attempts passed** across the participating clients. Webpilot 5.2 beat 5.0.1 on median user latency in both queued runs. The lead over direct Playwright changed hands. Webpilot had lower p95 user latency in both runs. Playwright led on navigation and the three individual browser actions.

| Median time | Webpilot 5.2 | Webpilot 5.0.1 | Playwright 1.66.1 |
|---|---:|---:|---:|
| Fill and immediately check an open form | **9.20 ms** | — | 17.96 ms |
| Open a page and fill the form | **262.89 ms** | — | 266.78 ms |
| Open a page and follow a link | 862.29 ms | — | **854.57 ms** |
| Four jobs sharing two browser slots, per user · run 1 | 1,331 ms | 1,353 ms | **1,305 ms** |
| Four jobs sharing two browser slots, per user · run 2 | **1,302 ms** | 1,374 ms | 1,378 ms |
| Select a file | 20.74 ms | — | **11.96 ms** |
| Answer a prompt | 94.71 ms | — | **50.08 ms** |
| Generate a PDF | 225.82 ms | — | **46.77 ms** |

The first three rows compare Node libraries on public sites in the same Chromium build. Webpilot batched two or three fields with `stableMs: 0`. Playwright and Puppeteer filled them sequentially. All three read the values back and passed an independent check 100 ms later. The queue test includes a 100 ms stability check for drafts, fresh contexts and disposal. Per run, the 24 warm jobs produced **180 tokens per client** with the same compact receipt. Raw results used 408 tokens for Webpilot and 84 for Playwright, whose fill returns no text.

Each of the last three rows covers six attempts per client on loaded pages. Webpilot checks the selected file, tests the dialog trigger before arming acceptance and returns a PDF digest with the bytes. PDF latency varied widely. In a separate comparison with matching margins, accessibility tags and digest receipts, Webpilot took **138.26 ms** and Playwright **155.00 ms** at the median. Each won three of six pairs. A dash means the client did not participate in that test.

[Raw samples, p95, memory, tokens and reproduction commands](https://github.com/luckysolanki902/webpilot/blob/main/docs/measurements52.md) · [Performance investigation](https://github.com/luckysolanki902/webpilot/blob/main/docs/performance52.md) · [Eight engineering reviews](https://github.com/luckysolanki902/webpilot/blob/main/docs/audits.md)

### Earlier Webpilot 5.0 comparisons

#### Webpilot vs Playwright MCP, Playwright CLI and Agent Browser

**54 vs 235 reply tokens.** On the same navigation tasks, Webpilot 5 returned 77% fewer tokens at the median than Playwright MCP on both machines. Webpilot had the lowest median navigation time. Agent Browser finished forms fastest.

| Client | Navigation, macOS / Linux | Form, macOS / Linux | Reply tokens, navigation | Reply tokens, form |
|---|---:|---:|---:|---:|
| **Webpilot 5 MCP** | **866 / 187.5 ms** | 754 / 257.5 ms | **54 / 54** | **170.5 / 170.5** |
| Playwright MCP | 1,381.5 / 755 ms | 844.5 / 627.5 ms | 235 / 235 | 265 / 265 |
| Playwright CLI | 2,085 / 1,344.5 ms | 3,630 / 1,997 ms | 233 / 215.5 | 282.5 / 282.5 |
| Agent Browser | 1,107.5 / 205 ms | **476.5 / 201.5 ms** | 1,896 / 1,896 | 279.5 / 279.5 |

Pairs show **macOS / Linux** medians. All **192 scripted trials** passed. Each client ran four link tasks and two form tasks four times per machine. The clock included network time and verification in warm Chromium sessions. The form trials checked every value without submitting.

Webpilot asked for the named link with a 120-token budget. Agent Browser returned an interactive snapshot. Playwright replies included selected snapshot lines when stored in files. Token counts cover the text the script consumed (`o200k_base`). Model inputs, tool schemas and inference are excluded.

[macOS samples](https://github.com/luckysolanki902/webpilot/tree/main/bench/results/5.0.0) · [Linux samples](https://github.com/luckysolanki902/webpilot/tree/main/bench/results/5.0.0-linux) · [Linux run](https://github.com/luckysolanki902/webpilot/actions/runs/51898807155) · [Reproduce the comparison](https://github.com/luckysolanki902/webpilot/tree/main/bench)

### Webpilot vs Playwright and Puppeteer in Node.js

**15.07 ms to fill and verify an open form**, compared with 33.92 ms for Playwright and 101.84 ms for Puppeteer. Playwright led on full navigation by 24.50 ms at the median.

| Node.js library | Form action, median | Form action, p95 | Open and fill, median | Open and navigate, median | Passed |
|---|---:|---:|---:|---:|---:|
| **Webpilot 5** | **15.07 ms** | **75.15 ms** | **291.34 ms** | 873.61 ms | 48/48 |
| Playwright | 33.92 ms | 80.16 ms | 314.46 ms | **849.11 ms** | 48/48 |
| Puppeteer | 101.84 ms | 263.36 ms | 342.76 ms | 931.12 ms | 48/48 |

On macOS, each library ran 24 form trials and 24 navigation trials in the same Chromium build. Webpilot batched two or three fields with `fillNamed` and `stableMs: 0`. Playwright and Puppeteer filled the fields sequentially. All three read the values back. An independent check ran 100 ms later, outside the timer. Navigation included opening the page and following a link.

[144 SDK trials](https://github.com/luckysolanki902/webpilot/blob/main/bench/sdk5-libraries.json) · [Run the comparison](https://github.com/luckysolanki902/webpilot/tree/main/bench#webpilot-50)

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

## Ten-account benchmark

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
