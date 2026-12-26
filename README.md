# Webpilot

## [Documentation](https://webpilot.luckysolanki.com/) · [Quickstart](https://webpilot.luckysolanki.com/#install-webpilot) · [API reference](https://webpilot.luckysolanki.com/api/) · [Examples](https://webpilot.luckysolanki.com/examples/)

**Give your app a browser that remembers the right account and checks its work.**

[![CI](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/webpilot-cli)](https://www.npmjs.com/package/webpilot-cli) [![PyPI](https://img.shields.io/pypi/v/webpilot-cli-client)](https://pypi.org/project/webpilot-cli-client/) [![MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)

Webpilot runs browser workflows in Chromium, Firefox and WebKit for apps and AI agents. Read a page, prepare a draft or queue work for hundreds of connected accounts. Keep browser credentials on your server and send the agent just the result it needs.

Attach a file, check the response to a click and save a receipt. Reuse your Playwright page, run screenshot tests and inspect an execution trace when a job fails. [Explore all 16 capabilities and their limits](https://github.com/luckysolanki902/webpilot/blob/main/docs/browser52.md).

**9.66 ms to fill and verify an open form** in Webpilot 5.3, compared with 23.08 ms for direct Playwright and 91.97 ms for Puppeteer. All 16 Webpilot form actions finished in under 25 ms. [Compare full workflows, queue time and p95](https://webpilot.luckysolanki.com/benchmarks/).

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

### Webpilot 5.3 vs Playwright, Puppeteer and Webpilot 5.2

**368 of 368 public-site trials passed** across all clients. Webpilot 5.3 cut median file selection time by 81% from 5.2 and was fastest at filling an open form. Playwright handled prompts faster and had lower p95 user latency in both queued runs.

| Median time (ms) | Webpilot 5.3 | Webpilot 5.2 | Playwright 1.66.1 | Puppeteer |
|---|---:|---:|---:|---:|
| Fill and check a loaded form | **9.66** | 10.13 | 23.08 | 91.97 |
| Open and fill a form | 259.43 | **225.23** | 241.02 | 322.34 |
| Open a page and follow a link | 884.86 | **879.50** | 894.00 | 951.65 |
| Select a file | **4.87** | 25.55 | 14.06 | — |
| Answer a JavaScript prompt | 63.97 | 92.85 | **51.46** | — |
| Print a PDF with default settings | **46.38** | 49.28 | 158.39 | — |
| Print a PDF with matched output | **45.21** | 47.87 | 45.41 | — |
| Queued user latency · run 1 | 1,479.00 | 1,446.76 | **1,446.48** | — |
| Queued user latency · run 2 | 1,321.32 | **1,291.86** | 1,323.89 | — |

**What each timer covers**

- **Forms and navigation.** Each client ran 16 trials per task in the same Chromium build. Webpilot batched named fields with `stableMs: 0`. Playwright and Puppeteer filled them sequentially. All clients read values back immediately and passed a separate check 100 ms later. Including page load changed the winner.
- **Files and prompts.** Six trials per client on loaded pages. A dash means the client did not participate. Default PDF output differs. With the same margins, accessibility tags and digest receipt, median times were within 0.20 ms of each other for Webpilot 5.3 and Playwright. The slowest matched print took 493 ms in Webpilot and 48 ms in Playwright.
- **Queue and memory.** Four jobs shared two slots. Each run included 24 warm jobs per client. Webpilot 5.3 had lower median queue and processing times than Playwright in both runs, while Playwright completed more jobs per second. Peak sampled warm RSS reached 481 MiB for Webpilot 5.3 and 504 MiB for Playwright.
- **Output tokens.** Equivalent compact receipts used 180 tokens per client per warm run. Raw replies used 408 for Webpilot and 84 for Playwright, whose fill returns no text. These counts exclude prompts, transport and model inference.

[Interactive median and p95 charts](https://webpilot.luckysolanki.com/benchmarks/) · [Raw data and reproduction steps](https://github.com/luckysolanki902/webpilot/blob/main/docs/measurements53.md) · [Eight engineering reviews](https://github.com/luckysolanki902/webpilot/blob/main/docs/audits.md) · [5.2 measurements](https://github.com/luckysolanki902/webpilot/blob/main/docs/measurements52.md)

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
