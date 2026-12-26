# Webpilot 5.2 and Playwright on public sites

[Benchmark source](../bench/sdk52.mjs) · [First 84 tasks](../bench/sdk52-public.json) · [Repeat](../bench/sdk52-repeat.json) · [36 new actions](../bench/sdk52-actions.json)

## Shared workflows

In the first run, all 84 tasks passed their independent checks, including 42 drafts. Webpilot 5.2's median user latency was 18 ms higher than 5.0.1 and 49 ms higher than direct Playwright. The difference between 5.2 and Playwright in median form time was under 1 ms.

| Warm results | Webpilot 5.0.1 | Webpilot 5.2.0 | Playwright 1.66.1 |
|---|---:|---:|---:|
| Verified tasks | 24/24 | 24/24 | 24/24 |
| User latency, median / p95 (ms) | 1,413 / 2,942 | 1,432 / 5,999 | 1,383 / 5,825 |
| Queue, median / p95 (ms) | 177 / 1,500 | 188 / 2,063 | 215 / 2,167 |
| Processing, median / p95 (ms) | 973 / 2,230 | 949 / 2,876 | 941 / 2,510 |
| Open, median (ms) | 887 | 890 | 885 |
| Read, median (ms) | 25.68 | 26.09 | 26.62 |
| Fill and verify, median / p95 (ms) | 115.89 / 195.04 | 112.86 / 177.43 | 113.22 / 117.11 |
| First of four, median (ms) | 912 | 916 | 922 |
| All four, median (ms) | 2,908 | 3,095 | 2,952 |
| Verified jobs per second | 1.41 | 1.12 | 1.15 |
| Peak sampled RSS (MiB) | 491 | 508 | 486 |
| Returned text tokens, total | 408 | 408 | 84 |
| Compact text tokens, total | 180 | 180 | 180 |

The separate cold bursts finished in 3,238 ms, 3,089 ms and 3,373 ms respectively, with 4/4 verified in each. In warm burst three, opening The Internet took 2,103 ms with 5.0.1, 6,908 ms with 5.2 and 6,821 ms with Playwright. The two longest 5.2 user waits happened in this burst. The report retains every sample. This comparison cannot isolate network effects from changes to the SDK.

## Repeat under the same settings

We repeated the full run because one slow burst had such a large effect on p95. All 84 tasks passed again. Direct Playwright had the lowest median user latency in both runs. The ordering of 5.0.1 and 5.2 changed between them.

| Warm results, second run | Webpilot 5.0.1 | Webpilot 5.2.0 | Playwright 1.66.1 |
|---|---:|---:|---:|
| Verified tasks | 24/24 | 24/24 | 24/24 |
| User latency, median / p95 (ms) | 2,100 / 3,933 | 2,075 / 3,936 | 2,021 / 3,711 |
| Queue, p95 (ms) | 1,903 | 1,890 | 2,031 |
| Processing, median (ms) | 1,299 | 1,188 | 1,235 |
| Fill and verify, median (ms) | 169.97 | 199.92 | 195.71 |
| Verified jobs per second | 1.07 | 1.11 | 1.15 |
| Peak sampled RSS (MiB) | 466 | 468 | 459 |
| Returned / compact text tokens, total | 408 / 180 | 408 / 180 | 84 / 180 |

Pooling 48 warm timings per client gives medians of 1,789, 1,889 and 1,943 ms respectively. That would reverse the comparison of 5.2 and Playwright seen in each individual run. The large shift in latency between runs makes the separate results more informative. These measurements do not establish an overall speed advantage for Webpilot 5.2.

## New actions

The new operations passed 36 of 36 attempts. Webpilot 5.0.1 lacked these built-in commands, so only Webpilot 5.2 and direct Playwright participated. Direct Playwright had the lower median for each task.

| Action after page load | Webpilot 5.2 median / p95 (ms) | Playwright median / p95 (ms) |
|---|---:|---:|
| Select a file in Selenium | 58.35 / 65.23 | 24.53 / 33.07 |
| Answer a JavaScript prompt | 100.61 / 113.87 | 66.13 / 170.85 |
| Export a PDF from Quotes to Scrape | 254.57 / 308.15 | 234.79 / 2,077.04 |

These operations have different contracts. Webpilot validates the page origin, checks the selected file, tests whether a dialog trigger can be clicked before accepting a prompt, and streams PDF bytes under a size limit with a digest. The direct driver uses Playwright's standard APIs and returns raw PDF bytes. The timing includes each driver's own checks. It excludes the common independent checks below.

## What the numbers measure

