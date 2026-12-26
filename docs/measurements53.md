# Webpilot 5.3 on public sites

[Burst run 1](../bench/sdk53-public.json) · [Burst run 2](../bench/sdk53-repeat.json) · [Library trials](../bench/sdk53-libraries.json) · [Browser actions](../bench/sdk53-actions.json) · [Phase timings](../bench/sdk53-phases.json) · [Loopback profile](../bench/sdk53-local.json) · [Cold and warm starts](../bench/sdk53-cold.json) · [Load test](../bench/sdk53-load.json)

**368/368 comparisons passed** across all participating clients. The 180/180 loopback trials, 72/72 start trials and 18 instrumented calls are separate diagnostics and are not counted in that total. Times below are median / p95 in milliseconds unless indicated otherwise. Lower is better except for throughput, correct outcomes and wins.

**What improved.** Selecting a file on a public page fell from 25.55 to 4.87 ms at the median, against 14.06 ms for direct Playwright. Webpilot filled and checked an open form in 9.66 ms against 23.08 ms and won 15 of 16 pairs. Reads were faster than Playwright's in both burst runs. The loopback workflow took 17% less time than in 5.2.

**Where Playwright still leads.** It delivered more verified jobs per second in both burst runs, 0.983 against 0.807 and 1.240 against 1.120. Its warm p95 user latency was also lower in both. Median user latency was within 3% in both runs. Prompts remain slower, at 63.97 against 51.46 ms on the public page. On loopback, Playwright led on file selection by 0.65 ms, on prompts by 12.26 ms and on the whole workflow by 7%. Opening a page, following a link and cold starts were effectively level.

**Why throughput varies.** All 23 page opens above 2.5 seconds, across every client, were on The Internet. Eight belonged to 5.3, ten to 5.2 and five to Playwright. Everything else in those jobs took between 8 and 19 ms. One slow response holds a whole wave, so these runs cannot separate the clients on throughput. We report the results as measured.

**Costs we kept.** The upload path confirms that the page still holds the file after its handlers and a zero-delay timer run. The prompt path checks that the trigger is visible, enabled and unobstructed, and ties the prompt to that trusted press. Direct Playwright does neither. Matched PDF medians were level, while p95 depended on how recently the page had loaded.

**Earlier runs.** We discarded a development run made before the final changes. One of its 5.2 jobs timed out while opening The Internet, and 5.3 led on throughput in both of its bursts. The published runs all come from the later build and none was selected for its result. After measuring, one fix changed how a named CLI session handles a missing browser. No benchmark uses that module.

## User latency with two slots and four arrivals

The [burst harness](../bench/sdk53.mjs) runs one Chromium process per client in separate Node workers. Each wave queues four jobs on two slots, with a fresh browser context per job. Each run starts with one cold wave and then six warm waves, rotating client and site order. Each warm column covers 24 jobs, including 12 drafts. Queue time ends at dispatch. Processing includes obtaining a context, opening a page, reading the target, editing if requested, independently checking the result and closing the context. Adding stage medians cannot reconstruct the median user’s experience.

### Run 1

| Measurement | Webpilot 5.2.0 | Webpilot 5.3.0 | Playwright 1.66.1 |
|---|---:|---:|---:|
| Warm checks passed | 24/24 | 24/24 | 24/24 |
| User latency | 1,446.76 / 6,487.58 | 1,479.00 / 6,136.27 | 1,446.48 / 3,310.88 |
| Queue | 210.66 / 1,365.71 | 174.72 / 1,548.64 | 196.86 / 1,398.32 |
| Processing | 987.46 / 5,478.89 | 957.26 / 5,215.46 | 1,001.78 / 2,664.95 |
| Acquire | 3.13 / 6.75 | 3.32 / 6.56 | 3.04 / 6.20 |
| Open | 911.30 / 5,467.21 | 889.37 / 5,207.93 | 932.79 / 2,646.18 |
| Read | 8.75 / 46.23 | 8.50 / 25.57 | 18.63 / 45.85 |
| Fill with 100 ms stability | 112.63 / 125.75 | 112.40 / 136.10 | 111.56 / 133.69 |
| First verified job in a wave | 974.43 / 1,008.68 | 940.30 / 1,022.90 | 992.48 / 1,071.58 |
| Finish all four | 3,974.60 / 8,337.44 | 5,590.62 / 6,723.84 | 2,952.35 / 10,396.56 |
| Sampled peak RSS per wave, MiB | 476.86 / 490.06 | 465.09 / 480.97 | 466.61 / 503.05 |
| Verified jobs/s | 0.848 | 0.807 | 0.983 |
| Raw / normalized output tokens | 408 / 180 | 408 / 180 | 84 / 180 |
| Cold wave, all four (ms) | 4,949.46 | 3,404.53 | 3,374.98 |
| Cold checks passed | 4/4 | 4/4 | 4/4 |

