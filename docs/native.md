# Native browser SDK comparison

## Webpilot 3.1.0 release measurements

[All 192 attempts](../bench/sdk31-final.json) · [Benchmark](../bench/sdk31.mjs) · [Independent recalculation](../bench/report31.mjs) · [Form API](apps.md#known-forms)

All four clients passed 48 of 48 trials, including the common delayed checks. Each row combines 12 rotations on two form sites and two navigation sites. Values are milliseconds. Form and navigation totals include opening the page. The form action column begins after DOMContentLoaded.

| Client | Form action p50 / p95 | Actions under 25 ms | Form total p50 / p95 | Navigation total p50 / p95 |
|---|---:|---:|---:|---:|
| Webpilot 3.1 fast | **7.822 / 18.792** | 24/24 | **227.310 / 297.994** | **863.529** / 2074.402 |
| Webpilot 3.0 direct | 32.892 / 52.184 | 1/24 | 274.736 / 327.469 | 891.935 / 1958.371 |
| Playwright | 15.771 / 25.753 | 22/24 | 311.918 / 542.110 | 867.927 / **1919.386** |
| Puppeteer | 82.890 / 114.125 | 0/24 | 335.694 / 425.806 | 945.907 / 1967.289 |

**Forms.** All public trials used trusted CDP editing on Webpilot 3.1 with immediate verification. Webpilot won 22/24 paired form actions against Playwright and 24/24 against each other client. Every field had to match again 100 ms later. No form was submitted.

**Navigation.** Webpilot's aggregate median was 4.398 ms lower than Playwright's, a difference of 0.51%. It won 9/12 paired Checkboxes trips and 2/12 Login trips. Playwright won 13/24 overall and had a lower p95. The results vary with site and network conditions. There is no consistent winner.

| Task median | Webpilot 3.1 | Webpilot 3.0 | Playwright | Puppeteer |
|---|---:|---:|---:|---:|
| Selenium, action | 8.826 | 29.840 | 13.498 | 68.930 |
| HTTPBin, action | 7.470 | 33.773 | 17.117 | 100.692 |
| Login, complete trip | 938.868 | 923.819 | 904.163 | 955.186 |
| Checkboxes, complete trip | 763.663 | 753.515 | 791.000 | 945.907 |

The SDK now attaches a tab's CDP session at page creation and uses one explicit lifecycle wait after a trusted exact-URL click. Startup is excluded from every row. One startup sample per client was 788, 698, 185 and 177 ms respectively in table order, including a blank snapshot for the SDKs. The [preceding measurement](../bench/sdk31-release.json) before the dispatch and tab changes recorded 13.955 ms form p50 and 25.440 ms p95, with a navigation median of 850.575 ms versus Playwright's 839.597 ms. Several clients changed speed between runs, so the timing difference cannot be attributed entirely to the code.

### Eight concurrent workers

Each local job leases a fresh context and verifies cookie and local storage isolation. The timed text workload writes three different values, then independently inspects FormData and input order. The action timer wraps the entire SDK request. Job times also include acquisition, navigation, the verification click and teardown. Each wave tries to acquire one extra slot and checks for BUSY. See [the test](../scripts/load31.mjs).

| Workload | Processes | Jobs | Timed three-field actions | Action p50 / p95 ms |
|---|---:|---:|---:|---:|
| [Mixed, trusted CDP](../bench/load31-trusted8.json) | 1 | 256 | 192 | 44.63 / 79.46 |
| [Mixed, synchronous batch](../bench/load31-sync8.json) | 4 | 640 | 480 | 12.35 / 33.37 |
| [Eight simultaneous fresh forms](../bench/load31-burst8.json) | 4 | 640 | 640 | 17.14 / 30.62 |
| [Twenty edits per page, first run](../bench/load31-repeat8.json) | 4 | 96 | 1,920 | 10.80 / 30.69 |

The mixed workload also tests one delayed checkbox workflow and one job with missing and invalid fields per wave. Their timings are separate. In simultaneous runs all eight pages wait for one another before each timed request. Repeated edits reuse only that job's page and include the first edit. Synchronous batch requires a [separate exact-origin grant](apps.md#synchronous-forms-you-own) and synthetic beforeinput. It was disabled on the public sites.

### Varying browser processes at eight workers

The [process comparison](../bench/load31-grid8.json) used the same 12 waves, 96 fresh jobs and 20 distinct edits per job for each configuration. All 7,680 edits passed with independent readback. Every dispatch starts with eight workers ready. Times include the first action on each page. Resident memory is sampled at the end of selected waves and can miss peaks or count shared pages twice.

| Chromium processes | Action p50 / p95 ms | p99 ms | Slowest ms | Sampled tree RSS max |
|---:|---:|---:|---:|---:|
| 1 | 5.01 / 9.62 | 12.22 | 44.41 | 500 MiB |
| 2 | 6.34 / 12.07 | 17.70 | 38.15 | 720 MiB |
| 4 | 6.76 / 16.63 | 26.43 | 47.78 | 1,083 MiB |
| 8 | 8.74 / 21.22 | 44.81 | 112.25 | 1,595 MiB |

Start with one process per trust boundary on similar hardware. Process count was swept in ascending order on one host. The same four-process test reached 30.69 ms p95 in the earlier run, so use these numbers as capacity measurements with substantial host variability. The shared CI runner also exceeded 25 ms in one four-process run. CI checks every receipt and operation order. The dedicated latency gate uses a single interactive session.

### One-process follow-up with fresh pages

We reran 80 waves per configuration after the process comparison. Each row used eight workers and verified 640 jobs. The 25 ms p95 target held for synchronous text edits in the mixed workload. It did not hold for a coordinated burst on eight fresh pages or for trusted CDP in the mixed workload. These runs are sequential and machine load varies.

| Workload | Timed forms | Action p50 / p95 ms | Whole job p50 / p95 ms |
|---|---:|---:|---:|
| [Mixed, synchronous](../bench/load31-mixed-final.json) | 480 | 10.92 / 20.64 | 339.90 / 611.77 |
| [Simultaneous fresh forms, synchronous](../bench/load31-burst-final.json) | 640 | 15.18 / 29.58 | 422.07 / 704.75 |
| [Mixed, trusted CDP](../bench/load31-trusted-final.json) | 480 | 21.30 / 52.02 | 244.93 / 551.56 |

Synchronous edits had a shorter p95 for the action but a longer p95 for the full mixed job. Choose the mode by event semantics first. The delayed path still waited for the application's receipt.

Use the [setup below](#reproduce) and rerun the commands from the repository root. Set `MAX_FORM_P95_MS=25` on a calibrated load runner to fail the test when p95 reaches 25 ms. The offline report checks all trial keys, durations, paths and aggregates. A failed trial makes the report exit unsuccessfully.

```sh
node bench/report31.mjs
CONCURRENCY=8 WAVES=32 node scripts/load31.mjs
CONCURRENCY=8 WAVES=80 node scripts/load31.mjs
SYNC_FORMS=1 CONCURRENCY=8 WAVES=80 node scripts/load31.mjs
BURST=1 SYNC_FORMS=1 CONCURRENCY=8 WAVES=80 node scripts/load31.mjs
SYNC_FORMS=1 BROWSERS=4 CONCURRENCY=8 WAVES=80 node scripts/load31.mjs
BURST=1 SYNC_FORMS=1 BROWSERS=4 CONCURRENCY=8 WAVES=80 node scripts/load31.mjs
for b in 1 2 4 8; do
  BURST=1 REPEATS=20 SYNC_FORMS=1 BROWSERS=$b CONCURRENCY=8 WAVES=12 node scripts/load31.mjs
done
```

## Earlier 3.1 candidate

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
