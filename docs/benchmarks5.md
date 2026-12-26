# Webpilot 5.0 versus 4.0

## Release tests

Tests used Node 22.17.0, Chromium with Playwright 1.66.1 and macOS arm64. The 4.0 comparator is [12a585b](https://github.com/luckysolanki902/webpilot/commit/12a585b8d54f2eda10154e71c5611a16a6fc4a5e). The deadline fix later merged into 4.0 affects BrowserWorker, outside these direct pool comparisons. Times in the tables are milliseconds. All measurements include client overhead. Queue and processing divide the job at dispatch. Peak process-tree RSS is sampled approximately every 100 ms and can double-count shared pages or miss short spikes. It is an observation on this host, never a memory limit.

### Durable accounts

The single-origin test uses ten simultaneous arrivals, two slots, encrypted SQLite and a fresh context for each task. The server requires a rotating HttpOnly cookie. In full mode, the page must also read the correct revision from local storage and IndexedDB, confirm session storage is empty and write the next revision before displaying the account marker. The worker verifies that marker before filling and checking three fields. The synchronous local fixture uses immediate readback. No real account credentials, model calls or form submissions are involved.

Each comparison runs 4.0, 5.0, 5.0, 4.0 in separate processes. Each process enrolls ten synthetic identities, restarts the browser and store and runs a cold wave. The warm results exclude enrollment and cold startup. Memory includes them. The Rust full-profile worker uses `compactForms` for HTML and supports JSON-compatible records. The 4.0 reference uses ProfilePool. Full mode passed 520 jobs over twelve waves plus enrollment per trial. Cookie-only passed 360 over eight waves plus enrollment.

| Measurement | 4.0 full | 5.0 full | 4.0 cookies | 5.0 cookies |
|---|---:|---:|---:|---:|
| First of ten, median | 220 | 97 | 119 | 90 |
| All ten finished, median | 1,127 | 494 | 634 | 459 |
| User median | 674 | 297 | 379 | 268 |
| User p95 | 1,210 | 522 | 674 | 471 |
| Queue p95 | 989 | 424 | 528 | 377 |
| Processing median | 220 | 96 | 123 | 89 |
| Jobs/s | 8.61 | 19.80 | 15.21 | 21.50 |
| Peak RSS, MiB | 695 | 432 | 686 | 393 |

The five burst goals are first result under 150 ms, user median under 400 ms, queue p95 under 500 ms, throughput above 15/s and peak RSS below 500 MiB. Both Rust configurations met those in the isolated run. They are sensitive to competing work. During concurrent service builds and scans, Rust full-profile median reached 407 ms and queue p95 reached 575 ms. The cookie-only Rust run regressed to 10.0 jobs/s versus 13.4 for 4.0.

The separate Playwright compatibility workload includes a second navigation and a different queue. The new compact mode on that path reached 531 MiB, 546 ms median latency and 10.26 jobs/s versus 653 MiB, 744 ms and 8.46 jobs/s in 4.0. Complex profiles requiring the compatibility path remain above the memory goal.

[Full raw data](../bench/storage5-isolated.json) · [Cookies](../bench/cookies5-isolated.json) · [Playwright profiles](../bench/profile5-isolated.json) · [Contended full profiles](../bench/storage5-local.json) · [Contended cookies](../bench/cookies5-final.json) · [Contended Playwright profiles](../bench/profile5-compact.json)

### Linux memory budget

On the [first x64 release run](https://github.com/luckysolanki902/webpilot/actions/runs/51896517646/job/160449839989), the full-profile worker reached 620 MiB of summed RSS with two slots and 511 MiB with one. The two-slot run handled 33.15 jobs/s with a 181 ms user median. Fresh Rust CLI reads on the 5.0 session took 2.53 ms at the median. These are runner-specific observations.

The [container job](../.github/workflows/ci.yml) also runs the full fixture with a 480 MiB cgroup limit, swap disabled, two slots, Chromium sandboxing enabled and no external network. It checks 130 jobs including enrollment, verifies the configured limit and reports the kernel's peak charge and OOM kills. That charge includes the test server, SQLite, Node, the Rust engine and Chromium. Summed process RSS counts shared pages in each process and can be higher. Keep the two measures separate when sizing a deployment.

### Public sites and commands

All 108 jobs on four public demo sites passed. Each of the three clients had one cold burst and eight warm bursts of four jobs. The measured public run overlapped service build and scan activity. Rust cut median latency but had worse p95 and throughput than 4.0. The same compact receipt contains the same information across clients.

| Warm comparison | 4.0 SDK | 5.0 SDK | 5.0 Rust |
|---|---:|---:|---:|
| User median | 1,944 | 1,647 | 1,541 |
| User p95 | 4,824 | 3,427 | 5,340 |
| Queue p95 | 1,751 | 1,477 | 1,584 |
| Processing median | 1,052 | 1,047 | 1,030 |
| Jobs/s | 1.08 | 1.28 | 1.06 |
| Warm peak RSS, MiB | 464 | 476 | 393 |
| Compact output tokens | 240 | 240 | 240 |

A fresh command on an already open 5.0 session took a median of 5.83 ms for Rust and 52.42 ms for Node 4.0, with p95 of 6.85 and 55.47 ms. The sixth goal was a median below 5 ms. It was missed on macOS. All 320 reads were verified. The comparisons below describe the earlier implementation and the measurement method.

[Public data](../bench/sdk5-final.json) · [Fresh processes](../bench/cli5-isolated.json) · [Earlier release trial](../bench/cli5-final.json)

Use the setup under [Reproduce](#reproduce). For the additional full-profile cases, run these commands from the repository root with WEBPILOT40 set. CI also records results on Linux.

```sh
STORAGE=full WIDTH=2 WAVES=12 RESULTS=bench/runs/full-native.json node bench/cookies5.mjs
WIDTH=2 WAVES=8 RESULTS=bench/runs/cookie-native.json node bench/cookies5.mjs
COMPACT_FORMS=1 WAVES=6 RESTORES=2 RESULTS=bench/runs/compact-sdk.json node bench/profile5.mjs
```

---

# Development comparisons before the release

The 5.0 preview adds a Rust command client and an optional Chromium worker. Full profiles still run through Playwright. Pick a path by the state and controls your task needs. The [native guide](native5.md) describes the supported subset.

Tests ran on macOS arm64 with Node 22.17.0, Playwright 1.66.1 and a local Chromium headless shell. The reference is [the 4.0 candidate](https://github.com/luckysolanki902/webpilot/commit/12a585b8d54f2eda10154e71c5611a16a6fc4a5e). All latencies below are milliseconds. The ten-account goals apply to warm bursts on a loopback fixture, with the memory goal covering the entire trial. A warm browser still creates a fresh context per job. Samples are descriptive and timing varies with the host and network.

## Real sites

Each of three clients ran nine bursts of four jobs with two slots. Visits rotated among Selenium Web Form, Quotes to Scrape, HTTPBin and The Internet. Every task checked a unique selector, expected text and final URL. Two sites also received synthetic drafts with a 100 ms stability interval and an independent DOM readback. No form was submitted and no login was used. There were no action retries. **All 108 tasks passed**, including 54 drafts. One cold burst per client is excluded from the warm figures.

| Warm measurement | 4.0 SDK | 5.0 SDK | 5.0 Rust |
|---|---:|---:|---:|
| First result, median | 652 | 646 | 619 |
| All four finished, median | 2,715 | 2,640 | 2,572 |
| User latency, median | 1,359 | 1,349 | 1,234 |
| User latency, p95 | 2,988 | 7,230 | 2,848 |
| Slowest user | 3,026 | 10,040 | 4,419 |
| Queue, median / p95 | 146 / 1,463 | 152 / 2,463 | 174 / 1,228 |
| Processing, median / p95 | 922 / 2,149 | 917 / 4,584 | 892 / 2,357 |
| Jobs per second | 1.49 | 1.13 | 1.48 |
| Peak tree RSS, MiB | 495 | 555 | 411 |
| Output tokens, regular / compact | 544 / 240 | 544 / 240 | 240 / 240 |
| Verified jobs | 32/32 | 32/32 | 32/32 |

User latency includes SDK page preparation, wait, browser work, checks and disposal. Queue and processing start at dispatch, after any preparation. Rust uses no page priming. Throughput divides jobs by the sum of complete burst durations. The single cold bursts finished in 3,266 / 3,716 / 3,115 ms respectively. The highest RSS across cold and warm samples was 543 / 555 / 415 MiB.

Rust improved warm median latency by 9.2% and p95 by 4.7%. Its worst result took 4,419 ms, including 3,492 ms navigating The Internet. Two slow navigations in a single 5.0 SDK burst reached 7,482 and 4,452 ms before counting the queue. The same SDK finished with p95 of 2,942 ms in the previous four-round trial. In that shorter run Rust p95 was 3,415 ms versus 2,997 ms in 4.0. Network timings and throughput do not establish a consistent winner.

Counts use `o200k_base` on returned text and receipts. The Rust adapter returns a short checked-field count. The SDKs can return a full receipt or the same summary. Compact replies cost the same number of tokens across all three clients. Model inputs, tool definitions, inference and protocol framing are excluded.

[Eight rounds and cold start](../bench/sdk5-extended.json) · [Four rounds](../bench/sdk5-public.json) · [Earlier development run](../bench/sdk5-development.json) · [Method](../bench/sdk5.mjs)

## Ten simultaneous full-profile arrivals

All 600 jobs passed. Each mode ran two ten-wave trials with ten identities and up to two concurrent restores. The order was 4.0, 5.0, prepared 5.0, then the reverse. Each process enrolled synthetic accounts and closed Chromium before the first wave. The 180 warm jobs per mode restored cookies, local storage and IndexedDB, checked the user, edited a synchronous draft, rotated state and closed the context. The scheduler runs locally without a durable queue in this fixture.

| Warm measurement | 4.0 | 5.0 on demand | Goal |
|---|---:|---:|---:|
| First of ten, median | 251.7 | 149.0 | <150 |
| All ten finished, median | 1,019 | 591 | |
| User latency, median | 656 | 389 | <400 |
| User latency, p95 | 1,180 | 734 | |
| Slowest user | 1,539 | 885 | |
| Queue, median / p95 | 370 / 842 | 186 / 491 | p95 <500 |
| Processing, median / p95 | 262 / 365 | 179 / 277 | |
| Restoration, median | 188 | 109 | |
| Jobs per second | 9.44 | 15.94 | >15 |
| Peak tree RSS, MiB | 690 | 722 | <500 |

These gains come from restoring supported snapshots in a single intercepted local page and reusing that page for the job. Complex state keeps the general restoration path. The first-result and queue goals passed narrowly. Peak memory increased. In a separate sweep limiting live contexts to two or three, peak RSS fell to 566 or 617 MiB and throughput dropped to 11.55 or 12.31 jobs/s.

Preparing ten full profiles during idle time brought the post-arrival first result down to 52 ms, median user latency to 167 ms and p95 to 347 ms. Peak RSS reached 1,259 MiB. Charging preparation to the request raised the first result to 438 ms, median user latency to 558 ms and p95 to 752 ms. Throughput fell from 32.49 to 14.40 jobs/s after including setup. Use this option only when the next account is predictable and memory is available.

[Paired data](../bench/profile5-local.json) · [Context limit sweep](../bench/lean5-local.json) · [Development trial](../bench/profile5-development.json)

## Ten simultaneous cookie-only arrivals

Both clients used two execution slots, a disk-backed encrypted job store and ten distinct accounts. Each trial enrolled accounts, restarted the browser and store, then ran sixteen bursts with a different arrival order. A local HTTP server checked the previous cookie revision and issued a fresh HttpOnly cookie. Each draft checked three fields immediately on a synchronous page. The baseline used 4.0 ProfilePool. The 5.0 native path used `runClaim`. No local storage, IndexedDB or external sign-in was involved.

All 680 jobs passed across four trials in A B B A order, including enrollment and restart. The table uses 300 warm jobs per client. Queue time includes enqueue, waiting for an execution slot, claim and browser queue. Processing includes checks, closing the context and committing the result. Memory includes enrollment and restart.

| Warm measurement | 4.0 | 5.0 Rust | Goal |
|---|---:|---:|---:|
| First of ten, median | 100 | 84 | <150 |
| All ten finished, median | 509 | 430 | |
| User latency, median | 303 | 267 | <400 |
| User latency, p95 | 617 | 520 | |
| Slowest user | 947 | 754 | |
| Queue, median / p95 | 204 / 472 | 178 / 413 | p95 <500 |
| Processing, median / p95 | 101 / 161 | 83 / 138 | |
| Jobs per second | 17.90 | 21.56 | >15 |
| Peak tree RSS, MiB | 714 | 421 | <500 |

The two-slot Rust path met all five goals in this test. The 4.0 baseline also met four. In the earlier eight-round run after adding draft recovery, Rust queue p95 reached 514 ms. We combined claim transfer and lease renewal into one commit and used read-only ownership checks before subsequent fields. Host variability affects both versions, so the entire change in queue time cannot be attributed to that optimization. In a separate three-slot development trial, Rust peak RSS reached 506 MiB.

[Sixteen rounds](../bench/cookies5-extended.json) · [Before lease optimization](../bench/cookies5-release.json) · [Before draft recovery](../bench/cookies5-two.json) · [Earlier development](../bench/cookies5-development.json) · [Three-slot trial](../bench/cookies5-local.json)

## Fresh command on an open session

Each sample launches a separate command process and parses a verified `extract` result on an already loaded loopback page. It excludes session startup and page navigation. A Node parent alternates the clients for 80 measured pairs after four warm-up pairs on each server. All 320 measured reads returned the expected text.

| Server | 4.0 Node CLI median / p95 | 5.0 Rust CLI median / p95 |
|---|---:|---:|
| 4.0 | 54.11 / 61.09 | 6.55 / 8.73 |
| 5.0 | 54.18 / 59.93 | 6.46 / 8.37 |

On the same 5.0 server, the new client was about 8.4 times as fast. It missed the fresh command median goal of 5 ms on this machine. A separate Python parent observed a median of 7.78 ms versus 54.95 ms.

[Release build](../bench/cli5-release.json) · [Python parent](../bench/cli5-python.json) · [First trial](../bench/cli5-first.json) · [Second trial](../bench/cli5-local.json)

## Reproduce

Use a native macOS or Linux host with Node 22.13+ or 24, Rust 1.87+, npm and a sandbox-capable Chromium environment. Run the commands from this checkout. Keep other benchmarks idle and record every failure. The public command contacts the four demo sites. The other browser commands use local fixtures.

```sh
npm ci --ignore-scripts
npm run build
npm run native:build
npx --no-install playwright install chromium --only-shell
export WEBPILOT40="$(mktemp -d)"
git archive 12a585b8d54f2eda10154e71c5611a16a6fc4a5e | tar -xf - -C "$WEBPILOT40"
(cd "$WEBPILOT40" && npm ci --ignore-scripts && node scripts/build.mjs)
node scripts/compat5.mjs
mkdir -p bench/runs
RESULTS=bench/runs/cli.json node bench/cli5.mjs
RESULTS=bench/runs/cli-python.json python3 bench/cli5.py
WAVES=10 RESTORES=2 RESULTS=bench/runs/full.json node bench/profile5.mjs
WAVES=8 RESULTS=bench/runs/limits.json node bench/lean5.mjs
WAVES=16 WIDTH=2 RESULTS=bench/runs/cookies.json node bench/cookies5.mjs
WAVES=8 CAPACITY=2 RESULTS=bench/runs/public.json node bench/sdk5.mjs
```

Pass `--check` to the corresponding Node runner with the same `RESULTS` to validate an existing report offline. RSS sampling polls the worker and descendants approximately every 100 ms. It can double-count shared pages and miss brief peaks. The experiments measure browser and scheduler work without an LLM, hosted proxy or external login provider. They cannot predict capacity for arbitrary customer sites or guarantee that a login will survive expiry.