### Run 2

| Measurement | Webpilot 5.2.0 | Webpilot 5.3.0 | Playwright 1.66.1 |
|---|---:|---:|---:|
| Warm checks passed | 24/24 | 24/24 | 24/24 |
| User latency | 1,291.86 / 3,676.22 | 1,321.32 / 4,400.39 | 1,323.89 / 4,178.18 |
| Queue | 152.46 / 1,210.14 | 158.03 / 1,345.87 | 162.47 / 1,352.52 |
| Processing | 909.26 / 3,306.35 | 905.39 / 3,413.81 | 922.50 / 2,913.56 |
| Acquire | 2.48 / 5.50 | 2.18 / 7.22 | 2.74 / 4.03 |
| Open | 870.93 / 3,297.87 | 866.09 / 3,404.52 | 881.60 / 2,898.77 |
| Read | 8.56 / 24.76 | 3.12 / 19.28 | 13.72 / 25.05 |
| Fill with 100 ms stability | 110.66 / 116.31 | 110.98 / 118.35 | 110.77 / 118.03 |
| First verified job in a wave | 878.26 / 1,067.22 | 877.01 / 1,015.87 | 886.37 / 1,264.61 |
| Finish all four | 3,199.11 / 4,322.22 | 3,348.59 / 5,186.76 | 3,037.80 / 4,600.39 |
| Sampled peak RSS per wave, MiB | 466.39 / 478.30 | 462.36 / 477.83 | 462.77 / 504.36 |
| Verified jobs/s | 1.225 | 1.120 | 1.240 |
| Raw / normalized output tokens | 408 / 180 | 408 / 180 | 84 / 180 |
| Cold wave, all four (ms) | 5,033.33 | 6,326.74 | 6,474.93 |
| Cold checks passed | 4/4 | 4/4 | 4/4 |

