# Webpilot reference

See [Browsers and devices](browser52.md) for browser selection, device profiles, file actions, network events, input controls, recording, JavaScript permissions and testing.

## Session commands

See [live sessions](live.md) for --stream, observe, execute and the 2.2 comparison.

For known HTML names, see [fast form input and fallback](multitasking.md#native-text-input-in-31).

See [multitasking](multitasking.md) for fill_form, parallel_read, drag, gesture, site_tools and site_call.

[Quick start](../README.md#quick-start) · [Commands](#controls) · [Expectations](#ask-for-evidence) · [Workflows](#reusable-workflows) · [MCP](#mcp-setup) · [Migration](#upgrading-from-v1)

The examples below use `wpilot` after installing the CLI. You can substitute `node dist/index.js` from the checkout. Webpilot 5.3 installs missing Chromium at first use. To preinstall full Chromium for visible windows, run `wpilot install --browser chromium --headed`.

Run `wpilot`, then type `goto https://example.org/` in the interactive prompt. For files, use [download with a new output path](files.md#save-a-download-from-the-terminal).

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

Other forms are `{"url":"https://example.org/complete"}`, `{"field":3,"value":"Blue"}`, `{"checked":4,"is":true}`, `{"role":"row","count":5}` and `{"download":true}`. The download expectation verifies completion. To keep the bytes, use `download` with `--save` in place of the click. A URL check verifies the address only. Use a visible receipt to verify application-level success.

- **verified** means the requested condition was observed. Actions reject an already-satisfied condition before dispatch. Navigation and explicit waits check the destination state.
- **ok** acknowledges a read or dispatch. Without a condition, an async change can still be pending.
- **failed** indicates a validation, target or execution error. **unconfirmed** means the outcome is uncertain. Inspect the current page before retrying a write. The engine never automatically replays a submitted action.
- If a connected element changes or loses a previously observed data-key, data-id, data-row-key or data-row-id, the next read invalidates references across the page. Take a fresh snapshot and recheck the target. This guard scans light DOM in each frame. It cannot establish identity for unmarked records or guarantee atomic dispatch.
- Plain text expectations on click, press, type, check, select and hover must persist across polls for 300 ms by default. A disappearing result returns unconfirmed. Set `--stable-ms 500` or `"stableMs":500` with an expectation to customize the interval within the timeout. Zero accepts the first observation. Structured conditions, navigation and waits default to zero. A later server rollback is still possible.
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

After linking the package, add this entry to your MCP client configuration.

```json
{"mcpServers":{"webpilot":{"command":"wpilot","args":["--mcp"]}}}
```

Use `web_navigate`, `web_snapshot`, `web_click`, `web_type`, `web_select`, `web_wait`, `web_extract`, `web_run` and `web_stats`. Tools use the operation names above prefixed with `web_`. Send numeric `elementId` or `name` and `role`. Pass `steps` to web_run. For HTTP set a random secret of at least 24 characters in WEBPILOT_TOKEN and use `--mcp-port 8787`. Connect to http://127.0.0.1:8787/mcp with a bearer token. Each initialized session gets an isolated engine. Browser origins are rejected. Only grant access to trusted clients. They can reach network resources available to this machine.

### Compact MCP for token-sensitive clients

Pass `--mcp --compact` or add `--compact` to HTTP mode. Only `web_step` and `web_help` are advertised. Use `web_step` with `{"op":"navigate","args":{"url":"https://playwright.dev","focus":"Get started"}}` and request detailed argument schemas as needed with `web_help` and `{"op":"click"}`. The standard and compact interfaces share validation and execution. The full tool list remains the default for clients that prefer typed parameters.

### Upgrading from v1

Update automation to parse @refs and compact replies. Use `snapshot --full` to expand a view. The `check` command leaves an already checked box selected. HTTP no longer shares a global browser. Named sessions and HTTP MCP disable evaluation. Trusted local stdio MCP clients can enable page JavaScript with `--allow-mcp-eval`. The local CLI uses `--allow-eval` for evaluation and page source.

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

Live site comparisons run separately from pull request checks. See the [method and raw results](benchmarks.md) and [security and reliability reviews](audits.md).
