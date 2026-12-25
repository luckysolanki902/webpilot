# Live browser sessions in Webpilot 2.2

Use a persistent Chromium session to observe a page while a command runs, receive changes under a text budget, or request PNG patches. The runtime does the local work. A client supplies the plan. There is no bundled model, microphone, OS-level input or background desktop recording.

## Try the stream

Start `node dist/index.js --stream` after building. Send one JSON object per line. Wait for the navigation result before starting the feed. Every active request needs a unique id.

```json
{"id":"page","op":"navigate","url":"https://www.selenium.dev/selenium/web/web-form.html"}
```

Send the following after navigation. Wait for the first update before editing to ensure the baseline exists.

```json
{"id":"feed","op":"observe","frames":10,"waitMs":1500,"budget":96}
{"id":"edit","op":"execute","goal":"Prepare test values","fields":{"Text input":"Sample","Textarea":"Draft","Default checkbox":true},"submit":false}
{"id":"stop","op":"cancel","target":"feed"}
```

Updates carry the originating id. A run emits step events with the index, operation and status. An observation emits update events followed by a final result. Concurrent results may arrive out of order. Duplicate active IDs and excess work receive a rejected event. The limit is 16 pending requests. The transport waits for buffered output before asking for another frame. EOF drains accepted requests. Send cancel explicitly to end a long feed early. Cancellation cannot undo work already dispatched.

The page input queue preserves keyboard, pointer and workflow order. One separate top-level parallel_read plan can run outside that queue after a page opens. Further read plans enter the regular queue. Each plan is limited to four isolated workers. A read may start before another queued operation finishes. Use run for ordered dependencies. An observation targets the current page when the request arrives. Establish that page first.

## Read semantic changes

Use web_observe on MCP, observe over JSONL or `wpilot --session demo observe '{}'` for the first view. Use the number following v in the header as after. Repeat the same focus, visual, surface and budget options. An example after receiving v17 follows.

```json
{"op":"observe","after":17,"waitMs":2000}
```

The response starts with full, delta or idle after the cursor. Idle keeps the previous cursor. Delta shows additions and removals including duplicate counts. Order-only changes are identified. A fresh baseline supersedes the previous one. Refresh the baseline after navigation, a frame loss or an omitted update. A cursor tracks one consumer per tab. Use snapshot for a fresh actionable reference list. New elements can appear before a reference has been assigned.

Mutation, input, resize, scroll, animation and transition signals wake the observer. When the document revision is unchanged, a semantic sample may reuse the previous projection for up to 500 ms. A dirty sample can still require a full accessibility read. Shadow trees, child frames, scripted properties and CSS can change without observed mutations. Periodic rechecks and explicit action expectations cover those cases. Changes between samples can be missed. Treat updates as hints. Verify consequential outcomes separately.

## Watch an editor

```json
{"id":"canvas","op":"observe","visual":true,"surface":"canvas#art","frames":40,"waitMs":1000}
```

The first image is a PNG of the region. Later frames return the smallest changed rectangle with absolute viewport coordinates in CSS pixels. Paste the patch at those coordinates. Identical frames have no image. A moving or resized region causes a fresh crop. A replaced or ambiguous target needs a new baseline. Omit surface to capture the viewport. Visual mode accepts one main-document CSS selector and a viewport of up to four million pixels. Keep it fully on screen. The sampler checks geometry before and after capture. Idle intervals grow from 80 ms to 1 second. This is adaptive sampling, without a fixed video frame rate.

The renderer captures the selected region before local comparison. Full PNG decoding and comparison still cost CPU. Visible overlays and secrets may be included. Use visual mode only on content authorized for the client. Each observed tab retains its latest baseline in process memory. No visual artifact is automatically written to disk. Image payloads are available in --stream, --agent and MCP. Human terminal output shows metadata only.

## Local execution

web_execute accepts a descriptive goal and exact field labels. Strings fill text, booleans set checkboxes and a value like `{"select":"India"}` chooses a single option by label. Fields are independent and checked together. Supply until as an array of exact new visible receipts for delayed validation. The goal is metadata. The runtime never interprets arbitrary prose or submits a form. Changes can autosave. For dependencies, recovery or explicit refs use [fill_form](multitasking.md). Grouped numeric refs share one preflight accessibility read. Each dispatch retains identity checks.

