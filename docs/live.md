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

[Compare complete workflows](benchmarks.md) with Playwright, Puppeteer and Agent Browser. The guide separates browser-library timings from agent calls, including the cost of verification and the size of tool replies.
