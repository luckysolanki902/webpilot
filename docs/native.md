# Native browser SDK comparison

## 3.1 candidate

[All attempts and summaries](../bench/sdk31.json) · [Harness](../bench/sdk31.mjs) · [Load measurements](../bench/load31.json) · [Form API](apps.md#known-forms)

### Results

All 192 attempts passed, including the independent delayed checks. Each adapter ran 24 form and 24 navigation trials. Times are milliseconds. The sub-25 ms target applies to the median verified form action on an open page, with immediate verification selected.

| Client | Action p50 / p95 | Actions under 25 ms | Total form p50 / p95 | Navigation p50 / p95 |
|---|---:|---:|---:|---:|
| Webpilot 3.1 fast | **12.329 / 25.068** | 22/24 | **223.996 / 283.758** | 860.831 / 1965.083 |
| Webpilot 3.0 direct | 55.047 / 91.169 | 0/24 | 272.674 / 674.806 | 873.320 / 1903.349 |
| Playwright | 25.789 / 33.114 | 9/24 | 323.963 / 472.508 | **857.733** / 1930.428 |
| Puppeteer | 93.691 / 117.134 | 0/24 | 315.780 / 428.271 | 938.467 / 1915.696 |

3.1 used the native path in all 24 form trials. It beat each other adapter on action time in every same-site, same-round pair. Both misses of the 25 ms target were on Selenium at 25.068 and 28.488 ms. The mixed median combines two distinct distributions. See the site medians below before extrapolating to a different form.

| Form action median | Webpilot 3.1 | Webpilot 3.0 | Playwright | Puppeteer |
|---|---:|---:|---:|---:|
| Selenium, two fields | 22.227 | 55.216 | 30.387 | 82.789 |
| HTTPBin, three fields | 11.503 | 53.862 | 24.896 | 109.499 |

An earlier 192-trial development run before the extra record-move and stalled-tab safeguards also passed all checks. It measured 14.756 ms for the 3.1 median action with 22/24 under 25 ms. [Development timings](../bench/sdk31-development.json)

### Method

This is a project-run comparison on macOS arm64 with Node 22.17 and the same Chromium headless shell 161.0.8219.4. Each adapter launches one browser and reuses its tab. Webpilot 3.0.0 is the published npm package installed under the alias webpilot30. Both SDKs and standalone Playwright use 1.66.1. Puppeteer Core is 26.3.0. The 12 rotations balance driver order by task and round. No site scripts were blocked or forms submitted. No model or paid API was involved.

- **Form action** starts after DOMContentLoaded and ends when filling and verification return. Selenium uses a text input and textarea. HTTPBin uses customer name, phone and email. Both SDKs skip snapshots and request immediate verification using exact HTML names. Only 3.1 requests fast mode. The other drivers use native locators followed by DOM value checks.
- **Total form time** starts before navigation. It includes opening the page and the action. Reported medians are computed separately. The sum of stage medians can differ from the median total.
- **Navigation** opens Quotes to Scrape or The Internet, clicks Login or Checkboxes by accessible name and verifies the exact target URL and DOMContentLoaded.
- **Accuracy** is checked again 100 ms after each timed task. All four adapters use the same independent check for a unique field, exact value, native validity and aria-invalid, or the target URL and destination control. These checks are outside the timer. A failing check fails the trial. The driver never retries a trial. This measures scripted outcomes on four public demo sites. It cannot establish general website reliability, business success or future validation results.
- **Statistics** use the median of successful durations and nearest-rank p95. There are 24 attempts per client per task group, so p95 is the second slowest successful time when all pass. Browser launch and initialization are recorded separately. The fixed-order, single startup samples were 915 ms for 3.1, 602 ms for 3.0, 136 ms for Playwright and 186 ms for Puppeteer. The SDKs include a blank snapshot during setup. Repeated cold-start measurements would be needed to estimate startup distributions. Network variability affects opening and navigation. A single run provides limited evidence about tail latency.

### Mixed local load

Each job gets a fresh browser context. The page reads its own FormData and records input order. The workload checks context state, missing targets, invalid values, a checkbox with a delayed receipt, overflow handling and slot cleanup. Latency below covers the three-field native path only. The last timing column includes all job types, acquisition, navigation, independent page inspection and context teardown. Times are milliseconds.

| Slots | Verified jobs | Native samples | Native p50 / p95 | Job p50 / p95 | Sampled tree RSS max |
|---:|---:|---:|---:|---:|---:|
| [1](../bench/load31-1.json) | 128 | 96 | 10.09 / 12.36 | 135.22 / 283.94 | 511 MiB |
| [2](../bench/load31-2.json) | 128 | 96 | 11.96 / 17.14 | 150.64 / 296.79 | 516 MiB |
| [4](../bench/load31.json) | 600 | 450 | 33.13 / 97.44 | 312.37 / 576.8 | 504 MiB |
| [8](../bench/load31-8.json) | 128 | 96 | 49.69 / 72.71 | 385.2 / 1002.26 | 518 MiB |

All 984 jobs matched their expected outcomes. The pool rejected 358 excess acquisitions. 123 missing-target checks stopped before dispatch and 123 invalid-email checks stopped before the next field. The 25 ms median target is for a single interactive session. At four slots, fresh contexts contending for CPU exceeded that target. Sampled process-tree RSS includes Node and descendants, can double count shared pages and can miss peaks between waves. This is a short local capacity test.

### Reproduce

Run from the repository root on a system authorized to access the four public fixtures. Use the same headless shell for each adapter.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npm run build
node dist/index.js install
# Set WP_CHROMIUM to the absolute path of the installed chrome-headless-shell executable.
ROUNDS=12 RESULTS=bench/sdk-latest.json node bench/sdk31.mjs
node bench/report31.mjs bench/sdk-latest.json
CONCURRENCY=4 WAVES=150 node scripts/load31.mjs
```

The offline report checks trial completeness, duplicates, dependency alignment and action path. It lists paired action wins in the same task and rotation. Use `FORMS_ONLY=1` to omit navigation or `node bench/trace31.mjs` for separate instrumented protocol timings on the two forms. Trace spans can overlap and instrumentation changes the measured latency. CI exercises deterministic local fixtures instead of sending requests to public sites on every pull request.

## 3.0 historical comparison

**Version correction** — The original report read the root Playwright version for the standalone adapter. The benchmark directory actually resolved Playwright 1.67.0-alpha-2026-12-17 while Webpilot used 1.66.1. The original raw files retain that metadata error. The 3.1 harness resolves and records the stable dependency directly for a consistent baseline.

Eight rotations of four clients on the same four public sites passed 128/128 checks. All numbers are milliseconds. Open includes DOMContentLoaded and any requested snapshot. The remaining action time includes verification. Stage medians do not add to total medians.

| Client | Navigation p50 / p95 | Open / link action p50 | Form p50 / p95 | Open / field action p50 |
|---|---:|---:|---:|---:|
| Webpilot default | 885.5 / 2513 | 523.5 / 509 | 440 / 915 | 291 / 167.5 |
| Webpilot direct | 908.5 / 2365 | 449 / 522 | 363 / 1344 | 304 / 61 |
| Playwright | 914 / 2513 | 483 / 539 | 291.5 / 880 | 241.5 / 29 |
| Puppeteer | 1124 / 2591 | 499.5 / 623 | 394 / 874 | 275 / 110 |

[Release measurements](../bench/final3.json) · [Earlier trial under concurrent load](../bench/direct3.json) · [Direct mode example](apps.md#known-forms)

Direct mode omits the snapshot and uses exact HTML field names with immediate value and validity checks. Default mode uses snapshot references and a 100 ms stability window. Both overlap independent field lookups, keep writes ordered and combine identity and value checks. Direct mode reduced median field action time by 64% versus default, but one HTTPBin field action took 949 ms. Playwright led on total form latency. The small navigation difference with Playwright could be network variation. Each group has 16 samples, making p95 the maximum. No model or form submission was involved.

## Earlier candidate

One Webpilot 3 candidate, standalone Playwright and Puppeteer Core 26.3.0 shared Chromium headless shell 161.0.8219.4 on macOS arm64 and Node 22.17. Each ran six rotations on four public sites. All 72 trials passed. This was a project measurement. Public sites and network latency change.

| Library | Navigation p50 / p95 ms | Forms p50 / p95 ms | Passed |
|---|---:|---:|---:|
| Webpilot | 1083.5 / 2963 | 471 / 1144 | 24/24 |
| Playwright | 1067.5 / 2835 | 337 / 1069 | 24/24 |
| Puppeteer | 1010 / 3108 | 442 / 1136 | 24/24 |

Puppeteer led median navigation and Playwright led form filling. Prefer native locators for fixed workflows where minimum latency matters most. Webpilot adds a semantic snapshot, action receipts and stability checks. Its programmatic path uses Playwright underneath. These numbers cannot establish a universal ranking.

[Raw timings](../bench/sdk3.json) · [Harness](../bench/sdk.mjs)

- Every client started a fresh browser and reused a session across rounds. The first client rotates by round and task. One-time initialization was 2108 ms for Webpilot including a blank snapshot, 295 ms for Playwright and 406 ms for Puppeteer. The fixed startup order and single sample preclude comparing cold starts.
- Login on Quotes to Scrape and Checkboxes on The Internet require accessible link selection and an exact destination URL. Forms use synthetic inputs on Selenium and HTTPBin without submitting. The native adapters locate fields by name and read values back in page JavaScript. Webpilot resolves snapshot refs and checks stability for 100 ms by default. Each adapter uses its own wait behavior. Native actions read back immediately. These are different implementation costs for the same success criteria.
- p95 is the nearest rank over 12 successes per task group, so here it is the maximum. There is no model call, token bill or retries by the harness. Native libraries let callers choose what to return to a model. See the separate [CLI and MCP protocol](../bench/README.md) for text counts.

## Run the legacy harness

Run from the repository root with Node 22.13+ and permission to automate the four sites. Select the same headless shell executable across all clients. Supply an absolute WP_CHROMIUM path or use the Playwright full Chromium installation.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npx --no-install playwright install chromium
ROUNDS=8 npm run bench:sdk
```

This runs the code in your current checkout. For the original 3.0 behavior use commit d13fb1b and account for the version correction above. The runner saves bench/sdk-latest.json. Use RESULTS to select a different path. The command exits nonzero for any failed trial.

## Load and isolation

The local test acquires a fresh context for each job in one browser. Each job opens a unique local page, checks for cookie leakage, reads its ID, fills an input, clicks Save and checks the unique final value. Each wave attempts one extra acquisition. All overflow requests returned BUSY, slots returned to zero and all 500 jobs verified across the two runs.

| Concurrency | Waves | Verified | Overflow rejected | p50 / p95 ms | Elapsed |
|---|---:|---:|---:|---:|---:|
| 4 | 25 | 100 | 25 | 639 / 936 | 18.1 s |
| 8 | 50 | 400 | 50 | 1117 / 1911 | 63.5 s |

[Four slots](../bench/load100.json) · [Eight slots](../bench/load400.json) · [Load test](../scripts/load.mjs)

Job latency excludes acquiring and closing the context. Elapsed time includes both. Node RSS samples exclude Chromium processes. This is a short, closed-loop localhost workload. It measures neither hostile traffic nor sustained service capacity. Some development checks ran concurrently. CI enforces completion, isolation and a generous 15-second p95 ceiling at four slots.

```sh
CONCURRENCY=4 WAVES=25 npm run test:load
CONCURRENCY=8 WAVES=50 npm run test:load
```

### Extended run

[2,400 verified jobs](../bench/endurance3.json) completed in 561.8 seconds at four slots over 600 waves. All 600 excess acquisitions were refused. Median job time was 773 ms, p95 was 1,699 ms and the slowest took 5,634 ms. Node RSS peaked at 326 MiB across end-of-wave samples and ended at 224 MiB. This run used the pre-optimization candidate dd9747b alongside development activity. It excludes browser memory and does not establish a long-term memory bound. Reproduce with `CONCURRENCY=4 WAVES=600 node scripts/load.mjs`.