## Live comparisons

Five rounds per site with rotating client order, a common Chromium headless shell build 1259 and warmed processes on macOS arm64. Webpilot 2.1 was built from commit 50a3f66. The 2.2 trials used the development build before final visual tracking, cancellation and stream hardening. Raw files label 2.2 as Webpilot. Playwright CLI 0.1.27, Playwright MCP 0.0.88 and Agent Browser 0.45.1 used their own interfaces. Browser and client startup are excluded after initialization. CLI invocation overhead is included.

| Client | Correct | Navigation median / p95 ms | Form median / p95 ms | Median reply tokens, navigation / form |
|---|---:|---:|---:|---:|
| Webpilot 2.2 | 30/30 | 855.5 / 2,461 | 462 / 1,174 | 54 / 170.5 |
| Webpilot 2.1 | 30/30 | 804 / 2,013 | 444.5 / 986 | 54 / 170.5 |
| Playwright CLI | 30/30 | 1,981 / 3,564 | 2,083 / 2,741 | 233 / 282.5 |
| Playwright MCP | 30/30 | 1,341 / 3,184 | 848 / 1,518 | 235 / 265 |
| Agent Browser | 30/30 | 850 / 2,335 | 473.5 / 1,110 | 1,896 / 279.5 |
| OpenAI Skydive | Unmeasured | — | — | — |

Each client completed 20 exact URL checks on Quotes to Scrape, Books to Scrape, The Internet and Playwright docs plus 10 synthetic form fills on Selenium and HTTPBin. No forms were submitted. Expected field values were read back with a separate command. These are scripted task completion and repeatability checks. They do not measure autonomous planning, retries under production load or rare errors. The slowest 2.2 navigation was 14,763 ms, including 12,766 ms before target selection. Network conditions and local scheduling varied. This run provides no evidence that 2.2 uniformly speeds up existing workflows.

Reply tokens use o200k_base on harness text, including selected lines from file-backed snapshots. Local filtering to the target line yields 20 median navigation tokens for both Webpilots and 43 for Agent Browser. No model calls, request tokens, protocol envelopes, image tokens or invoice costs are included. Separately the compact MCP discovery schema measured 320 tokens versus 6,701 for all 31 tools.

### What changed in the observation loop

Six alternating rounds per version on Selenium's public web form used ten immediate idle reads followed by one read after checking the default checkbox. All 120 idle reads and 12 checked-state reads matched. Median idle read time dropped from 3.427 ms with 2.1 snapshot diff to 0.578 ms with 2.2 observe. A changed read took 3.658 ms versus 3.725 ms. Idle and changed replies rose from 2 and 18 to 3 and 19 median tokens. Timing covers the in-process read after the action. The baseline capture, action and application latency are excluded. This measures cache reuse on an unchanged page, not overall interaction speed.

[Navigation](../bench/navigation22.json) · [Forms](../bench/forms22.json) · [Observation](../bench/observe22.json) · [Eight reviews](audits.md)

### Reproduction

Build the current checkout and separately build commit 50a3f66. Run npm ci --prefix bench in the current checkout. Export WP_CHROMIUM as the absolute Chromium executable and WP_BASELINE as the absolute path to the 2.1 dist/index.js. Live benchmarks are opt-in.

```sh
ROUNDS=5 RESULTS=nav.json node bench/live.mjs
ROUNDS=5 FORMS=1 RESULTS=forms.json node bench/live.mjs
RESULTS=observations.json node bench/observe.mjs
node bench/report.mjs nav.json
node bench/report.mjs forms.json
```

### Skydive comparison protocol

[OpenAI describes Skydive](https://openai.com/index/meet-skydive/) as a desktop experience with continuous audiovisual input. No supported driver or native session was available to this harness. Published reaction speed and OSWorld results have different baselines. No Skydive values were imputed.

For an observed desktop run, use a clean test profile, record model tier and cursor speed, and repeat the same six tasks in bench/live.mjs and bench/forms.mjs five times. Use one instruction per task. Stop at the expected URL or all expected field values. Do not submit. Log failures, interventions and elapsed wall time including reasoning separately from the scripted client measurements. Mark token count unavailable unless exposed by the product.
