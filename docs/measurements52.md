# Webpilot 5.2 release measurements

[Shared tasks, run 1](../bench/sdk52-release-public.json) · [Run 2](../bench/sdk52-release-repeat.json) · [Browser actions](../bench/sdk52-release-actions.json) · [Library comparison](../bench/sdk52-release-libraries.json) · [Earlier development results](benchmarks52.md)

All **276 scripted attempts passed**. Webpilot 5.2 filled and checked an open form in **9.20 ms at the median**, 49% less time than direct Playwright. All 12 Webpilot immediate form checks finished in under 25 ms. Including page load reduced the median gap to 3.89 ms. Playwright had the lowest median for full navigation, file selection, prompts and PDF generation. The lowest median for queued jobs changed between runs.

## Queueing and end-to-end latency

Each burst sent four simultaneous jobs through two slots, with a fresh browser context per job. Each client ran one cold burst followed by six warm bursts. A column covers 24 warm jobs, including 12 form drafts. The last row shows the separate cold burst. Paired times are **median / p95** in milliseconds. We report the two runs separately because public-site latency varies across rounds.

| Run 1 | Webpilot 5.0.1 | Webpilot 5.2 | Playwright 1.66.1 |
|---|---:|---:|---:|
| Warm jobs verified | 24/24 | 24/24 | 24/24 |
| User latency | 1,353 / 2,873 | 1,331 / 3,015 | 1,305 / 3,171 |
| Queue | 169 / 1,284 | 157 / 1,300 | 157 / 1,301 |
| Processing | 984 / 2,047 | 948 / 2,121 | 944 / 2,307 |
| Open | 875 / 2,031 | 863 / 2,116 | 866 / 2,293 |
| Read | 12.57 / 26.57 | 8.47 / 29.28 | 10.81 / 26.70 |
| Fill with 100 ms stability | 107.95 / 110.21 | 108.96 / 112.81 | 108.20 / 113.19 |
| First of four, median | 908 | 896 | 893 |
| All four, median | 2,680 | 2,517 | 2,581 |
| Verified jobs/s | 1.54 | 1.44 | 1.44 |
| Peak sampled RSS (MiB) | 542 | 521 | 529 |
| Raw / compact output tokens | 408 / 180 | 408 / 180 | 84 / 180 |
| Cold burst, all four (ms) | 6,911 | 5,483 | 3,461 |

| Run 2 | Webpilot 5.0.1 | Webpilot 5.2 | Playwright 1.66.1 |
|---|---:|---:|---:|
| Warm jobs verified | 24/24 | 24/24 | 24/24 |
| User latency | 1,374 / 3,054 | 1,302 / 2,997 | 1,378 / 3,138 |
| Queue | 167 / 1,373 | 161 / 1,279 | 198 / 1,308 |
| Processing | 1,005 / 2,301 | 991 / 2,161 | 986 / 2,154 |
| Open | 891 / 2,286 | 882 / 2,144 | 882 / 2,135 |
| Read | 16.35 / 39.20 | 7.43 / 29.82 | 15.10 / 30.00 |
| Fill with 100 ms stability | 109.12 / 205.23 | 109.48 / 114.14 | 110.14 / 115.33 |
| First of four, median | 922 | 937 | 956 |
| All four, median | 2,837 | 2,629 | 2,629 |
| Verified jobs/s | 1.42 | 1.31 | 1.50 |
| Peak sampled RSS (MiB) | 476 | 478 | 469 |
| Raw / compact output tokens | 408 / 180 | 408 / 180 | 84 / 180 |
| Cold burst, all four (ms) | 9,353 | 8,621 | 5,286 |

All 168 shared attempts passed, including 24 cold jobs. Webpilot 5.2 had a lower median user latency than 5.0.1 in both runs. Direct Playwright led on that measure in the first run and Webpilot 5.2 in the second. Webpilot 5.2's p95 was lower than direct Playwright's in both runs. Its throughput was 1.437 versus 1.439 jobs/s in the first run and 13% lower in the second. In the second run its slowest warm attempt took 5,649 ms, of which 4,587 ms went to opening The Internet. One such wait affects throughput even if the p95 of 24 jobs leaves it out.

Raw output counts use `o200k_base` on the extracted text and any returned form receipt for successful warm jobs. Playwright's `fill` returns no text. The compact counts replace Webpilot’s detailed receipt with a checked-field count and add an equivalent receipt for Playwright. All clients returned the same number of tokens for that normalized result. Counts exclude prompts, transport, model inference and tool schemas.

