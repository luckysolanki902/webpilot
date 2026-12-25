# Webpilot 4.0 performance and reliability

The first question for a burst is how long a person waits for a verified result. Report each user's latency from arrival, including queue time. Then measure how long it took to finish the whole burst. All timings below are milliseconds. A smaller number is better except for throughput.

Measurements used macOS arm64, Node 22.17.0, Playwright 1.66.1 and Chromium 161.0.8219.4. The baseline is tag `v3.1.0`. The public and local tests answer different questions. They do not measure a paid cloud provider, network login, inference time, or a mobile UI. The source, timing records and historical runs are included. These are small development benchmarks on a shared machine. Network variation and host load matter.

## Public web tasks

Four concurrent arrivals per burst, two active slots. Each client ran one cold burst and four warm bursts, for 20 attempts each. The order of sites and clients rotates. A burst reads exact text on [Selenium](https://www.selenium.dev/selenium/web/web-form.html), [Quotes to Scrape](https://quotes.toscrape.com/), [HTTPBin](https://httpbin.org/forms/post) and [The Internet](https://the-internet.herokuapp.com/). Two sites also require filling public demo fields and checking stability for 100 ms. A separate DOM check verifies the exact URL, target uniqueness, expected text and requested field values and validity. No sign-ins, submissions or action retries.

3.1 default returns a snapshot on open. Tuned 3.1 requests no snapshot and extracts the target directly. Both use a FIFO caller queue because 3.1 returns BUSY when saturated. The 4.0 client uses a fair scheduler, targeted view, conservative internal token accounting and two single-use blank pages prepared before warm bursts. All clients create a fresh context per job and use identical outcome checks.

| Warm measurement | 3.1 default | 3.1 tuned | 4.0 |
|---|---:|---:|---:|
| First verified result p50, ready workers | 638 | 942 | 575 |
| First verified result p50, including preparation | 638 | 942 | 633 |
| Queue p50 / p95 | 182 / 1,299 | 198 / 1,694 | 144 / 1,245 |
| Processing p50 / p95 | 928 / 2,220 | 981 / 2,536 | 891 / 2,120 |
| Per-user total p50 / p95, ready workers | 1,295 / 3,141 | 1,590 / 3,800 | 1,206 / 2,989 |
| Per-user total p50 / p95, including preparation | 1,295 / 3,141 | 1,590 / 3,800 | 1,268 / 3,045 |
| All four finished p50, including preparation | 2,536 | 2,905 | 2,600 |
| Jobs/s including preparation | 1.534 | 1.348 | 1.538 |
| Maximum sampled warm process-tree RSS, MiB | 562 | 555 | 479 |
| Raw response tokens across 16 warm jobs | 3,536 | 272 | 272 |
| Agent output tokens with optional 4.0 receipt summary | 3,536 | 272 | 120 |
| Verified attempts including cold | 20/20 | 20/20 | 20/20 |

**Trade-offs.** Including setup, first result improved by just 5 ms against default 3.1. That difference is within ordinary variation. Median time for the whole burst was 64 ms slower against default and 305 ms faster against tuned 3.1. The default configuration sometimes beat tuned 3.1, especially on network-bound tasks. The public results cannot establish an unconditional speedup. Individual p95 is the maximum of only 16 warm samples. Reliability tied in this sample.

Preparation took a median 58 ms. Warm queue time starts after preparation. The inclusive columns put that time back for each user. Processing covers acquisition, navigation, reading, optional form work, independent verification and closing. The single cold bursts took 6,521 / 5,723 / 3,603 ms to finish. Cold results were noisy. An [earlier public run](../bench/sdk4-development.json) measured 3,019 / 2,979 / 3,074 ms respectively. The [final public run](../bench/sdk4-public.json) includes the targeted read optimization and compact summaries.

Output tokens are counted by the parent process with `o200k_base` on the actual selected text and form receipts. The compact variant replaces a fully verified named-field receipt with its checked count and driver. Partial outcomes cannot be compacted. A full snapshot contains much more context. No provider framing, input tokens, reasoning or billing is measured. Tree RSS sampled roughly every 100 ms can miss peaks and double-count shared memory.

## Ten simultaneous authenticated jobs on a local fixture

[Raw results](../bench/profile4-local.json) · [Paired runner](../bench/profile4.mjs) · [Load fixture](../scripts/load4.mjs)

3.1 lacks a profile API, so a benchmark-only adapter uses its internal attachment function with a caller-supplied restore gate, saved-state check and one preflight rebuild. Both versions run the same ten synthetic identities, a maximum of two concurrent restorations and a separate live account check. The verification page checks server cookie ownership, local storage, IndexedDB and absence of transient session storage. The form changes three values and rotates a cookie. The oracle checks ordered events, final values and the state revision. Wrong, missing, stale and revoked identities must stop before editing.

Each variant runs twice in A–B–B–A order, twelve waves of ten in each process. Warm results exclude each first wave. There are 220 warm jobs and 22 warm bursts per variant. Elapsed time includes dispatch. Profile queue time covers waiting to restore. Processing is the remaining pool time. Both use immediate readback on this controlled synchronous form.

| Measurement | 3.1 with adapter | 4.0 ProfilePool |
|---|---:|---:|
| First result p50 / p95 | 365 / 557 | 245 / 471 |
| Queue p50 / p95 | 373 / 993 | 341 / 901 |
| Processing p50 / p95 | 427 / 615 | 287 / 599 |
| Per-user total p50 / p95 | 848 / 1,486 | 671 / 1,365 |
| Per-user p99 / maximum | 1,785 / 1,802 | 1,717 / 1,908 |
| All ten finished p50 / p95 | 1,263 / 1,800 | 1,011 / 1,702 |
| Initial burst, all ten finished p50 | 1,599 | 985 |
| Warm throughput, jobs/s | 7.67 | 8.97 |
| Maximum sampled process-tree RSS, MiB including seeding | 841 | 720 |
| Verified jobs including initial waves | 240/240 | 240/240 |

The slowest warm 4.0 job took 1,908 ms, 106 ms longer than the slowest 3.1 job. It spent 1,595 ms waiting for one of the two restoration slots and 313 ms processing. Check the queue distribution as well as throughput when setting this limit. The bursts arrived together. A first result counts the earliest completion, regardless of submission order.

The first implementation had a [per-user p95 regression](../bench/profile4-before-reuse.json) from 1,343 to 1,528 ms. For a single origin with IndexedDB, 4.0 now retains the newly created local verification page inside the same fresh context for the account's first navigation. All requests on that empty page are intercepted locally until the inert document loads. Storage is checked before the application request. The page is destroyed with the context. This avoids starting a second renderer for the first user request. See also the [initial six-wave trial](../bench/profile4-development.json). It showed high host variability.

The [first reuse run](../bench/profile4-reuse.json) improved per-user p95 to 1,117 ms from 1,479 ms. A [trial with an extra blank navigation](../bench/profile4-blank.json) put it back above the baseline at 1,406 ms versus 1,144 ms. The final version keeps the page and intercepts the exact synthetic URL on the page's Chromium session. A regression test checks that fetching it again and navigating back never request it from the server.

The final sample needed no rebuilds. Synthetic tests prove that the tested values survived a Chromium restart. A separate integration test also closes the queue and reopens it from disk. No real multi-day login or distributed failover was tested. SQLite, model, cloud and human wait times are outside the local paired measurement.

## Reproduce

Use a clean checkout with the baseline tag available. The measurement used the same locked dependency tree for both builds. Run external comparisons sparingly. CI validates the stored observations and executes the local load fixture without depending on the example sites.

```sh
npm ci --ignore-scripts
npm run build
npx --no-install playwright install chromium --only-shell
export WEBPILOT31="$(mktemp -d)"
git archive v3.1.0 package.json package-lock.json tsconfig.json src scripts/build.mjs | tar -xf - -C "$WEBPILOT31"
(cd "$WEBPILOT31" && npm ci --ignore-scripts && node scripts/build.mjs)
WAVES=4 CAPACITY=2 RESULTS=bench/sdk4-public.json node bench/sdk4.mjs
WAVES=12 RESTORES=2 node bench/profile4.mjs
node bench/sdk4.mjs --check
node bench/profile4.mjs --check
WAVES=12 node scripts/load4.mjs
```

[Back to backend setup](backend.md) · [Current audit evidence](audits.md)
