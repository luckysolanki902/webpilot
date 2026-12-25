<div align="center">

# Webpilot

**Give your AI agent a browser that reports what changed.**

[![CI](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luckysolanki902/webpilot/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/webpilot-cli)](https://www.npmjs.com/package/webpilot-cli) [![License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)

[Quick start](#quick-start) · [MCP setup](#connect-an-ai-agent) · [Workflows](#run-a-workflow) · [Benchmarks](#benchmarks) · [Command reference](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md) · [Contributing](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md) · [Security](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md)

</div>

Webpilot is a **Playwright-powered CLI and MCP server** for AI agents. Ask for the checkout controls in 100 tokens, fill a form in one call, or watch a dashboard for changes. Webpilot runs Chromium locally. **No model API key required.**

[Compare Webpilot with Playwright MCP, Playwright CLI and Agent Browser](#benchmarks) across six public sites.

When a click matters, tell Webpilot what success looks like. For example, `click "Save" --role button --expect "Changes saved"` waits for a new confirmation to stay visible. If it disappears, Webpilot reports `unconfirmed` so your agent can inspect the page before attempting another write.

![Terminal session showing Webpilot finding the Get started link, verifying the Installation page, and extracting the Playwright install command](https://raw.githubusercontent.com/luckysolanki902/webpilot/main/assets/webpilot.svg)

## Quick start

Use Node.js 22.13+ or 24. Install the CLI and the matching headless Chromium build for Webpilot 2.2.1.

```sh
npm install --global webpilot-cli@2.2.1
npx playwright@1.66.1 install chromium --only-shell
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

**Compact mode uses about 95% fewer tokens for initial tool discovery.** We measured 320 tokens for the two compact definitions and 6,701 for all 31 tools using o200k_base. This comparison covers tool names, descriptions and input schemas. On-demand help adds context, and clients that cache definitions may see smaller savings. Remove `--compact` to expose every typed tool immediately.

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

**How much text does an agent need to find one link?** In our Webpilot 2.2.1 run, the median navigation reply contained 54 tokens. Keeping only the matched link reduced it to 5. Try the same filter on every client below.

[Reproduce the comparison](https://github.com/luckysolanki902/webpilot/tree/main/bench) · [macOS trials](https://github.com/luckysolanki902/webpilot/tree/main/bench/results/2.2.1) · [Linux trials](https://github.com/luckysolanki902/webpilot/tree/main/bench/results/2.2.1-linux) · [Share an independent run](https://github.com/luckysolanki902/webpilot/issues/new?template=benchmark.yml)

| Client | Passed | Navigation reply tokens | Matched link tokens | Navigation ms | Form ms |
|---|---:|---:|---:|---:|---:|
| Webpilot 2.2.1 | 24/24 | 54 | 5 | 804 | 473 |
| Playwright MCP | 24/24 | 235 | 17.5 | 1,333.5 | 796.5 |
| Playwright CLI | 24/24 | 233 | 17.5 | 1,975 | 2,079.5 |
| Agent Browser | 24/24 | 1,896 | 11 | 849.5 | 457 |

All four clients passed 16 URL checks and eight form trials across six public sites. Webpilot had the lowest median navigation time in this run. Agent Browser filled forms 16 ms faster at the median. Their navigation order reversed in the [earlier run](https://github.com/luckysolanki902/webpilot/blob/main/docs/live.md#live-comparisons).

The table shows medians from scripted warm sessions on one Mac. A [second project run on Linux](https://github.com/luckysolanki902/webpilot/actions/runs/51815247933) reproduced all 96 passes and the same median token counts. Times changed substantially. Webpilot navigated in 193.5 ms versus Agent Browser’s 204.5 ms. Agent Browser filled forms in 207.5 ms versus Webpilot’s 255.5 ms.

Reply counts depend on adapter settings and include selected lines from file-backed snapshots. Matched link counts omit verification. Neither measure includes requests, images or model inference. The sample is too small to establish long-term reliability.

**Repeated observation** was measured separately against 2.1. On an unchanged Selenium form, a read took 0.58 ms at the median, down from 3.43 ms in 2.1. After a checkbox changed, both versions took about 3.7 ms. Version 2.1 had slightly lower end-to-end navigation and form medians.

[Earlier 2.1 and 2.2 development measurements](https://github.com/luckysolanki902/webpilot/blob/main/docs/live.md#live-comparisons)

## Contributing

Start with the [development setup and test map](https://github.com/luckysolanki902/webpilot/blob/main/CONTRIBUTING.md). Small reproductions, tests and documentation fixes are welcome. Please follow the [community guidelines](https://github.com/luckysolanki902/webpilot/blob/main/CODE_OF_CONDUCT.md).

[Report a bug](https://github.com/luckysolanki902/webpilot/issues/new?template=bug.yml) · [Suggest a feature](https://github.com/luckysolanki902/webpilot/issues/new?template=feature.yml)

## Security

Webpilot can reach resources available to the host. Connect only trusted clients. Screenshots, extracted text and logs can expose sensitive data. Read the [security policy](https://github.com/luckysolanki902/webpilot/blob/main/SECURITY.md) and [eight engineering reviews](https://github.com/luckysolanki902/webpilot/blob/main/docs/audits.md) before using private accounts.

[Report a vulnerability privately](https://github.com/luckysolanki902/webpilot/security/advisories/new) · [Upgrading from 1.x](https://github.com/luckysolanki902/webpilot/blob/main/docs/guide.md#upgrading-from-v1) · [MIT license](https://github.com/luckysolanki902/webpilot/blob/main/LICENSE)