All clients used Node 22.17.0, Playwright 1.66.1, headless Chromium 161.0.8219.4 and a 1440 × 900 viewport on the same macOS arm64 machine. The 5.0.1 baseline was built from [3cca767](https://github.com/luckysolanki902/webpilot/commit/3cca7672e5c11ef94c4c5ced230aaf1db725126b). The 5.2 measurements used a development build during the parity work. Webpilot used its Node SDK in both versions. The direct Playwright client uses the same browser engine. The historical `-native` suffix in the raw file selects an external adapter in the [shared runner](../bench/sdk4.mjs). No Rust worker participated.

For the shared tasks, each client ran in a separate process. Four simultaneous jobs shared two execution slots. Each got a fresh browser context and page, with no advance preparation. A cold burst included browser startup. Six subsequent bursts rotated the site order and the order in which clients ran. Each burst read one exact CSS target at [Selenium](https://www.selenium.dev/selenium/web/web-form.html), [Quotes to Scrape](https://quotes.toscrape.com/), [HTTPBin](https://httpbin.org/forms/post) and [The Internet](https://the-internet.herokuapp.com/). Selenium and HTTPBin also received synthetic two- and three-field drafts. No form was submitted. The runner never retried a failed job.

Webpilot used its scheduler, `compactView` and `fillNamed`. Direct Playwright used a two-slot FIFO, `innerText` and sequential `locator.fill`. Both checked the values over 100 ms inside the timer. Playwright sampled at the start and end of that interval. Each job also required a separate final DOM check of the URL, unique target, expected text and, for drafts, unique inputs, exact values and browser validity.

- **User latency** runs from burst arrival through queueing, context creation, page load, read, any edits, verification and disposal. Processing starts at dispatch. Timing includes failures. The p95 uses nearest rank.
- **Throughput** divides verified jobs by total burst time. Peak RSS samples each client's process tree about every 100 ms. It can double-count shared memory or miss short peaks.
- **Output tokens** use `o200k_base` on the extracted text and any returned form receipt for successful jobs. Playwright's `fill` returns no text. The separate compact count normalizes each successful draft into a short checked-count receipt, generated by the adapter for Playwright. These figures exclude tool schemas, transport, model inputs and inference.
- **Action timing** starts after the page load event and ends when the operation returns. It excludes navigation, independent checks and cleanup. The two drivers used separate browsers in a shared Node process and alternated first position across six rounds. The upload test checked the name, MIME type and complete contents of a synthetic file selected in Selenium's form. The [prompt test](https://the-internet.herokuapp.com/javascript_alerts) checked the exact prompt and the resulting page text. The Quotes PDF check required a PDF header, a trailer and more than 1 KiB. Webpilot also returned a digest that was independently checked against the decoded bytes. The PDF check covers file generation. It does not assess visual fidelity.

The runs used a development machine shared with other builds. Public site response times, system load and browser caching affect the comparisons. Six observations per new action make p95 the slowest measured call. These samples cannot establish universal speed or production reliability.

## Reproduce

Use a host that supports sandboxed Chromium, Node 22.13+ and npm. From this checkout, run the following commands. The live benchmark commands contact public sites. The final check is offline.

```sh
npm ci --ignore-scripts
npm run build
npx --no-install playwright install chromium --only-shell
export WEBPILOT50="$(mktemp -d)"
git archive 3cca7672e5c11ef94c4c5ced230aaf1db725126b | tar -x -C "$WEBPILOT50"
(cd "$WEBPILOT50" && npm ci --ignore-scripts && node scripts/build.mjs)
export RESULTS=bench/runs/sdk52.json
export ACTION_RESULTS=bench/runs/sdk52-actions.json
node bench/sdk52.mjs
node bench/sdk52.mjs --actions
node bench/sdk52.mjs --check
export RESULTS=bench/runs/sdk52-repeat.json
node bench/sdk52.mjs
node bench/sdk52.mjs --check
```

With `RESULTS` and `ACTION_RESULTS` unset, `node bench/sdk52.mjs --check` validates all three reports in this repository. It verifies the trial order and recomputes the summaries from the individual samples.

## Immediate form readback and navigation

A [separate 72-trial comparison](../bench/sdk52-libraries.json) used Chromium 161 on macOS arm64 and six balanced rounds. All 72 independent checks passed. Each library used a warm browser. The form action timed filling two or three fields on Selenium and HTTPBin and reading back the values immediately. Webpilot used `fillNamed` with `stableMs: 0`. Playwright and Puppeteer filled fields sequentially. An independent check ran 100 ms later outside the timer. This is a different workload from the 100 ms stability interval inside the shared workflow benchmark above.

| Library | Form median / p95 | Link action median | Open and follow link median |
|---|---:|---:|---:|
| Webpilot 5.2 | 11.38 / 20.95 ms | 466.42 ms | 922.34 ms |
| Playwright 1.66.1 | 25.16 / 31.96 ms | 533.82 ms | 920.90 ms |
| Puppeteer 26.3.0 | 96.74 / 113.20 ms | 574.92 ms | 990.61 ms |

Webpilot took 55% less time on the median form action than direct Playwright. The full navigation medians differed by 1.44 ms. Each group has 12 samples per client. The p95 is the maximum of those 12 samples. One-time startup was recorded separately and excluded. The action comparison does not include model inference or network queueing between an agent and a remote worker.

To reproduce, install the benchmark dependencies with `npm ci --prefix bench --ignore-scripts`. Use the same headless shell for all three clients by setting `WP_CHROMIUM` to its absolute path. Run `ROUNDS=6 RESULTS=bench/runs/libraries.json node bench/sdk31.mjs` and `node bench/report31.mjs bench/runs/libraries.json`. The CI check recomputes the published results offline.
