# Browser benchmarks

In warm sessions, opening a form and checking the draft took **249.69 ms** at the median with Webpilot 5.4, **255.92 ms** with Playwright and **411.23 ms** with Puppeteer. In a new process, the first Webpilot edit alone took **28.75 ms** with immediate readback or **133.63 ms** with the default stability check.

## Reading the results

Choose the timer closest to your application. The [first visit](#first-visit-to-a-form) includes a fresh browser. The [library test](#form-edits-and-navigation-without-queueing) reuses a tab. The [agent test](#agent-browser-and-webpilot-mcp) includes tool calls. The [queue test](#user-latency-with-two-slots-and-four-arrivals) includes waiting for a slot.

Times are **median / p95 in milliseconds** unless labeled otherwise. With fewer than 20 observations, nearest-rank p95 is the slowest observation. Public-site results vary with network and renderer load. Counts show verified outcomes for the clients displayed.

## First visit to a form

The [first-fill test](../bench/first54.mjs) starts a fresh Node process and Chromium browser for each visit. Six visits per client and mode used two fields on Selenium and six used three on HTTPBin. Each mode passed all 12 checks per client. A separate reference encoder confirmed the exact token counts of all 24 Webpilot receipts.

| Median / p95 (ms) | Webpilot 5.4 | Playwright 1.66.1 |
|---|---:|---:|
| First fill · immediate | 28.75 / 33.17 | 45.37 / 57.32 |
| First fill · default | 133.63 / 140.32 | 146.79 / 155.15 |
| Launch through first fill · immediate | 1,000.11 / 1,108.45 | 868.31 / 1,159.51 |
| Launch through first fill · default | 1,133.78 / 11,726.12 | 1,179.05 / 4,042.51 |

**Immediate readback.** Webpilot finished 5 of 12 first edits in under 25 ms. All five were on Selenium. Its median first edit was 19.08 ms on Selenium and 30.36 ms on HTTPBin. The faster edit did not translate into a faster overall median from launch. Playwright completed that workflow in 868.31 ms, compared with 1,000.11 ms for Webpilot.

**Default verification.** Webpilot monitors the filled values for 100 ms. The Playwright comparison reads the values, waits 100 ms and checks again. A Webpilot page open took 11.42 seconds in the slowest visit, accounting for most of its 11.73-second total.

The fill timer starts after DOMContentLoaded and includes immediate verification and any configured stability window. The launch timer starts after SDK import and includes browser setup, navigation and the fill. An independent check verifies the URL, unique field names, exact values, validity and ARIA validation state 100 ms after each timer stops. No form was submitted.

[Immediate visits](../bench/sdk54-first.json) · [Default visits](../bench/sdk54-default.json) · [Measure the first fill](https://webpilot.luckysolanki.com/performance/#measure-the-first-fill)

## Form edits and navigation without queueing

The [library test](../bench/sdk31.mjs) rotates client order for eight rounds. Each client visits two form pages and follows two links per round. The form timer includes an immediate readback. Webpilot uses a batch with `stableMs: 0`. Playwright and Puppeteer fill fields sequentially. For navigation, the client follows the Login or Checkboxes link and waits for the destination URL and DOMContentLoaded. A separate URL and DOM check runs 100 ms after the timer stops. No form was submitted.

| Client | Fill | Open and fill | Follow link | Open and follow | Passed |
|---|---:|---:|---:|---:|---:|
| Webpilot 5.4 | 7.50 / 21.94 | 249.69 / 964.95 | 442.63 / 1,276.23 | 853.61 / 2,969.20 | 32/32 |
| Playwright | 23.86 / 32.02 | 255.92 / 894.47 | 445.10 / 1,161.62 | 885.52 / 2,361.53 | 32/32 |
| Puppeteer | 92.66 / 111.24 | 411.23 / 961.28 | 607.83 / 1,668.57 | 977.63 / 2,991.58 | 32/32 |

### Form timings by site

Each row shows the median in milliseconds for eight trials per client. Page opening includes network time through DOMContentLoaded. The total measures each complete visit, so the two stage medians need not add up to the total.

| Site and stage | Webpilot 5.4 | Playwright | Puppeteer |
|---|---:|---:|---:|
| HTTPBin · open | 313.68 | 272.71 | 317.45 |
| HTTPBin · fill and check | 7.20 | 23.48 | 104.44 |
| HTTPBin · total | 320.88 | 296.08 | 420.49 |
| Selenium · open | 76.99 | 81.50 | 71.68 |
| Selenium · fill and check | 14.72 | 27.90 | 82.57 |
| Selenium · total | 90.74 | 103.97 | 148.37 |

All 16 Webpilot edits on open pages finished in under 25 ms. In seven of the 16 paired visits, Playwright completed the full workflow sooner. All seven were on HTTPBin, where opening the page took longer for Webpilot in those rounds. Each client retained its own browser connections, so the test cannot isolate the source of the delay.

### Matched timings

Each cell counts the trials in which Webpilot took less time than the named client on the same task and round. All 16 trials per task for each client passed the correctness checks.

| Other client | Fill | Open and fill | Follow link | Open and follow |
|---|---:|---:|---:|---:|
| Playwright | 16/16 | 9/16 | 7/16 | 9/16 |
| Puppeteer | 16/16 | 15/16 | 15/16 | 14/16 |

## Agent Browser and Webpilot MCP

Both clients opened the same public forms, located the fields from a page observation, wrote synthetic drafts and read back every value. Webpilot MCP used a batch and a separate verification call. Agent Browser filled fields individually and checked the values with a page expression. Neither client submitted a form.

| Agent client | Verified | Median / p95 (ms) | Median / p95 reply tokens |
|---|---:|---:|---:|
| Webpilot MCP 5.4.0 | 8/8 | 437 / 991 | 170.5 / 182 |
| Agent Browser 0.45.1 | 8/8 | 418 / 966 | 279.5 / 319 |

Agent Browser had lower overall median and p95 latency. Webpilot returned fewer tokens. On Selenium the median was 243 ms for Webpilot and 234 ms for Agent Browser. On HTTPBin it was 443.5 ms for Webpilot and 605 ms for Agent Browser.

The [agent harness](../bench/agent54.mjs) alternated client order across four rounds per site in warm sessions with the same Chromium build. Timing starts before opening the page and ends after the readback. It includes command or MCP overhead and excludes initial browser launch. Reply tokens count only returned text using `o200k_base`. Tool schemas, prompts, model output and billing are outside this count. [Inspect all 16 trials](../bench/sdk54-agent.json).

## File, prompt and PDF workloads

These calls start on loaded pages in fresh contexts. Each cell represents six attempts. Client order rotates. Pass counts cover the two clients shown. Independent checks run outside the timer. A p95 based on six or 16 successful observations is simply the slowest observation.

| Action | Webpilot 5.4 | Playwright | Passed |
|---|---:|---:|---:|
| Select one file | 6.72 / 152.04 | 18.79 / 38.59 | 12/12 |
| Answer prompt | 62.92 / 117.58 | 63.32 / 70.84 | 12/12 |
| PDF, client defaults | 50.47 / 286.37 | 277.26 / 434.56 | 12/12 |
| PDF, matched output | 180.13 / 585.19 | 257.53 / 322.46 | 12/12 |

The upload check reads the selected file’s name, type and synthetic content on Selenium. The [prompt](https://the-internet.herokuapp.com/javascript_alerts) must produce the exact answer. Both PDF paths verify the header, end marker, size and presence of pages. Webpilot includes a digest and base64, while Playwright’s default returns a buffer. The matched test asks Playwright for 1 cm margins, tagging, digest and encoding. All matched outputs must have the same page count per round and a structural tree marker. This does not certify accessibility or visual identity.

Webpilot checks that the page still holds the file after its handlers and a zero-delay timer run. It checks that the prompt trigger is visible, enabled and unobstructed and ties the prompt to the trusted press.

## User latency with two slots and four arrivals

The [burst harness](../bench/sdk53.mjs) runs one Chromium process per client in separate Node workers. Each wave queues four jobs on two slots, with a fresh browser context per job. Each run starts with one cold wave and then six warm waves, rotating client and site order. Each warm column covers 24 jobs, including 12 drafts. Queue time ends at dispatch. Processing includes obtaining a context, opening a page, reading the target, editing if requested, independently checking the result and closing the context. Adding stage medians cannot reconstruct the median user’s experience.

### Run 1

| Measurement | Webpilot 5.4 | Playwright 1.66.1 |
|---|---:|---:|
| Warm checks passed | 24/24 | 24/24 |
| User latency | 1,319.77 / 3,081.71 | 1,376.42 / 4,459.92 |
| Queue | 174.35 / 1,300.59 | 203.17 / 1,324.78 |
| Processing | 926.60 / 2,603.48 | 953.77 / 3,598.54 |
| Acquire | 2.76 / 6.57 | 2.62 / 5.09 |
| Open | 852.93 / 2,588.53 | 854.12 / 3,577.11 |
| Read | 7.60 / 28.06 | 20.60 / 56.53 |
| Fill with 100 ms stability | 112.71 / 118.80 | 113.77 / 133.06 |
| First verified job in a wave | 917.42 / 974.13 | 895.40 / 986.82 |
| Finish all four | 2,813.21 / 3,912.95 | 3,225.63 / 4,483.02 |
| Sampled peak RSS per wave, MiB | 510.39 / 516.95 | 491.04 / 509.91 |
| Verified jobs/s | 1.382 | 1.194 |
| Raw / normalized output tokens | 408 / 180 | 84 / 180 |
| Cold wave, all four (ms) | 6,708.63 | 3,716.59 |
| Cold checks passed | 4/4 | 4/4 |

### Run 2

| Measurement | Webpilot 5.4 | Playwright 1.66.1 |
|---|---:|---:|
| Warm checks passed | 24/24 | 24/24 |
| User latency | 1,306.36 / 3,139.12 | 1,398.35 / 8,498.63 |
| Queue | 171.00 / 1,322.09 | 189.07 / 1,405.92 |
| Processing | 921.88 / 2,429.52 | 948.52 / 6,578.34 |
| Acquire | 2.66 / 5.50 | 3.26 / 5.50 |
| Open | 875.22 / 2,416.91 | 872.19 / 6,536.13 |
| Read | 9.77 / 24.99 | 19.23 / 36.82 |
| Fill with 100 ms stability | 111.93 / 113.21 | 112.50 / 113.81 |
| First verified job in a wave | 888.95 / 1,250.09 | 917.75 / 1,000.67 |
| Finish all four | 2,811.97 / 3,288.48 | 3,014.92 / 9,099.06 |
| Sampled peak RSS per wave, MiB | 529.67 / 553.88 | 511.03 / 528.44 |
| Verified jobs/s | 1.410 | 1.021 |
| Raw / normalized output tokens | 408 / 180 | 84 / 180 |
| Cold wave, all four (ms) | 3,525.89 | 4,441.59 |
| Cold checks passed | 4/4 | 4/4 |

Webpilot had lower median and p95 user latency and higher throughput in both warm runs. Playwright used less peak memory at the median and p95. The first verified job arrived sooner with Playwright in run 1 and Webpilot in run 2.

The jobs read an exact target on [Selenium](https://www.selenium.dev/selenium/web/web-form.html), [HTTPBin](https://httpbin.org/forms/post), [Quotes to Scrape](https://quotes.toscrape.com/) and [The Internet](https://the-internet.herokuapp.com/). Selenium and HTTPBin receive synthetic drafts. Webpilot uses its built-in scheduler, `compactView` and `fillNamed`. Direct Playwright uses a two-slot FIFO, `innerText` and sequential field fills. Each client checks field values over 100 ms. A separate check verifies the URL, unique target, exact text, field values and browser validity. No form was submitted.

We sample the worker and descendant processes roughly every 100 ms. Shared pages can count more than once, and peaks can fall between samples. Throughput divides verified jobs by the sum of wave durations. RSS and first/last results have only six warm observations per run. One slow network response affects the whole wave.

Raw output tokens use `o200k_base` on returned text and successful form receipts. Playwright's fill call returns no text. Normalization uses the same checked-field count for both clients and adds an equivalent receipt to Playwright. These are text counts. Prompts, tool definitions, transport, images, inference and billing are outside this measurement.

## Where time goes inside 5.4

The [instrumented run](../bench/sdk54-phases.json) recorded six additional calls per operation. It adds repeated protocol calls within each sample. Concurrent stages can overlap. The whole call includes validation, browser work and creation of the receipt. A dash means that method was absent.

| Measured call | File | Prompt | PDF |
|---|---:|---:|---:|
| `Page.createIsolatedWorld` | 1.63 / 2.90 | 3.56 / 8.20 | — |
| `Runtime.evaluate` | 0.79 / 2.84 | 10.46 / 13.57 | — |
| `Runtime.callFunctionOn` | 2.01 / 2.60 | 2.43 / 3.79 | — |
| `Runtime.releaseObject` | 0.58 / 0.85 | 0.35 / 0.47 | — |
| **Whole call** | 5.84 / 83.98 | 59.08 / 87.90 | 50.22 / 51.88 |
| `Runtime.addBinding` | — | 10.39 / 12.98 | — |
| `lookup` | — | 20.10 / 25.58 | — |
| `ownerFrame` | — | 9.22 / 11.59 | — |
| `click` | — | 23.50 / 43.35 | — |
| `Runtime.removeBinding` | — | 0.74 / 1.59 | — |
| `Page.printToPDF` | — | — | 44.63 / 46.70 |
| `IO.read` | — | — | 2.51 / 3.41 |
| `IO.close` | — | — | 0.36 / 0.53 |

## Loopback profile

The local test removes public network latency. The [loopback profile](../bench/local53.mjs) serves one small local page and runs every phase in a fresh context, 60 times per client with rotating order. Both PDF paths use 1 cm margins, tagging, digest and base64. The form check has no stability window. An independent check reads the fields, file and prompt answer outside the timers.

| Measurement | Webpilot 5.4 | Playwright |
|---|---:|---:|
| Acquire a context | 1.56 / 1.91 | 1.51 / 1.87 |
| Create a page and open | 59.71 / 67.66 | 58.69 / 68.87 |
| Read one target | 17.25 / 18.86 | 24.32 / 25.88 |
| Fill three fields and check | 5.17 / 6.70 | 10.12 / 11.42 |
| Select a file | 3.18 / 4.76 | 2.18 / 3.43 |
| Answer a prompt | 55.18 / 58.50 | 27.24 / 38.43 |
| PDF, matched output | 9.57 / 11.55 | 8.76 / 9.83 |
| Follow a link | 34.75 / 47.60 | 33.36 / 35.58 |
| Close | 2.18 / 2.67 | 2.10 / 2.86 |
| **All phases** | 189.08 / 203.06 | 168.68 / 186.56 |

## Cold, warm and reserved starts

Each of 24 rounds per client starts a new browser process and times acquire, open and read on a one-line local page. It then repeats the visit in a fresh context, and once more after opening one unused page during idle time. Webpilot reserves that page with `warmPages: 1` and an explicit `prime()`. Playwright opens an equivalent page in advance. Cold runs still benefit from the operating system's file cache. The [start benchmark](../bench/cold53.mjs) also samples browser memory before and after reserving.

| Measurement | Webpilot 5.4 | Playwright |
|---|---:|---:|
| New browser process (ms) | 182.75 / 200.62 | 194.04 / 233.12 |
| Fresh context (ms) | 76.14 / 109.47 | 82.84 / 91.20 |
| Reserved page (ms) | 19.73 / 25.44 | 28.09 / 32.17 |
| Idle browser RSS (MiB) | 186.40 / 186.50 | 190.90 / 191.50 |
| RSS with one reserved page (MiB) | 262.70 / 262.80 | 267.20 / 267.70 |

Reserving a page shifts work to idle time and costs about 76 MiB in this test. Use each reserved context once. Never recycle it across accounts.

## Queued load test

The [local load test](../scripts/load53.mjs) sends 16 jobs to eight slots. It checks per-job field values, discarded uploads, prompts, PDF generation, navigation, cancellation and cleanup. This local workload is separate from the [public queue runs](#user-latency-with-two-slots-and-four-arrivals).

## Reproduce

The public trials ran on Apple Silicon macOS with Node 22.17.0, Chromium 161.0.8219.4, Playwright 1.66.1 and Puppeteer 26.3.0. The SDK uses exact token accounting. No model calls were made. The raw files include internal regression controls. The tables show only the listed clients.

[Library trials](../bench/sdk54-libraries.json) · [Browser actions](../bench/sdk54-actions.json) · [Queue run 1](../bench/sdk54-public.json) · [Queue run 2](../bench/sdk54-repeat.json) · [Loopback](../bench/sdk54-local.json) · [Browser starts](../bench/sdk54-cold.json)

The [release checks](../bench/sdk54-gate.json) recorded 110 of 283 performance targets met. The release proceeded with a maintainer exception. To verify the recorded measurements offline, start from the repository root with both lockfiles installed and the SDK built.

```sh
node bench/verify54.mjs
```

For a fresh live run, follow the [benchmark setup](../bench/README.md) and use the [measurement runner](../bench/run54.mjs) with a new empty output directory. Preserve every attempt, including failures. Compare only equivalent browser configurations and verification windows.
