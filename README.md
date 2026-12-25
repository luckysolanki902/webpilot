<div align="center">

# Webpilot

**Browser automation for AI agents, with a token budget and a way to check the result.**

[Quick start](#quick-start) · [MCP setup](#connect-an-ai-agent) · [Workflows](#run-a-workflow) · [Benchmarks](#benchmarks) · [Command reference](docs/guide.md)

</div>

![Terminal session showing Webpilot finding the Get started link, verifying the Installation page, and extracting the Playwright install command](assets/webpilot.svg)

Webpilot runs Chromium through Playwright and turns the page into numbered controls and readable text. Ask for the part you need, set a token limit, and specify what should happen after a click. Use it in your terminal, a script, or an MCP client. **No model API key required.**

> [!IMPORTANT]
> Build the 2.2 preview from source. [Live session guide and measurements](docs/live.md)

## Quick start

Use Node.js 22.13+ or 24 LTS and Git. These commands install headless Chromium and start an interactive session.

```sh
git clone --branch feat/webpilot-2.2 https://github.com/luckysolanki902/webpilot.git
cd webpilot
npm ci
npx playwright install chromium --only-shell
npm run build
node dist/index.js --timeout 20000
```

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

Type `stats` to inspect latency and token estimates, then `quit` to close the browser. To use `wpilot` or `webpilot` from any directory, run `npm link` in the checkout.

## New in 2.2

Watch a tab while the agent works. Start `wpilot --stream` for progress events, targeted cancellation and concurrent observation. Request text changes or PNG patches from a specific region. Use `web_execute` to fill and verify labeled fields in one MCP call.

[Live sessions](docs/live.md) · [Real-site comparison](docs/live.md#live-comparisons)

## Multitasking

Fill a form in one call, check earlier fields before resuming, or race independent public reads. Editors can use verified drag sequences, coordinated touch and pixel checks. Experimental WebMCP access requires an explicit origin allowlist.

[Try the six operations](docs/multitasking.md) · [Review the eight audits](docs/audits.md)

## What changes for your agent

| When you need to… | Try this | What you get |
|---|---|---|
| Find one field on a busy page | `snapshot --focus "Order number" --budget 120` | Matching controls, nearby context and an omitted count |
| Check whether a save finished | `click @7 --expect "Changes saved"` | Confirmation when the message appears, or an explicit uncertain result on timeout |
| See what changed | `snapshot --diff` | Added and removed lines since the previous view |
| Read a large table | `extract --tables --focus "Overdue" --limit 5` | Up to five matching rows filtered locally |
| Inspect a run | `history` and `stats` | Recent actions, estimated tokens, errors and latency percentiles |

Use the `@ref` from your own snapshot. If a page replaces a control, Webpilot rejects its stale reference by default. When an action returns `unconfirmed`, inspect the page before retrying. A write may already have reached the server.

## Connect an AI agent

After `npm link`, add Webpilot to your MCP client. The compact interface exposes two tools and loads detailed argument schemas on demand.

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

**320 estimated tokens** for the two compact tool definitions in the 2.2 measurement. Clients that cache or defer tool discovery may see smaller savings. Remove `--compact` to expose all 31 typed tools.

[HTTP setup and session isolation](docs/guide.md#mcp-setup) · [Optional local ranking](docs/guide.md#context-and-privacy)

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
node dist/index.js --pipe --timeout 20000 run --file docs-check.json < /dev/null
```

For scripts that make decisions between steps, use [JSON Lines or a persistent CLI session](docs/guide.md#choose-the-interface). Named sessions keep tabs and cookies in memory across shell commands on Unix.

## Benchmarks

In the [2.2 comparison](docs/live.md#live-comparisons), all five tested clients completed 30/30 tasks each. Webpilot 2.1 had slightly lower navigation and form medians. The 2.2 live observer cut the median cost of an unchanged Selenium read from 3.43 ms to 0.58 ms. Reads after edits took about 3.7 ms on either version.

### Earlier 2.1 measurements

In the [2.1 live comparison](docs/multitasking.md#live-benchmarks), each tool completed 18/18 tasks. Webpilot had the lowest navigation median and Agent Browser had the lowest form median. Three concurrent Webpilot lookups took 1.58 seconds versus 4.09 seconds sequentially. Host load was high. See the linked report for sample sizes and limits.

### Earlier 2.0 measurements

We asked each tool to find a named link, follow it and verify the destination URL on four public websites. Every tool reached the correct destination in all 20 attempts.

| Tool | Median task time | p95 task time | Median reply tokens |
|---|---:|---:|---:|
| **Webpilot 2 MCP** | **826 ms** | **4,635 ms** | **54** |
| Playwright MCP | 1,468 ms | 4,813 ms | 235 |
| Playwright CLI | 2,053 ms | 10,352 ms | 233 |
| Vercel Agent Browser | 965 ms | 6,818 ms | 1,896 |

Webpilot had the lowest median in this test and the **slowest single run at 23.3 seconds**. These measurements cover four navigation tasks across two development builds. They exclude model inference and startup. How the caller filters snapshots matters. In a repeat with local filtering, median reply size fell to 20 tokens for Webpilot and 42.5 for Agent Browser.

[Playwright feature matrix and accuracy results](docs/parity.md) · [Graded audits](docs/audits.md)

[Method and limitations](docs/benchmarks.md) · [Raw trials](bench/live.json) · [Repeat trials](bench/repeat.json) · [Reproduce the comparison](docs/benchmarks.md#reproduce-an-opt-in-comparison)

## Development and safety

Run the local checks after completing the installation above.

```sh
npm run lint
npm run typecheck
npm test
npm run e2e
npm run perf
npm run verify:package
```

[GitHub Actions](https://github.com/luckysolanki902/webpilot/actions) tests Node 22 and 24, audits dependencies, enforces coverage thresholds, installs a packed copy, checks both executables and repeats the latency test three times. Public-site comparisons are opt-in.

Webpilot has access to your machine’s network. Connect only trusted clients. Page text, screenshots and extracted data can contain private information. Review the [eight security and reliability checks](docs/audits.md) before handling sensitive workflows.

[Upgrading from 1.x](docs/guide.md#upgrading-from-v1) · [Report an issue](https://github.com/luckysolanki902/webpilot/issues) · [MIT license](LICENSE)
