# Native browser SDK comparison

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

## Reproduce

Run from the repository root with Node 22.13+ and permission to automate the four sites. Select the same headless shell executable across all clients. Supply an absolute WP_CHROMIUM path or use the Playwright full Chromium installation.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npx --no-install playwright install chromium
ROUNDS=6 npm run bench:sdk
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
