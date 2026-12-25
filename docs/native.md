# Native browser SDK comparison

## Release comparison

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

One Webpilot 3 candidate, Playwright 1.66.1 and Puppeteer Core 26.3.0 shared Chromium headless shell 161.0.8219.4 on macOS arm64 and Node 22.17. Each ran six rotations on four public sites. All 72 trials passed. This was a project measurement. Public sites and network latency change.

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

## Reproduce the current comparison

Run from the repository root with Node 22.13+ and permission to automate the four sites. Select the same headless shell executable across all clients. Supply an absolute WP_CHROMIUM path or use the Playwright full Chromium installation.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npx --no-install playwright install chromium
ROUNDS=8 npm run bench:sdk
```

The runner saves bench/sdk-latest.json. Use RESULTS to select a different path. The command exits nonzero for any failed trial.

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
