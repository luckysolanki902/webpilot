<div align="center">

# Webpilot

**Give your AI agent a browser that reports what changed.**

[![CI](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/webpilot-cli)](https://www.npmjs.com/package/webpilot-cli) [![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-luckysolanki902-webpilot-df42ac4e/badge.svg)](https://www.tensorblock.co/mcp/servers/github-luckysolanki902-webpilot-df42ac4e)

[Quick start](#quick-start) · [MCP setup](#connect-an-ai-agent) · [Workflows](#run-a-workflow) · [Benchmarks](#benchmarks) · [Downloads](#npm-downloads) · [Command reference](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md) · [Contributing](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md) · [Security](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md)

</div>

Webpilot gives apps and AI agents a browser through **Node.js, Python, the CLI and MCP**. Queue independent tasks, restore each account in its own context, verify the active identity and return a receipt. No model API key is required.

**Webpilot 5.0 preview** · A Rust worker drives Chromium directly for reads and checked drafts. A second Rust binary speeds up commands on an open CLI session. The Playwright SDK still handles general browsing, providers and full profiles. Existing clients keep their entry points. Native binaries require a separate build. The registry commands below target stable 3.1.

[Try the Rust worker](docs/native5.md) · [Run ten local accounts](docs/backend.md) · [Compare 5.0 with 4.0](docs/benchmarks5.md) · [Review the eight audits](docs/audits.md)

```sh
# From this checkout with Node 22.13+ or 24
npm ci --ignore-scripts
npm run build
npx --no-install playwright install chromium --only-shell
node examples/backend.mjs
```

**54 vs 235 median reply tokens** in the 2.2.1 benchmark for Webpilot and Playwright MCP on the same navigation tasks. [Compare latency and tokens across four clients](#benchmarks).

When a click matters, tell Webpilot what success looks like. For example, `click "Save" --role button --expect "Changes saved"` waits for a new confirmation to stay visible. If it disappears, Webpilot reports `unconfirmed` so your agent can inspect the page before attempting another write.

![Terminal session showing Webpilot finding the Get started link, verifying the Installation page, and extracting the Playwright install command](https://raw.githubusercontent.com/luckysolanki902/webpilot/main/assets/webpilot.svg)

## Try the native form driver

If you know the HTML field names, Webpilot can fill a form with native Chromium input and verify the result in one SDK call. It checks target identity and focus before typing, then reads back every value. It never submits the form.

```js
await browser.open("https://www.selenium.dev/selenium/web/web-form.html", {
  snapshot: false
});
await browser.fillNamed(
  { "my-text": "Pilot", "my-textarea": "Draft" },
  { stableMs: 0 }
);
```

Use the browser instance from the SDK example below with `webpilot-cli@3.1.0`. Omit `stableMs` to keep the 100 ms verification window. Zero requests immediate readback on synchronous forms. [Eligibility and fallback rules](https://github.com/luckysolanki902/webpilot/blob/main/docs/multitasking.md#native-text-input-in-31)

## Build an app with Webpilot

Use Node.js 22.13+ or 24. Run `npm install webpilot-cli@3` in your backend project and `npx wpilot install` during provisioning. Keep credentials and browser sessions on your server.

```js
import { Webpilot } from "webpilot-cli";

const browser = await Webpilot.launch({ timeout: 15000 });
try {
  await browser.open("https://playwright.dev/");
  await browser.click("Get started", { role: "link", expect: "Installation" });
  const result = await browser.extract({ selector: "h1", format: "text" });
  console.log(result.text);
} finally {
  await browser.close();
}
```

[Install the SDK and run a private worker](https://github.com/luckysolanki902/webpilot/blob/main/docs/apps.md) · [OpenAI and Claude tool examples](https://github.com/luckysolanki902/webpilot/blob/main/examples/agents.mjs) · [React, Next.js, Express and Fastify](https://github.com/luckysolanki902/webpilot/tree/main/examples/) · [Python](https://github.com/luckysolanki902/webpilot/tree/main/python/) · [Eight audits](docs/audits.md)

### Use Webpilot from Python

Install the [Python client on PyPI](https://pypi.org/project/webpilot-cli-client/3.1.0/) in a Python 3.10+ virtual environment.

```sh
python -m pip install webpilot-cli-client==3.1.0
```

The client sends jobs to a local Webpilot service. The Node.js worker runs Chromium. [Start the service and run your first Python job](https://github.com/luckysolanki902/webpilot/tree/main/python#run-a-workflow) · [Download the wheel and checksums](https://github.com/luckysolanki902/webpilot/releases/tag/v3.1.0)

## Quick start

Use Node.js 22.13+ or 24. Install the CLI and the matching headless Chromium build for Webpilot 3.1.0.

```sh
npm install --global webpilot-cli@3.1.0
wpilot install
wpilot --timeout 20000
```

Both `webpilot` and `wpilot` run the same CLI. For a visible window, install Chromium without the `--only-shell` flag and start `wpilot --headed`. To build from source, follow the [contributor guide](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md).

At the `wp ›` prompt, try finding the Playwright installation command.

```text
open https://playwright.dev --focus "Get started" --budget 65
click "Get started" --role link --expect "Installation"
extract --selector main --text --focus "npm init" --limit 1
```

The first command limits the page view to 65 estimated tokens. The second waits for the word **Installation** to appear. The third returns one matching line from the main content.

```text
npm init playwright@latest
```

Type `stats` to inspect latency and token estimates, then `quit` to close the browser.

## What your agent can do

- **Keep context small.** Give a snapshot a focus and a token budget. Webpilot returns numbered controls and shows how much it left out.
- **Fill a form in one call.** Use `web_execute` for independent fields or `web_fill_form` when a country selection must finish updating the city list. Check the final values before moving on.
- **Watch the page while you work.** With `wpilot --stream`, follow text changes or get a PNG of just the region that changed. Cancel one request without stopping the session.
- **Read independent pages in parallel.** Search up to four pages at once in isolated browser contexts. Stop on the first match or collect every result.

[Live sessions and visual updates](https://github.com/luckysolanki902/webpilot/blob/main/docs/live.md) · [Forms, parallel reads and editor gestures](https://github.com/luckysolanki902/webpilot/blob/main/docs/multitasking.md)

| When you need to… | Try this | What you get |
|---|---|---|
| Find one field on a busy page | `snapshot --focus "Order number" --budget 120` | Matching controls, nearby context and an omitted count |
| Check whether a save finished | `click @7 --expect "Changes saved"` | Confirmation when the message appears, or an explicit uncertain result on timeout |
| See what changed | `snapshot --diff` | Added and removed lines since the previous view |
| Read a large table | `extract --tables --focus "Overdue" --limit 5` | Up to five matching rows filtered locally |
| Inspect a run | `history` and `stats` | Recent actions, estimated tokens, errors and latency percentiles |

Use the `@ref` from your own snapshot. If a page replaces a control, Webpilot rejects its stale reference by default. When an action returns `unconfirmed`, inspect the page before retrying. A write may already have reached the server.

## Connect an AI agent

[View Webpilot on Glama](https://glama.ai/mcp/servers/luckysolanki902/webpilot) for the MCP directory listing.

After installation, add Webpilot to your MCP client. The compact interface exposes two tools and loads detailed argument schemas on demand.

```json
{
  "mcpServers": {
    "webpilot": {
      "command": "wpilot",
      "args": ["--mcp", "--compact"]
    }
  }
}
```

Use `web_step` to perform an operation and `web_help` to inspect its arguments. For example, pass this to `web_step`.

```json
{
  "op": "navigate",
  "args": { "url": "https://playwright.dev", "focus": "Get started", "budget": 100 }
}
```

**Compact mode uses about 95% fewer tokens for initial tool discovery.** We measured 320 tokens for the two compact definitions and 6,751 for all 31 tools in 3.1 using o200k_base. This comparison covers tool names, descriptions and input schemas. On-demand help adds context, and clients that cache definitions may see smaller savings. Remove `--compact` to expose every typed tool immediately.

[HTTP setup and session isolation](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md#mcp-setup) · [Optional local ranking](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md#context-and-privacy)

## Run a workflow

For a sequence you already know, send the steps together. Webpilot validates the batch before starting and stops at the first failed or uncertain step. It does not undo earlier actions.

Save this as `docs-check.json`.

```json
[
  { "op": "navigate", "url": "https://playwright.dev/", "focus": "Get started" },
  { "op": "click", "name": "Get started", "role": "link", "expect": "Installation" },
  { "op": "extract", "selector": "main", "focus": "npm init", "limit": 1 }
]
```

```sh
wpilot --pipe --timeout 20000 run --file docs-check.json < /dev/null
```

For scripts that make decisions between steps, use [JSON Lines or a persistent CLI session](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md#choose-the-interface). Named sessions keep tabs and cookies in memory across shell commands on Unix.

## Benchmarks

### Webpilot 5.0 preview

For ten simultaneous accounts with cookies, local storage and IndexedDB, Webpilot 5 restored profiles on demand and delivered the **first result in 149 ms** at the median, down from 252 ms in 4.0. Median per-user latency dropped from 656 to 389 ms. Peak sampled memory rose from 690 to 722 MiB. These are local fixture results for the Playwright SDK.

On four public demo sites, the Rust worker verified all 36 tasks it received. Warm median user latency fell from 1,359 to 1,234 ms compared with 4.0. The slowest request took 4,419 ms. In a separate local test of ten cookie-only accounts, the Rust worker delivered the first result in 84 ms at the median, with two active browser contexts and 421 MiB peak memory.

The Rust CLI took **6.46 ms** to launch and read an open session on macOS arm64, compared with 54.18 ms for the 4.0 CLI on the same server. The [benchmark report](docs/benchmarks5.md) separates public sites, synthetic cookie-only accounts and full profiles. It includes slower runs, setup costs and reproduction commands.

### Webpilot 4.0 preview

Across four public demo sites, the first verified result in a warm burst arrived in a median **575 ms** with empty pages ready, or **633 ms** including preparation. Per-job p95 including preparation was **3,045 ms** against **3,800 ms** on tuned 3.1. The whole burst finished 64 ms later than default 3.1 at the median. Each configuration verified 20 of 20 jobs. The warm comparison uses four bursts, so treat this as a sample. [Read the full comparison and reproduce it](docs/benchmarks4.md).

In the local ten-account benchmark, warm median wait for the first result dropped from **365 to 245 ms**. The median user finished in **671 ms** versus 848 ms with the 3.1 adapter. The slowest user took 106 ms longer. All 480 jobs passed account and form checks on a synthetic site. [View queue, processing and memory results](docs/benchmarks4.md#ten-simultaneous-authenticated-jobs-on-a-local-fixture).

### Webpilot 3.1

### Node SDKs on four real sites

**7.82 ms median to fill and verify a form** on an open page with Webpilot 3.1 fast mode. All 24 form actions finished under 25 ms. Webpilot won 22 of 24 same-site, same-round form comparisons against Playwright. Each client passed 48 of 48 checks.

| Client | Form action median | Form action p95 | Form including open, median | Navigation median | Navigation p95 |
|---|---:|---:|---:|---:|---:|
| Webpilot 3.1 fast | **7.82 ms** | **18.79 ms** | **227.31 ms** | **863.53 ms** | 2,074.40 ms |
| Webpilot 3.0 direct | 32.89 ms | 52.18 ms | 274.74 ms | 891.94 ms | 1,958.37 ms |
| Playwright | 15.77 ms | 25.75 ms | 311.92 ms | 867.93 ms | **1,919.39 ms** |
| Puppeteer | 82.89 ms | 114.13 ms | 335.69 ms | 945.91 ms | 1,967.29 ms |

Each form had two or three fields with known names. We timed immediate readback and verified the values again 100 ms later. The default stability window adds time. On navigation, Webpilot's median lead was just 4.40 ms. Playwright won 13 of 24 paired trips and had a lower p95. Network variation can easily change the order.

**Eight workers on localhost.** For synchronous forms on an explicitly allowed origin, p95 was 9.62 ms for repeated edits and 20.64 ms in a mixed workload. Eight simultaneous first edits on fresh pages reached 29.58 ms. The standard trusted-event path reached 52.02 ms in mixed load. These figures time the action and its checks. The full job also includes browser context setup, navigation and cleanup.

[See eight-worker results, all attempts and reproduction steps](https://github.com/luckysolanki902/webpilot/blob/main/docs/native.md) · [Check the numbers offline](https://github.com/luckysolanki902/webpilot/blob/main/bench/report31.mjs)

### CLI and MCP comparison

We ran the same six tasks on macOS and Linux with Webpilot 2.2.1, Playwright MCP 0.0.88, Playwright CLI 0.1.27 and Agent Browser 0.45.1. Each client passed all 16 navigation checks and eight form trials on each machine. That’s **192 successful scripted trials** across both runs.

### Median latency in milliseconds

| Client | Navigation · macOS | Navigation · Linux | Forms · macOS | Forms · Linux |
|---|---:|---:|---:|---:|
| Webpilot | **804** | **193.5** | 473 | 255.5 |
| Playwright MCP | 1,333.5 | 753.5 | 796.5 | 623 |
| Playwright CLI | 1,975 | 1,328 | 2,079.5 | 1,919 |
| Agent Browser | 849.5 | 204.5 | **457** | **207.5** |

Webpilot finished navigation fastest on both machines. Agent Browser led on forms. Timings include network delays and verification in warm browser sessions. The navigation ranking reversed in an [earlier run](https://github.com/luckysolanki902/webpilot/blob/main/docs/live.md#live-comparisons).

### Median tokens per task

Both machines returned the same medians. The last two columns show how much text remains when each client keeps only the matching controls.

| Client | Navigation reply | Form reply | Link only | Fields only |
|---|---:|---:|---:|---:|
| Webpilot | **54** | **170.5** | **5** | **14.5** |
| Playwright MCP | 235 | 265 | 17.5 | 32 |
| Playwright CLI | 233 | 282.5 | 17.5 | 32 |
| Agent Browser | 1,896 | 279.5 | 11 | 27 |

Reply counts depend on adapter settings and include selected lines from file-backed snapshots. Control-only counts omit verification. Neither measure includes requests, images or model inference. These project runs measure scripted tasks on six sites. The sample is too small to establish long-term reliability.

[Reproduce the comparison](https://github.com/luckysolanki902/webpilot/tree/main/bench) · [macOS trials](https://github.com/luckysolanki902/webpilot/tree/main/bench/results/2.2.1) · [Linux trials](https://github.com/luckysolanki902/webpilot/tree/main/bench/results/2.2.1-linux) · [Share an independent run](https://github.com/luckysolanki902/webpilot/issues/new?template=benchmark.yml)

**Repeated observation** was measured separately against 2.1. On an unchanged Selenium form, a read took 0.58 ms at the median, down from 3.43 ms in 2.1. After a checkbox changed, both versions took about 3.7 ms. Version 2.1 had slightly lower end-to-end navigation and form medians.

[Earlier 2.1 and 2.2 development measurements](https://github.com/luckysolanki902/webpilot/blob/main/docs/live.md#live-comparisons)

## npm downloads

**577 total downloads** as of December 25, 2026 · **15.4 per week** since launch · **11.4 per week** over the last eight complete weeks.

![Weekly npm downloads for Webpilot for the eight weeks ending December 24, 2026, in order from oldest to newest, 4, 7, 11, 11, 8, 13, 28 and 9](https://raw.githubusercontent.com/luckysolanki902/webpilot/main/assets/npm-downloads-2026-12-25.png)

[Daily npm counts](https://api.npmjs.org/downloads/range/2026-04-06:2026-12-24/webpilot-cli) cover all versions and include repeat downloads. The lifetime average uses the 263 complete days from April 6 through December 24. December 25 was still in progress when we took this snapshot.

## Contributing

Start with the [development setup and test map](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md). Small reproductions, tests and documentation fixes are welcome. Please follow the [community guidelines](https://github.com/luckysolanki902/webpilot/blob/main/CODE_OF_CONDUCT.md).

[Report a bug](https://github.com/luckysolanki902/webpilot/issues/new?template=bug.yml) · [Suggest a feature](https://github.com/luckysolanki902/webpilot/issues/new?template=feature.yml)

## Security

Webpilot can reach resources available to the host. Connect only trusted clients. Screenshots, extracted text and logs can expose sensitive data. Read the [security policy](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md) and [eight engineering reviews](docs/audits.md) before using private accounts.

[Report a vulnerability privately](https://github.com/luckysolanki902/webpilot/security/advisories/new) · [Upgrading from 1.x](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md#upgrading-from-v1) · [MIT license](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)