The jobs read an exact target on [Selenium](https://www.selenium.dev/selenium/web/web-form.html), [HTTPBin](https://httpbin.org/forms/post), [Quotes to Scrape](https://quotes.toscrape.com/) and [The Internet](https://the-internet.herokuapp.com/). Selenium and HTTPBin receive synthetic drafts. Both SDKs use the Webpilot scheduler, `compactView` and `fillNamed`. Direct Playwright uses a two-slot FIFO, `innerText` and sequential field fills. Each client checks field values over 100 ms. A separate check verifies the URL, unique target, exact text, field values and browser validity. No form was submitted.

We sample the worker and descendant processes roughly every 100 ms. Shared pages can count more than once, and peaks can fall between samples. Throughput divides verified jobs by the sum of wave durations. RSS and first/last results have only six warm observations per run. One slow network response affects the whole wave.

Raw output tokens use `o200k_base` on returned text and successful form receipts. Playwright's fill call returns no text. Normalization uses the same checked-field count for both clients and adds an equivalent receipt to Playwright. These are text counts. Prompts, tool definitions, transport, images, inference and billing are outside this measurement.

## Form edits and navigation without queueing

The [library benchmark](../bench/sdk31.mjs) tests four clients over eight rounds with all four tasks. Driver order rotates through a balanced four-client sequence, with one warm page per client. Each form and navigation column has 16 attempts per client. The independent URL and DOM check runs 100 ms after timing stops. Forms use `fillNamed` with `stableMs: 0` or sequential fills followed by a readback. Navigation opens the source and follows the Login or Checkboxes link. All clients wait for the expected destination and DOMContentLoaded.

| Client | Fill | Open and fill | Follow link | Open and follow | Passed |
|---|---:|---:|---:|---:|---:|
| Webpilot 5.3 | 9.66 / 20.85 | 259.43 / 878.16 | 589.58 / 1,460.45 | 884.86 / 6,115.75 | 32/32 |
| Webpilot 5.2 | 10.13 / 30.75 | 225.23 / 1,040.34 | 591.07 / 3,931.02 | 879.50 / 5,435.13 | 32/32 |
| Playwright | 23.08 / 35.40 | 241.02 / 817.19 | 598.68 / 3,296.18 | 894.00 / 4,052.45 | 32/32 |
| Puppeteer | 91.97 / 119.17 | 322.34 / 1,262.70 | 630.96 / 1,272.46 | 951.65 / 4,140.89 | 32/32 |

### How often did Webpilot 5.3 win?

Each pair uses the same task and round. The count shows strictly lower time for Webpilot 5.3 among pairs where both checks passed. A client can win the median while losing most individual pairs.

| Other client | Fill | Open and fill | Follow link | Open and follow |
|---|---:|---:|---:|---:|
| Webpilot 5.2 | 10/16 | 5/16 | 10/16 | 9/16 |
| Playwright | 15/16 | 8/16 | 12/16 | 10/16 |
| Puppeteer | 16/16 | 16/16 | 14/16 | 12/16 |

## File, prompt and PDF workloads

These calls start on loaded pages in fresh contexts. Each cell represents six attempts. Each client takes every position twice, alternating with the others. Independent checks run outside the timer. A p95 based on six or 16 successful observations is simply the slowest observation.

| Action | Webpilot 5.2.0 | Webpilot 5.3.0 | Playwright | Passed |
|---|---:|---:|---:|---:|
| Select one file | 25.55 / 38.34 | 4.87 / 7.50 | 14.06 / 18.50 | 18/18 |
| Answer prompt | 92.85 / 112.47 | 63.97 / 69.30 | 51.46 / 65.24 | 18/18 |
| PDF, client defaults | 49.28 / 364.55 | 46.38 / 2,087.67 | 158.39 / 424.43 | 18/18 |
| PDF, matched output | 47.87 / 289.36 | 45.21 / 493.44 | 45.41 / 47.95 | 18/18 |

The upload check reads the selected file’s name, type and synthetic content on Selenium. The [prompt](https://the-internet.herokuapp.com/javascript_alerts) must produce the exact answer. Both PDF paths verify the header, end marker, size and presence of pages. Webpilot includes a digest and base64, while Playwright’s default returns a buffer. The matched test asks Playwright for 1 cm margins, tagging, digest and encoding. All matched outputs must have the same page count per round and a structural tree marker. This does not certify accessibility or visual identity.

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

| Phase | Webpilot 5.2.0 | Webpilot 5.3.0 | Playwright | 5.3 against 5.2 |
|---|---:|---:|---:|---:|
| Acquire a context | 1.16 / 2.04 | 1.17 / 1.76 | 1.10 / 1.58 | +1% |
| Create a page and open | 36.91 / 52.08 | 38.25 / 45.97 | 38.17 / 43.77 | +4% |
| Read one target | 14.78 / 16.10 | 10.55 / 11.88 | 14.55 / 16.65 | -29% |
| Fill three fields and check | 3.93 / 4.91 | 3.75 / 4.20 | 6.18 / 8.19 | -5% |
| Select a file | 10.47 / 12.89 | 2.06 / 2.73 | 1.41 / 3.46 | -80% |
| Answer a prompt | 58.57 / 70.54 | 41.39 / 51.94 | 29.13 / 35.49 | -29% |
| PDF, matched output | 6.67 / 7.68 | 5.94 / 6.93 | 5.52 / 6.66 | -11% |
| Follow a link | 36.55 / 38.49 | 36.57 / 39.86 | 35.93 / 38.15 | +0% |
| Close | 2.04 / 3.10 | 1.69 / 2.90 | 1.79 / 2.81 | -17% |
| **All phases** | 171.45 / 201.27 | 143.00 / 157.58 | 133.93 / 151.50 | -17% |

## Cold, warm and reserved starts

Each of 24 rounds per client starts a new browser process and times acquire, open and read on a one-line local page. It then repeats the visit in a fresh context, and once more after opening one unused page during idle time. Webpilot reserves that page with `warmPages: 1` and an explicit `prime()`. Playwright opens an equivalent page in advance. Cold runs still benefit from the operating system's file cache. The [start benchmark](../bench/cold53.mjs) also samples browser memory before and after reserving.

| Measurement | Webpilot 5.2.0 | Webpilot 5.3.0 | Playwright |
|---|---:|---:|---:|
| New browser process (ms) | 149.59 / 178.12 | 150.82 / 189.78 | 151.24 / 163.66 |
| Fresh context (ms) | 51.27 / 63.99 | 47.36 / 65.10 | 50.67 / 69.67 |
| Reserved page (ms) | 23.68 / 26.89 | 16.57 / 19.00 | 21.60 / 26.08 |
| Idle browser RSS (MiB) | 190.80 / 191.20 | 186.30 / 190.80 | 190.70 / 191.10 |
| RSS with one reserved page (MiB) | 267.10 / 267.40 | 262.60 / 267.00 | 267.00 / 267.40 |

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

Measurements used Node v22.17.0, Chromium 161.0.8219.4, Playwright 1.66.1 and Puppeteer 26.3.0 on darwin arm64, with a 1440 × 900 viewport. The baseline is the published npm package for [5.2.0](https://github.com/luckysolanki902/webpilot/commit/0916105e0f9df6e3f1ae8796b9c429d9fc662f9b), with the same locked runtime dependencies. The Webpilot jobs use the Node SDK. Neither Rust nor any model service handled these jobs.

Public sites, local load and network timings vary. No application-level retries were used. Queued timing includes failed attempts. Other timing tables use verified attempts. The trials establish behavior on these tasks, not production availability or a universal ranking.

From the project root on a machine with Node 22.13+ and sandboxed Chromium support, run the following commands. The real-site runs write to an ignored folder and leave the published measurements intact.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npm run build
export PLAYWRIGHT_BROWSERS_PATH="$(mktemp -d)"
npx --no-install playwright install chromium --only-shell
mkdir -p bench/runs
export WEBPILOT52="$(mktemp -d "$PWD/bench/runs/wp520.XXXXXX")"
npm pack webpilot-cli@5.2.0 --ignore-scripts --pack-destination "$WEBPILOT52"
tar -xzf "$WEBPILOT52/webpilot-cli-5.2.0.tgz" --strip-components 1 -C "$WEBPILOT52"
ln -s "$PWD/node_modules" "$WEBPILOT52/node_modules"
unset WP_CHROMIUM RESULTS ACTION_RESULTS FORMS_ONLY
RESULTS=bench/runs/sdk53-public.json node bench/sdk53.mjs
ACTION_RESULTS=bench/runs/sdk53-actions.json node bench/sdk53.mjs --actions
RESULTS=bench/runs/sdk53-repeat.json node bench/sdk53.mjs
WP_CHROMIUM="$(find "$PLAYWRIGHT_BROWSERS_PATH" -name chrome-headless-shell -type f -print -quit)" \
  ROUNDS=8 RESULTS=bench/runs/sdk53-libraries.json node bench/sdk31.mjs
node bench/phases52.mjs > bench/runs/sdk53-phases.json
RESULTS=bench/runs/sdk53-local.json node bench/local53.mjs
RESULTS=bench/runs/sdk53-cold.json node bench/cold53.mjs
WAVES=50 node --expose-gc scripts/load53.mjs > bench/runs/sdk53-load.json
WP_REPORT_DIR=bench/runs node bench/sdk53.mjs --check
node bench/report31.mjs bench/runs/sdk53-libraries.json
```

To verify the checked-in samples offline, run these commands.

```sh
node bench/sdk53.mjs --check
node bench/report31.mjs bench/sdk53-libraries.json
node bench/local53.mjs --check
node bench/cold53.mjs --check
```
