# Browser benchmarks

Opening a form and checking the completed draft took **259.43 ms** at the median in Webpilot 5.3, **241.02 ms** in Playwright and **322.34 ms** in Puppeteer. On an open page, the same edits took 9.66, 23.08 and 91.97 ms respectively. These measurements use warm Node.js sessions.

## Reading the results

For browser libraries, compare the [SDK measurements](#form-edits-and-navigation-without-queueing). For an agent that discovers fields and checks its work through tools, use the [Agent Browser and Webpilot MCP comparison](#agent-browser-and-webpilot-mcp). The tool calls include extra work, so the two experiments use separate timers.

Choose the workflow that matches your application. The tables report median / p95 in milliseconds unless indicated otherwise. With six or 16 samples, p95 is the slowest observation. Displayed pass counts cover correctness checks. A faster response only helps if the resulting state is correct.

**Session lifetime matters.** The library test visits other pages before filling a form. A new process can spend extra time loading the tokenizer for its first detailed receipt. See [how to measure first-use latency](https://webpilot.luckysolanki.com/performance/#measure-the-first-fill).

**Concurrency changes the result.** Direct Playwright completed more verified jobs per second and had lower p95 user latency in both queued runs. The first run measured 6.14 seconds for Webpilot and 3.31 seconds for Playwright at p95. The second measured 4.40 and 4.18 seconds respectively.

## Form edits and navigation without queueing

The [library test](../bench/sdk31.mjs) rotates client order for eight rounds. Each client visits two form pages and follows two links per round. The form timer includes an immediate readback. Webpilot uses a batch with `stableMs: 0`. Playwright and Puppeteer fill fields sequentially. For navigation, the client follows the Login or Checkboxes link and waits for the destination URL and DOMContentLoaded. A separate URL and DOM check runs 100 ms after the timer stops. No form was submitted.

| Client | Fill | Open and fill | Follow link | Open and follow | Passed |
|---|---:|---:|---:|---:|---:|
| Webpilot 5.3 | 9.66 / 20.85 | 259.43 / 878.16 | 589.58 / 1,460.45 | 884.86 / 6,115.75 | 32/32 |
| Playwright | 23.08 / 35.40 | 241.02 / 817.19 | 598.68 / 3,296.18 | 894.00 / 4,052.45 | 32/32 |
| Puppeteer | 91.97 / 119.17 | 322.34 / 1,262.70 | 630.96 / 1,272.46 | 951.65 / 4,140.89 | 32/32 |

### Form timings by site

Each row shows the median in milliseconds for eight trials per client. Page opening includes network time through DOMContentLoaded. The total measures each complete visit, so the two stage medians need not add up to the total.

| Site and stage | Webpilot 5.3 | Playwright | Puppeteer |
|---|---:|---:|---:|
| HTTPBin · open | 318.73 | 269.62 | 314.03 |
| HTTPBin · fill and check | 9.66 | 22.67 | 115.04 |
| HTTPBin · total | 328.23 | 291.82 | 431.02 |
| Selenium · open | 74.86 | 72.90 | 64.50 |
| Selenium · fill and check | 10.22 | 23.66 | 68.15 |
| Selenium · total | 83.38 | 93.77 | 134.25 |

Webpilot took longer than Playwright to open and fill the form in eight of 16 pairs. Seven of those eight came from HTTPBin. Page opening took longer in all eight, while field editing was faster in all eight. Browser connections stayed with the same client. The samples cannot separate the effects of the site, network and client.

### Matched timings

Each cell counts the trials in which Webpilot took less time than the named client on the same task and round. All 16 trials per task for each client passed the correctness checks.

| Other client | Fill | Open and fill | Follow link | Open and follow |
|---|---:|---:|---:|---:|
| Playwright | 15/16 | 8/16 | 12/16 | 10/16 |
| Puppeteer | 16/16 | 16/16 | 14/16 | 12/16 |

## Agent Browser and Webpilot MCP

Both clients opened the same public forms, located the fields from a page observation, wrote synthetic drafts and read back every value. Webpilot MCP used a batch and a separate verification call. Agent Browser filled fields individually and checked the values with a page expression. Neither client submitted a form.

| Agent client | Verified | Median / p95 (ms) | Median / p95 reply tokens |
|---|---:|---:|---:|
| Webpilot MCP 5.3.0 | 8/8 | 447 / 1,601 | 170.5 / 182 |
| Agent Browser 0.45.1 | 8/8 | 498 / 1,083 | 279.5 / 319 |

Agent Browser finished the Selenium draft in 240 ms at the median, compared with 256 ms for Webpilot. On HTTPBin, Webpilot took 467 ms and Agent Browser took 508 ms. Webpilot used fewer reply tokens in this sample, while Agent Browser had a lower p95. With eight attempts per client, p95 is the maximum.

The [agent harness](../bench/agent54.mjs) alternated client order across four rounds per site in warm sessions with the same Chromium build. Timing starts before opening the page and ends after the readback. It includes command or MCP overhead and excludes initial browser launch. Reply tokens count only returned text using `o200k_base`. Tool schemas, prompts, model output and billing are outside this count. [Inspect all 16 trials](../bench/agent53.json).

## File, prompt and PDF workloads

These calls start on loaded pages in fresh contexts. Each cell represents six attempts. Client order rotates. Pass counts cover the two clients shown. Independent checks run outside the timer. A p95 based on six or 16 successful observations is simply the slowest observation.

| Action | Webpilot 5.3.0 | Playwright | Passed |
|---|---:|---:|---:|
| Select one file | 4.87 / 7.50 | 14.06 / 18.50 | 12/12 |
| Answer prompt | 63.97 / 69.30 | 51.46 / 65.24 | 12/12 |
| PDF, client defaults | 46.38 / 2,087.67 | 158.39 / 424.43 | 12/12 |
| PDF, matched output | 45.21 / 493.44 | 45.41 / 47.95 | 12/12 |

The upload check reads the selected file’s name, type and synthetic content on Selenium. The [prompt](https://the-internet.herokuapp.com/javascript_alerts) must produce the exact answer. Both PDF paths verify the header, end marker, size and presence of pages. Webpilot includes a digest and base64, while Playwright’s default returns a buffer. The matched test asks Playwright for 1 cm margins, tagging, digest and encoding. All matched outputs must have the same page count per round and a structural tree marker. This does not certify accessibility or visual identity.

Webpilot checks that the page still holds the file after its handlers and a zero-delay timer run. It checks that the prompt trigger is visible, enabled and unobstructed and ties the prompt to the trusted press.

## User latency with two slots and four arrivals

The [burst harness](../bench/sdk53.mjs) runs one Chromium process per client in separate Node workers. Each wave queues four jobs on two slots, with a fresh browser context per job. Each run starts with one cold wave and then six warm waves, rotating client and site order. Each warm column covers 24 jobs, including 12 drafts. Queue time ends at dispatch. Processing includes obtaining a context, opening a page, reading the target, editing if requested, independently checking the result and closing the context. Adding stage medians cannot reconstruct the median user’s experience.

### Run 1

| Measurement | Webpilot 5.3.0 | Playwright 1.66.1 |
|---|---:|---:|
| Warm checks passed | 24/24 | 24/24 |
| User latency | 1,479.00 / 6,136.27 | 1,446.48 / 3,310.88 |
| Queue | 174.72 / 1,548.64 | 196.86 / 1,398.32 |
| Processing | 957.26 / 5,215.46 | 1,001.78 / 2,664.95 |
| Acquire | 3.32 / 6.56 | 3.04 / 6.20 |
| Open | 889.37 / 5,207.93 | 932.79 / 2,646.18 |
| Read | 8.50 / 25.57 | 18.63 / 45.85 |
| Fill with 100 ms stability | 112.40 / 136.10 | 111.56 / 133.69 |
| First verified job in a wave | 940.30 / 1,022.90 | 992.48 / 1,071.58 |
| Finish all four | 5,590.62 / 6,723.84 | 2,952.35 / 10,396.56 |
| Sampled peak RSS per wave, MiB | 465.09 / 480.97 | 466.61 / 503.05 |
| Verified jobs/s | 0.807 | 0.983 |
| Raw / normalized output tokens | 408 / 180 | 84 / 180 |
| Cold wave, all four (ms) | 3,404.53 | 3,374.98 |
| Cold checks passed | 4/4 | 4/4 |

### Run 2

| Measurement | Webpilot 5.3.0 | Playwright 1.66.1 |
|---|---:|---:|
| Warm checks passed | 24/24 | 24/24 |
| User latency | 1,321.32 / 4,400.39 | 1,323.89 / 4,178.18 |
| Queue | 158.03 / 1,345.87 | 162.47 / 1,352.52 |
| Processing | 905.39 / 3,413.81 | 922.50 / 2,913.56 |
| Acquire | 2.18 / 7.22 | 2.74 / 4.03 |
| Open | 866.09 / 3,404.52 | 881.60 / 2,898.77 |
| Read | 3.12 / 19.28 | 13.72 / 25.05 |
| Fill with 100 ms stability | 110.98 / 118.35 | 110.77 / 118.03 |
| First verified job in a wave | 877.01 / 1,015.87 | 886.37 / 1,264.61 |
| Finish all four | 3,348.59 / 5,186.76 | 3,037.80 / 4,600.39 |
| Sampled peak RSS per wave, MiB | 462.36 / 477.83 | 462.77 / 504.36 |
| Verified jobs/s | 1.120 | 1.240 |
| Raw / normalized output tokens | 408 / 180 | 84 / 180 |
| Cold wave, all four (ms) | 6,326.74 | 6,474.93 |
| Cold checks passed | 4/4 | 4/4 |

The jobs read an exact target on [Selenium](https://www.selenium.dev/selenium/web/web-form.html), [HTTPBin](https://httpbin.org/forms/post), [Quotes to Scrape](https://quotes.toscrape.com/) and [The Internet](https://the-internet.herokuapp.com/). Selenium and HTTPBin receive synthetic drafts. Webpilot uses its built-in scheduler, `compactView` and `fillNamed`. Direct Playwright uses a two-slot FIFO, `innerText` and sequential field fills. Each client checks field values over 100 ms. A separate check verifies the URL, unique target, exact text, field values and browser validity. No form was submitted.

We sample the worker and descendant processes roughly every 100 ms. Shared pages can count more than once, and peaks can fall between samples. Throughput divides verified jobs by the sum of wave durations. RSS and first/last results have only six warm observations per run. One slow network response affects the whole wave.

Raw output tokens use `o200k_base` on returned text and successful form receipts. Playwright's fill call returns no text. Normalization uses the same checked-field count for both clients and adds an equivalent receipt to Playwright. These are text counts. Prompts, tool definitions, transport, images, inference and billing are outside this measurement.

## Where time goes inside 5.3

The [diagnostic](../bench/phases52.mjs) ran six more iterations per operation with timing hooks. Times for repeated calls to the same method are added within a sample. Concurrent stages overlap. Totals include SDK validation, browser work and receipt creation. Dashes indicate a method was not observed in that operation.

| Measured call | File | Prompt | PDF |
|---|---:|---:|---:|
| `Page.getFrameTree` | 0.71 / 1.27 | 3.87 / 10.53 | — |
| `Page.createIsolatedWorld` | 0.86 / 1.12 | 11.55 / 14.22 | — |
| `Runtime.evaluate` | 0.50 / 0.56 | 0.71 / 1.15 | — |
| `Runtime.callFunctionOn` | 1.99 / 3.47 | 1.81 / 3.29 | — |
| `Runtime.releaseObject` | 0.44 / 0.82 | 0.30 / 0.34 | — |
| **Whole call** | 5.06 / 9.52 | 62.93 / 72.06 | 48.73 / 306.75 |
| `Runtime.addBinding` | — | 1.49 / 1.91 | — |
| `lookup` | — | 21.29 / 28.85 | — |
| `ownerFrame` | — | 8.68 / 10.59 | — |
| `click` | — | 30.26 / 38.96 | — |
| `Runtime.removeBinding` | — | 0.56 / 0.95 | — |
| `Page.printToPDF` | — | — | 43.96 / 299.29 |
| `IO.read` | — | — | 2.90 / 3.88 |
| `IO.close` | — | — | 0.27 / 0.58 |

## Loopback profile

Public timings include the network, which varies more than the clients do. The [loopback profile](../bench/local53.mjs) serves one small local page and runs every phase in a fresh context, 60 times per client with rotating order. Both PDF paths use 1 cm margins, tagging, digest and base64. The form check has no stability window. An independent check reads the fields, file and prompt answer outside the timers.

| Phase | Webpilot 5.3.0 | Playwright |
|---|---:|---:|
| Acquire a context | 1.17 / 1.76 | 1.10 / 1.58 |
| Create a page and open | 38.25 / 45.97 | 38.17 / 43.77 |
| Read one target | 10.55 / 11.88 | 14.55 / 16.65 |
| Fill three fields and check | 3.75 / 4.20 | 6.18 / 8.19 |
| Select a file | 2.06 / 2.73 | 1.41 / 3.46 |
| Answer a prompt | 41.39 / 51.94 | 29.13 / 35.49 |
| PDF, matched output | 5.94 / 6.93 | 5.52 / 6.66 |
| Follow a link | 36.57 / 39.86 | 35.93 / 38.15 |
| Close | 1.69 / 2.90 | 1.79 / 2.81 |
| **All phases** | 143.00 / 157.58 | 133.93 / 151.50 |

## Cold, warm and reserved starts

Each of 24 rounds per client starts a new browser process and times acquire, open and read on a one-line local page. It then repeats the visit in a fresh context, and once more after opening one unused page during idle time. Webpilot reserves that page with `warmPages: 1` and an explicit `prime()`. Playwright opens an equivalent page in advance. Cold runs still benefit from the operating system's file cache. The [start benchmark](../bench/cold53.mjs) also samples browser memory before and after reserving.

| Measurement | Webpilot 5.3.0 | Playwright |
|---|---:|---:|
| New browser process (ms) | 150.82 / 189.78 | 151.24 / 163.66 |
| Fresh context (ms) | 47.36 / 65.10 | 50.67 / 69.67 |
| Reserved page (ms) | 16.57 / 19.00 | 21.60 / 26.08 |
| Idle browser RSS (MiB) | 186.30 / 190.80 | 190.70 / 191.10 |
| RSS with one reserved page (MiB) | 262.60 / 267.00 | 267.00 / 267.40 |

Reserving is opt-in because each unused page holds memory until checkout. A reserved context is used once and never passes between accounts.

## Queued load test

The [load test](../scripts/load53.mjs) sends 16 jobs at once to 8 slots on loopback, for 50 waves. Each job opens a page, reads a target, fills a draft, selects a file, answers a prompt, waits for a client-side route to hold, prints a PDF and follows a link. The same page is shared by all users and each job must see only its own values. One upload per job goes to a control that discards the file, which must be refused as unconfirmed.

| Measurement | Result |
|---|---:|
| Jobs verified | 800/800 |
| Discarded uploads refused | 800/800 |
| Contexts closed | 800/800 |
| Overflow jobs refused, queued jobs cancelled | 50/50, 50/50 |
| Queue, median / p95 (ms) | 4.47 / 684.70 |
| Processing, median / p95 (ms) | 550.13 / 711.80 |
| Total, median / p95 (ms) | 790.76 / 1,365.37 |
| Verified jobs/s | 13.71 |
| Node heap after first and last wave (MiB) | 44.09 / 42.99 |

## Reproduce

The library, browser action and queue tests ran on Apple Silicon macOS with Node 22.17.0, Chromium 161.0.8219.4, Playwright 1.66.1 and Puppeteer 26.3.0, using a 1440 × 900 viewport. No model calls were made. The complete raw files retain the internal control runs. Only the clients named in each table contribute to its counts.

[Burst run 1](../bench/sdk53-public.json) · [Burst run 2](../bench/sdk53-repeat.json) · [Library trials](../bench/sdk53-libraries.json) · [Browser actions](../bench/sdk53-actions.json) · [Phase timings](../bench/sdk53-phases.json) · [Loopback profile](../bench/sdk53-local.json) · [Cold and warm starts](../bench/sdk53-cold.json) · [Load test](../bench/sdk53-load.json)

To check the agent results offline, run `node bench/agent54.mjs --check bench/agent53.json` from the repository root after installing both lockfiles. For a fresh comparison, create `bench/runs` with `mkdir -p bench/runs`. Set `WP_CHROMIUM` to the absolute path of the shared Chrome headless shell and `WEBPILOT_BIN` to the installed Webpilot 5.3.0 `dist/index.js`. Run `node bench/agent54.mjs`.

To check the saved library measurements offline, start from the [tested checkout](https://github.com/luckysolanki902/webpilot/tree/c7a7009bca9cdbdfd47af1fa7f1e110282048ccf) and install both lockfiles. These commands read the existing samples.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npm run build
node bench/sdk53.mjs --check
node bench/report31.mjs bench/sdk53-libraries.json
node bench/local53.mjs --check
node bench/cold53.mjs --check
```

For a fresh run, use the [original reproduction instructions](https://github.com/luckysolanki902/webpilot/blob/c7a7009bca9cdbdfd47af1fa7f1e110282048ccf/docs/measurements53.md#reproduce) with the same browser build. Report all attempts. Public-site performance varies with server response time, connection reuse and machine load.
