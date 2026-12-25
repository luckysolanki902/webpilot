# Webpilot 2.0

Browse from a terminal or an MCP client. Ask for the controls you need, set a reply budget, and tell Webpilot what should change after an action. Everything runs locally with Playwright and Chromium. No model key is required.

## Try the branch

Use Node 22.13+ or 24 LTS. These instructions build the checkout. The published 1.x package has a different interface.

```sh
npm ci
npx playwright install chromium --only-shell
npm run build
node dist/index.js
```

At the prompt, try a read-only navigation. Use the actual reference returned on your page if you choose a numbered control.

```text
open https://playwright.dev --focus "Get started" --budget 100
click "Get started" --role link --expect '{"url":"https://playwright.dev/docs/intro"}'
snapshot --focus Installation
stats
quit
```

The package provides `webpilot` and `wpilot`. Run `npm link` from a trusted checkout to try the commands globally. For a visible browser, install regular Chromium and pass `--headed`.

## Choose the interface

- **Terminal** runs a REPL. Quotes preserve whitespace. Use `--viewport 1440x900` or `--timeout 10000` in milliseconds.
- **Pipe** streams one command at a time from stdin. Pass `--agent` for one JSON reply per line. Both accept JSON operations as input. Use `--pipe` when supplying an initial URL and more piped commands.
- **Named sessions** keep a browser open across Unix shell invocations. The first `open` or `newtab` starts a worker with a private Unix socket. Tabs and cookies stay in memory until close or a ten-minute idle timeout. Use a separate name per task. Use stdio on Windows.
- **MCP** exposes the same engine over stdio or authenticated loopback HTTP. Keep the server private and give it only trusted clients.

```sh
wpilot --session docs open https://playwright.dev --focus "Get started"
wpilot --session docs snapshot --budget 200
wpilot --session docs history
wpilot --session docs close
```

## Controls

| Command | Behavior |
|---|---|
| `open URL`, `goto URL` | HTTP(S) navigation through DOM readiness. Use an expectation for asynchronously loaded content. |
| `snapshot`, `show`, `find "words"` | A focused accessibility view with stable @refs, states and row context. |
| `snapshot --diff`, `snapshot --full` | Changes since the last captured view, or the full unbudgeted view. |
| `click @2`, `type @3 "value"`, `select @4 "Blue"` | Target a reference, or replace it with an exact accessible name and `--role`. Old [2] syntax is accepted. |
| `check @5`, `hover @6`, `press Enter`, `wait "Saved"` | Check, hover, keyboard input, or wait for visible text. |
| `back`, `forward`, `refresh`, `scroll down 2` | Navigate or scroll. Scroll accepts up, down, top and bottom. |
| `extract --tables --focus "Travel" --limit 5` | Filter text, links, tables, forms or meta locally. Accepts `--selector`, `--budget` or `--full`. |
| `tabs`, `tab 0`, `newtab URL`, `closetab` | Tab numbers start at zero. Element references are scoped to their document. |
| `screenshot view.png` | Write a new file. MCP returns PNG image content. |
| `stats`, `history` | Session counts and estimated reply tokens, recent p50/p95 and the last ten action summaries. |
| `cancel`, `close` | Cancel a named session's outstanding work from a second command or close the browser. Use Ctrl+C in the REPL. |

### Ask for evidence

The `--expect` option accepts exact visible text or a single JSON condition. For machine clients use the same value as `expect`.

```json
{"op":"click","name":"Next","role":"button","expect":{"heading":"Page 2"}}
```

Other forms are `{"url":"https://example.org/complete"}`, `{"field":3,"value":"Blue"}`, `{"checked":4,"is":true}`, `{"role":"row","count":5}` and `{"download":true}`. Downloads are temporary and verified on completion. A URL check verifies the address only. Use a visible receipt to verify application-level success.

- **verified** means the requested condition was observed. Actions reject an already-satisfied condition before dispatch. Navigation and explicit waits check the destination state.
- **ok** acknowledges a read or dispatch. Without a condition, an async change can still be pending.
- **failed** indicates a validation, target or execution error. **unconfirmed** means the outcome is uncertain. Inspect the current page before retrying a write. The engine never automatically replays a submitted action.
- Stale refs fail by default. For reversible actions only, `--recover` with an expectation allows a unique equivalent control from the last view in the same document, matching role, label, context and state. Links are excluded. Use this only when equivalent labels imply the same action.

### Reusable workflows

Save an array as `workflow.json` and use `wpilot --session docs open https://playwright.dev` followed by `wpilot --session docs run --file workflow.json`. A workflow can include navigation as its first step. The parser also accepts quoted multiline commands. Each sequence is validated before execution and stops at the first error or uncertain result. Completed actions are not rolled back. Click and press steps require expectations. Keep secrets out of files and command lines.

```json
[
  {"op":"navigate","url":"https://playwright.dev/","focus":"Get started"},
  {"op":"click","name":"Get started","role":"link","expect":{"url":"https://playwright.dev/docs/intro"}},
  {"op":"extract","type":"text","focus":"Installation","limit":3}
]
```

### Context and privacy

Default view budget is 300 tokens, configurable from 16 to 32,000. The estimator uses o200k_base. Budgets apply to the text of each view, excluding protocol wrappers, images, other tools and model reasoning. The engine rechecks live browser state and caches the last compact projection per document. Fields omit typed values. Page text, links, screenshots, titles and extraction can still include sensitive data. Treat every page as untrusted input. Alerts and dialogs receive priority. Review unsummarized content before consequential actions.

Ranking normally uses local term matching. For optional model ranking set `WEBPILOT_LOCAL_MODEL` to an installed local Ollama model and use `snapshot --focus "invoice total" --rank`. This sends your query and up to 100 candidate labels to the loopback service on port 11434. Its output can only prioritize IDs. No fallback to a cloud API is configured. Use a trusted local-only model. The service is optional and has a three-second deadline.

### MCP setup

Example client configuration after linking the package:

```json
{"mcpServers":{"webpilot":{"command":"wpilot","args":["--mcp"]}}}
```

Use `web_navigate`, `web_snapshot`, `web_click`, `web_type`, `web_select`, `web_wait`, `web_extract`, `web_run` and `web_stats`. Tools use the operation names above prefixed with `web_`. Send numeric `elementId` or `name` and `role`. Pass `steps` to web_run. For HTTP set a random secret of at least 24 characters in WEBPILOT_TOKEN and use `--mcp-port 8787`. Connect to http://127.0.0.1:8787/mcp with a bearer token. Each initialized session gets an isolated engine. Browser origins are rejected. This is a local developer tool with network access, not a sandbox for arbitrary users.

### Compact MCP for token-sensitive clients

Pass `--mcp --compact` or add `--compact` to HTTP mode. Only `web_step` and `web_help` are advertised. Use `web_step` with `{"op":"navigate","args":{"url":"https://playwright.dev","focus":"Get started"}}` and request detailed argument schemas as needed with `web_help` and `{"op":"click"}`. The standard and compact interfaces share validation and execution. The full tool list remains the default for clients that prefer typed parameters.

### Upgrading from v1

Update automation to parse @refs and compact replies. Use `snapshot --full` to expand a view. Check is idempotent. HTTP no longer shares a global browser. JavaScript evaluation and page source are disabled on MCP and named sessions. Trusted local CLI users can explicitly enable both with `--allow-eval`. Version 2 requires a newer Node and Playwright.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run e2e
npm run perf
npm run verify:package
```

See the [benchmark method and results](docs/benchmarks.md) and [eight review areas](docs/audits.md). The CI suite uses local fixtures. Public-site benchmarks are opt-in.

MIT
