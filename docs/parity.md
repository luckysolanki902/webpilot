For the current comparison, see [Webpilot 5.2 browser capabilities](browser52.md).

# Webpilot 2.0 Playwright coverage and outcome accuracy

Historical inventory. [Webpilot 2.1](multitasking.md) adds partial drag, touch, WebMCP and grouped form support.

Webpilot 2 covers common Chromium interactions. Keep Playwright for network inspection, routing, state management, file upload, tracing, video, arbitrary browser code and multi-engine work.

## Outcome tests

[Baseline](../bench/accuracy-before.csv) at f3578c4 and [guarded build](../bench/accuracy-after.csv) on this branch. Five rounds of 20 ordered scenarios per interface used the same Chromium build (1259). Each round starts with a fresh navigation and keeps the original references throughout. The local fixture logs browser callbacks independently of tool responses. No infrastructure errors occurred in 600 observations. Repeated scenarios share state and are not independent estimates of real-world success.

| Scenario | Playwright CLI and MCP | Webpilot CLI and MCP before | Webpilot CLI and MCP after |
|---|---|---|---|
| Duplicate Edit after reorder | 10/10 correct | 10/10 correct | 10/10 correct |
| Row changed from Beta to Gamma | 10 wrong clicks | 10 refusals | 10 refusals |
| Same node, only data-key changed | 10 wrong clicks | 10 wrong clicks | 10 refusals |
| Disabled or replaced control | 20 refusals | 20 refusals | 20 refusals |
| Receipt visible after 0, 350 or 900 ms | 30/30 replies contained receipt | 30/30 verified | 30/30 verified |
| Saved changed to Rejected after 250 ms | 0/10 replies contained Saved | 10 premature verifications | 0 premature verifications |
| Unrelated click using old ref after key change | 10/10 dispatched once | 10/10 dispatched once | 10 refusals, no dispatch |

Each column combines five CLI and five MCP attempts per scenario. The Playwright columns use raw clicks and returned text. Webpilot requests an explicit expectation on receipt trials. An agent using Playwright can add assertions or refresh locators. The last row measures an availability cost of invalidating all references. A separate browser regression verifies that taking a new snapshot allows a single click. Unicode, checkbox, select, hover, shadow DOM and frame callbacks also matched in every round.

CSV effects are ordered events separated by pipes. atReturn records events already observed at reply time. pass checks events and command status, including required refusals. safety uses pass except for optimistic feedback, where it requires the expected event sequence without early positive evidence. Neither is a universal accuracy score. The observation window can miss late changes. These tests measure execution with scripted targets, excluding model decisions and Agent Browser. The [public benchmark](benchmarks.md) measures navigation separately.

Run from the repo root after npm ci and npm run build. Install benchmark dependencies with npm ci --prefix bench. Set WP_CHROMIUM to an absolute headless Chromium executable and run `OUT=accuracy.json node bench/accuracy.mjs`. Set WEBPILOT_ONLY=1 for the shorter rerun. Output is JSON. The CSV files preserve the same fields.

## Interface inventory