The jobs checked one exact target each at [Selenium](https://www.selenium.dev/selenium/web/web-form.html), [HTTPBin](https://httpbin.org/forms/post), [Quotes to Scrape](https://quotes.toscrape.com/) and [The Internet](https://the-internet.herokuapp.com/). The two form sites also received synthetic drafts. The timer includes context creation, navigation, reading, edits, checks and disposal. Queue time runs from arrival to dispatch. Both Webpilot versions used `compactView`, the built-in scheduler and `fillNamed`. The direct Playwright adapter used a two-slot FIFO, `innerText` and sequential fills. Both paths included 100 ms for stability checks. Before cleanup, an independent check verified the URL, the unique target, exact text and field values, and the fields’ browser validity flags. No forms were submitted.

The [benchmark](../bench/sdk52.mjs) rotates client order and site order. The shared workflow gives each client a separate process with sandboxed Chromium. The historical `Playwright-native` label in the JSON identifies direct Playwright. No Rust worker participated. Throughput counts successful jobs over total burst time. Memory is the highest sampled sum of resident memory for a client and its descendants, polled about every 100 ms. This can miss brief peaks and double-count shared pages.

## File selection, prompts and PDFs

Each operation ran six times per client in a new context. The paired trials alternated the starting client. Action timing starts after the load event and ends when the API returns. The independent checks occur afterward. Webpilot 5.0.1 lacked these built-in commands.

| Action, median / p95 (ms) | Webpilot 5.2 | Playwright 1.66.1 |
|---|---:|---:|
| Select synthetic file | 20.74 / 24.65 | 11.96 / 12.88 |
| Answer JavaScript prompt | 94.71 / 106.22 | 50.08 / 64.51 |
| Generate PDF | 225.82 / 280.70 | 46.77 / 250.12 |

Direct Playwright had lower medians for all three actions. PDF export in particular varied widely. Direct Playwright took 30–250 ms, compared with 49–281 ms for Webpilot 5.2. Each p95 here is the slowest of six observations. The checks inspected the selected file's name, MIME type and contents, the exact prompt and resulting text, and the generated PDF's header, trailer and minimum size. The SDK's PDF digest was checked against the returned bytes. This does not test visual fidelity. Webpilot includes additional origin and file checks and produces base64-encoded PDF data with a digest. Direct Playwright returns a buffer. See the [separate matched PDF diagnostic](performance52.md#a-closer-pdf-comparison) for equivalent print settings and receipts.

## Immediate form checks and navigation

The [library comparison](../bench/sdk31.mjs) balanced client order over six rounds on the same four sites. A warm browser per client reused its page, without any queue. Each client ran 12 form and 12 navigation attempts. Values are median / p95 in milliseconds across successful attempts. In these groups, the p95 is the slowest verified attempt.

| Client | Fill | Open and fill | Follow link | Open and follow link | Verified |
|---|---:|---:|---:|---:|---:|
| Webpilot 5.2 | 9.20 / 15.58 | 262.89 / 841.37 | 456.09 / 1,084.35 | 862.29 / 3,868.76 | 24/24 |
| Playwright | 17.96 / 63.71 | 266.78 / 877.86 | 440.98 / 1,069.01 | 854.57 / 2,335.04 | 24/24 |
| Puppeteer | 82.91 / 114.04 | 327.54 / 1,353.95 | 597.56 / 1,097.85 | 908.67 / 2,665.97 | 24/24 |

The form timer covers filling two or three fields on an open page and immediately reading their values back. Webpilot used `fillNamed` with `stableMs: 0`. Playwright and Puppeteer made sequential calls. Navigation includes opening a page and following the Login or Checkboxes link. The independent check ran 100 ms later, outside these timers. The shared workflow above includes the stability interval inside its timer.

## Reproduce

The runs used Node 22.17.0, headless Chromium 161.0.8219.4, Playwright 1.66.1 and Puppeteer 26.3.0 on macOS arm64 with a 1440 × 900 viewport. The Webpilot 5.0.1 baseline came from [3cca767](https://github.com/luckysolanki902/webpilot/commit/3cca7672e5c11ef94c4c5ced230aaf1db725126b). We used the same 5.2.0 candidate build in all four tests. Each harness rotated driver order. No failed jobs were retried. These runs measure scripted browser work on public sites. Network conditions and machine load vary, and the samples are too small to establish production reliability or consistent speed across sites.

Run from the repository root on a host that supports sandboxed Chromium and Node 22.13+ or 24. These commands write fresh reports under `bench/runs` without replacing the checked-in samples. Set `WP_CHROMIUM` for the library command only.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npm run build
export PLAYWRIGHT_BROWSERS_PATH="$(mktemp -d)"
npx --no-install playwright install chromium --only-shell
export WEBPILOT50="$(mktemp -d)"
git archive 3cca7672e5c11ef94c4c5ced230aaf1db725126b | tar -x -C "$WEBPILOT50"
(cd "$WEBPILOT50" && npm ci --ignore-scripts && node scripts/build.mjs)
mkdir -p bench/runs
RESULTS=bench/runs/public.json node bench/sdk52.mjs
ACTION_RESULTS=bench/runs/actions.json node bench/sdk52.mjs --actions
RESULTS=bench/runs/repeat.json node bench/sdk52.mjs
WP_CHROMIUM="$(find "$PLAYWRIGHT_BROWSERS_PATH" -name chrome-headless-shell -type f -print -quit)" \
  ROUNDS=6 RESULTS=bench/runs/libraries.json node bench/sdk31.mjs
RESULTS=bench/runs/public.json ACTION_RESULTS=bench/runs/actions.json node bench/sdk52.mjs --check
RESULTS=bench/runs/repeat.json ACTION_RESULTS=bench/runs/actions.json node bench/sdk52.mjs --check
node bench/report31.mjs bench/runs/libraries.json
```

CI checks the release reports offline with the following commands.

```sh
node bench/sdk52.mjs --check --release
node bench/report31.mjs bench/sdk52-release-libraries.json
```
