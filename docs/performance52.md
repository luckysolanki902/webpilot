# Where the time went in Webpilot 5.2

The [development run](benchmarks52.md) and [release run](measurements52.md) used public sites at different times. These are observed medians in milliseconds. Changes in network and browser load affect both clients. The differences between runs cannot isolate the effect of a code change.

| Workload | Earlier Webpilot | Release Webpilot | Direct Playwright in release run |
|---|---:|---:|---:|
| Open and follow a link | 922.34 | 862.29 | 854.57 |
| Queued user, run 1 | 1,432 | 1,331 | 1,305 |
| Queued user, run 2 | 2,075 | 1,302 | 1,378 |
| Select a file | 58.35 | 20.74 | 11.96 |
| Answer a prompt | 100.61 | 94.71 | 50.08 |
| PDF with client defaults | 254.57 | 225.82 | 46.77 |

## Navigation and queueing

The median user in the first release run waited 157 ms for a slot. The median open took 863 ms and the median text read took 8.47 ms. The second run measured 161 ms, 882 ms and 7.43 ms respectively. The same reads with 5.0.1 took 12.57 and 16.35 ms. These medians come from different jobs and cannot be added to reconstruct one user's latency.

The SDK now validates and copies a command before enqueueing it once. Transport inputs still go through schema validation. Snapshot work overlaps title and page reads. For a single, mounted text target, pooled Chromium sessions can reuse the page's prepared isolated world. The [reader](../src/core/fast.ts) falls back to Playwright for a missing or ambiguous target, a large document, shadow DOM or unsupported selectors. This matters because [Playwright locators](https://playwright.dev/docs/locators#locate-in-shadow-dom) can find elements across open shadow roots.

The benchmark still uses a fresh [browser context](https://playwright.dev/docs/browser-contexts) per job. It does not share an account's cookies to improve queue times. Capacity stays at two slots per four arrivals. Full navigation includes the destination check. A successful URL change can precede [page hydration](https://playwright.dev/docs/navigations#hydration), so applications should also assert the expected application state before making an edit.

## File and dialog checks

A separate [instrumented run](../bench/sdk52-phases.json) measured six samples per action with fresh contexts. These numbers include instrumentation overhead and are separate from the release comparison.

| Operation | Median total | Median time inside selected calls |
|---|---:|---|
| Select a file | 18.88 ms | Lookup 10.29 ms, owner frame 5.73 ms, set files 2.24 ms, readback 0.45 ms |
| Prompt | 88.37 ms | Lookup 17.28 ms, trial 39.74 ms, click 35.12 ms |
| PDF | 234.74 ms | Chromium print 230.94 ms, stream read 2.12 ms, close 0.23 ms |

[File actions](../src/core/files.ts) resolve an attached element with a strict main-frame lookup and wait if it has not appeared yet. The action pins that element and verifies the file names and sizes after selection. A successful file selection cannot establish that the site received the upload.

For prompts, the owner check overlaps the trial click. A [trial](https://playwright.dev/docs/api/class-locator#locator-click) checks readiness without firing the action. [Playwright checks stability](https://playwright.dev/docs/actionability#stable) across animation frames. The extra trial prevents the handler from accepting a matching prompt while the trigger is disabled. After that check the handler must be ready [before the real click](https://playwright.dev/docs/dialogs). A different same-origin script could still open a matching dialog during the click. The independent check verifies the resulting page text.

## A closer PDF comparison

The default comparison asks both clients for Letter output. Webpilot streams the result with a 4 MiB cap, calculates SHA-256 as chunks arrive, and includes base64 when requested. It borrows the tab's existing DevTools connection when available. The [Chromium protocol](https://github.com/ChromeDevTools/devtools-protocol/blob/master/json/browser_protocol.json) supports a stream handle. Using 512 KiB reads reduces the number of calls needed for larger documents. Most of the delay in the diagnostic run occurred inside Chromium before the first byte was read.

[Playwright's default PDF settings](https://playwright.dev/docs/api/class-page#page-pdf) use zero margins and leave accessibility tagging off. Its [printer implementation](https://github.com/microsoft/playwright/blob/main/packages/playwright-core/src/server/chromium/crPdf.ts) sets those options explicitly. Our tested Chromium build returned tagged PDFs with the browser's default margins. The default comparison also returns a raw buffer from Playwright.

The [additional comparison](../bench/sdk52-print.json) requested 1 cm margins and tagged PDF from Playwright and included the same encoding and digest work in both timers. We alternated the first client each round. Each result had three pages, 189,866 bytes, a structural tree marker, a valid digest and a PDF end marker. These checks do not establish pixel equivalence or certify accessibility.

| Matched PDF output | Median | Range | Faster pairs |
|---|---:|---:|---:|
| Webpilot 5.2 | 138.26 ms | 40.78–285.02 ms | 3/6 |
| Playwright | 155.00 ms | 34.84–299.71 ms | 3/6 |

Both distributions have a wide gap between slow and fast samples. Their medians fall inside that gap. Neither comparison establishes a stable advantage or explains all of the browser's print delay. The standard release results remain unchanged.

## Reproduce the diagnostics

Follow the [release setup](measurements52.md#reproduce), then run from the repository root. The diagnostic scripts visit public demo pages without submitting forms. The load test uses only loopback.

```sh
node bench/phases52.mjs > bench/runs/phases.json
node bench/print52.mjs > bench/runs/print.json
WAVES=50 node scripts/load52.mjs > bench/runs/load.json
```