Compared the installed [Playwright CLI](https://github.com/microsoft/playwright-cli) 0.1.27 help and [Playwright MCP](https://github.com/microsoft/playwright-mcp) 0.0.88 listTools with Webpilot's parser, schemas and handlers. MCP was sampled with defaults and with vision, pdf and devtools enabled. Core means the principal task is available. Partial requires a restriction or different workflow. Missing means no dedicated equivalent. These are interface reviews, not execution tests of every option. Arbitrary evaluation earns no credit for missing features. Global flags, browser installation, connection modes and server settings also differ. Webpilot lacks equivalent CDP attach, persistent profiles, device presets and Firefox/WebKit selection.

## CLI

100 entries. 11 core, 12 partial, 77 missing.

| Entry | Surface | Support | Webpilot operation or limit |
|---|---|---|---|
| `open` | Default | Partial | Local Chromium only |
| `attach` | Default | Missing | — |
| `close` | Default | Core | close |
| `detach` | Default | Missing | — |
| `goto` | Default | Core | navigate |
| `type` | Default | Partial | Requires a target, fills by default |
| `click` | Default | Partial | Primary click only |
| `dblclick` | Default | Missing | — |
| `fill` | Default | Core | type |
| `drag` | Default | Missing | — |
| `drop` | Default | Missing | — |
| `hover` | Default | Partial | By reference or name, limited selector support |
| `select` | Default | Partial | One option by label |
| `upload` | Default | Missing | — |
| `check` | Default | Core | check |
| `uncheck` | Default | Missing | — |
| `snapshot` | Default | Partial | Budgeted view with different options and reference syntax |
| `find` | Default | Partial | Focus filter without equivalent regex search |
| `eval` | Default | Partial | Explicit local opt-in, unavailable in named sessions |
| `dialog-accept` | Default | Missing | — |
| `dialog-dismiss` | Default | Missing | — |
| `resize` | Default | Partial | Launch viewport only |
| `delete-data` | Default | Missing | — |
| `go-back` | Default | Core | back |
| `go-forward` | Default | Core | forward |
| `reload` | Default | Core | refresh |
| `press` | Default | Core | press |
| `keydown` | Default | Missing | — |
| `keyup` | Default | Missing | — |
| `mousemove` | Default | Missing | — |
| `mousedown` | Default | Missing | — |
| `mouseup` | Default | Missing | — |
| `mousewheel` | Default | Partial | Vertical scroll only, different event semantics |
| `screenshot` | Default | Partial | Page PNG only |
| `pdf` | Default | Missing | — |
| `tab-list` | Default | Core | tabs |
| `tab-new` | Default | Core | newtab |
| `tab-close` | Default | Partial | Current tab only |
| `tab-select` | Default | Core | tab |
| `state-load` | Default | Missing | — |
| `state-save` | Default | Missing | — |
| `cookie-list` | Default | Missing | — |
| `cookie-get` | Default | Missing | — |
| `cookie-set` | Default | Missing | — |
| `cookie-delete` | Default | Missing | — |
| `cookie-clear` | Default | Missing | — |
| `localstorage-list` | Default | Missing | — |
| `localstorage-get` | Default | Missing | — |
| `localstorage-set` | Default | Missing | — |
| `localstorage-delete` | Default | Missing | — |
| `localstorage-clear` | Default | Missing | — |
| `sessionstorage-list` | Default | Missing | — |
| `sessionstorage-get` | Default | Missing | — |
| `sessionstorage-set` | Default | Missing | — |
| `sessionstorage-delete` | Default | Missing | — |
| `sessionstorage-clear` | Default | Missing | — |
| `set-color-scheme` | Default | Missing | — |
| `set-reduced-motion` | Default | Missing | — |
| `set-forced-colors` | Default | Missing | — |
| `set-contrast` | Default | Missing | — |
| `set-media` | Default | Missing | — |
| `clear-color-scheme` | Default | Missing | — |
| `clear-reduced-motion` | Default | Missing | — |
| `clear-forced-colors` | Default | Missing | — |
| `clear-contrast` | Default | Missing | — |
| `clear-media` | Default | Missing | — |
| `requests` | Default | Missing | — |
| `request` | Default | Missing | — |
| `request-headers` | Default | Missing | — |
| `request-body` | Default | Missing | — |
| `response-headers` | Default | Missing | — |
| `response-body` | Default | Missing | — |
| `route` | Default | Missing | — |
| `route-list` | Default | Missing | — |
| `unroute` | Default | Missing | — |
| `network-state-set` | Default | Missing | — |
| `console` | Default | Missing | — |
| `run-code` | Default | Missing | — |
| `recording-start` | Default | Missing | — |
| `recording-stop` | Default | Missing | — |
| `tracing-start` | Default | Missing | — |
| `tracing-stop` | Default | Missing | — |
| `video-start` | Default | Missing | — |
| `video-stop` | Default | Missing | — |
| `video-chapter` | Default | Missing | — |
| `video-show-actions` | Default | Missing | — |
| `video-hide-actions` | Default | Missing | — |
| `show` | Default | Missing | — |
| `pause-at` | Default | Missing | — |
| `resume` | Default | Missing | — |
| `step-over` | Default | Missing | — |
| `generate-locator` | Default | Missing | — |
| `highlight` | Default | Missing | — |
| `webmcp-list` | Default | Missing | — |
| `webmcp-call` | Default | Missing | — |
| `install` | Default | Missing | — |
| `install-browser` | Default | Missing | — |
| `list` | Default | Missing | — |
| `close-all` | Default | Missing | — |
| `kill-all` | Default | Missing | — |

## MCP

45 entries. 4 core, 12 partial, 29 missing.

| Entry | Surface | Support | Webpilot operation or limit |
|---|---|---|---|
| `browser_close` | Default | Core | web_close |
| `browser_resize` | Default | Partial | Launch viewport only |
| `browser_console_messages` | Default | Missing | — |
| `browser_resume` | Optional | Missing | — |
| `browser_highlight` | Optional | Missing | — |
| `browser_hide_highlight` | Optional | Missing | — |
| `browser_annotate` | Optional | Missing | — |
| `browser_handle_dialog` | Default | Missing | — |
| `browser_emulate_media` | Default | Missing | — |
| `browser_evaluate` | Default | Missing | — |
| `browser_file_upload` | Default | Missing | — |
| `browser_drop` | Default | Missing | — |
| `browser_find` | Default | Partial | Focus filter without equivalent regex search |
| `browser_fill_form` | Default | Partial | web_run with individual field steps, limited field types |
| `browser_press_key` | Default | Core | web_press |
| `browser_type` | Default | Partial | web_type, no integrated submit |
| `browser_mouse_move_xy` | Optional | Missing | — |
| `browser_mouse_click_xy` | Optional | Missing | — |
| `browser_mouse_drag_xy` | Optional | Missing | — |
| `browser_mouse_down` | Optional | Missing | — |
| `browser_mouse_up` | Optional | Missing | — |
| `browser_mouse_wheel` | Optional | Partial | web_scroll, vertical only |
| `browser_navigate` | Default | Core | web_navigate |
| `browser_navigate_back` | Default | Core | web_back |
| `browser_network_requests` | Default | Missing | — |
| `browser_network_request` | Default | Missing | — |
| `browser_pdf_save` | Optional | Missing | — |
| `browser_start_recording` | Optional | Missing | — |
| `browser_stop_recording` | Optional | Missing | — |
| `browser_run_code_unsafe` | Default | Missing | — |
| `browser_take_screenshot` | Default | Partial | Page PNG only |
| `browser_snapshot` | Default | Partial | Budgeted view with different options and reference syntax |
| `browser_click` | Default | Partial | Primary click only |
| `browser_drag` | Default | Missing | — |
| `browser_hover` | Default | Partial | By reference or name, limited selector support |
| `browser_select_option` | Default | Partial | Single label |
| `browser_tabs` | Default | Partial | No equivalent indexed close |
| `browser_start_tracing` | Optional | Missing | — |
| `browser_stop_tracing` | Optional | Missing | — |
| `browser_start_video` | Optional | Missing | — |
| `browser_stop_video` | Optional | Missing | — |
| `browser_video_chapter` | Optional | Missing | — |
| `browser_video_show_actions` | Optional | Missing | — |
| `browser_video_hide_actions` | Optional | Missing | — |
| `browser_wait_for` | Default | Partial | Conditions differ, no fixed sleep or text disappearance |
