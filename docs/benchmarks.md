# Browser measurements · 25 December 2026

## Public sites

The measured task was to open a page, find a named link from a browser observation, click its reference and verify the destination URL. Each client reached all four destinations in every round. No account, credentials, form submissions, remote writes or model requests were involved.

| Client | Verified | Median ms | p95 ms | Maximum ms | Median response tokens |
|---|---:|---:|---:|---:|---:|
| Webpilot 2 MCP | 20/20 | 825.5 | 4,635 | 23,338 | 54 |
| Playwright MCP 0.0.88 | 20/20 | 1,467.5 | 4,813 | 11,681 | 235 |
| Playwright CLI 0.1.27 | 20/20 | 2,052.5 | 10,352 | 10,961 | 233 |
| Vercel Agent Browser 0.45.1 | 20/20 | 965 | 6,818 | 11,281 | 1,896 |

[First series](../bench/live.json) has three rounds. [Repeat](../bench/repeat.json) has two more after adding projection caching, opt-in ref recovery and refining deadlines and budget packing. The table pools the two development builds. Median times in the first and repeat series were 817 and 918 ms for Webpilot, 1,433.5 and 1,888 ms for Playwright MCP, 2,023.5 and 2,224 ms for Playwright CLI, and 965 and 999.5 ms for Agent Browser. The sample is too small for a general speed ranking. The nearest-rank p95 is just the second slowest of 20.

The slowest trial took 23.338 s. Webpilot spent 18.733 s opening Quotes to Scrape and locating the link, then 4.605 s acting and verifying. The same first task after a fresh process launch in the repeat took 2.517 s. Network time, machine load, client and browser behavior are mixed. No cause has been established. The benchmark uses individual operation timeouts, so elapsed task time can exceed any single timeout.

### Method

| Start | Link | Expected path |
|---|---|---|
| https://quotes.toscrape.com/ | Login | /login |
| https://books.toscrape.com/ | Travel | /catalogue/category/books/travel_2/index.html |
| https://the-internet.herokuapp.com/ | Checkboxes | /checkboxes |
| https://playwright.dev/ | Get started | /docs/intro |

- Node 22.17 on Apple Silicon macOS. Each client used a fresh profile, separate processes and the same Chromium headless shell build 1259. Webpilot uses Playwright 1.66.1, with the executable overridden in this comparison. Playwright CLI and MCP use their own published dependencies. The standard e2e suite uses the Playwright-managed binary in CI.
- Serial calls, rotated tool order by site and round. Browser sessions are warm and reused within each series, so later trials can benefit from caching. Local development and tests also ran during portions of the experiment. Timings include client process launches per CLI call, browser work and local file lookup. Initial daemon startup, tool discovery, model latency and token accounting are outside the timer.
- Webpilot uses focused navigation with a 120-token cap then a click with an expected URL. Playwright tools use navigation, local matching of one line in a linked snapshot when available and click. Agent Browser uses open, interactive snapshot, click, then get URL for evidence. Calls and output are deliberately visible in the [harness](../bench/live.mjs). These represent specific integrations, not the fastest possible code using each underlying library.
- The token column estimates text that the harness receives using o200k_base. Cached input, model output, tool schemas, protocol envelopes and actual invoices were not measured. A full snapshot saved on disk is not automatically charged. We count the matched line for file-backed results. In-memory results include the returned text.
- For sensitivity, the repeat also counted only the matching snapshot line while retaining action replies and separate metadata. Median tokens under that assumption were 20 Webpilot, 235 Playwright MCP, 233 Playwright CLI and 42.5 Agent Browser. Filtering can substantially narrow the gap. These are simulated prompt sizes, not additional timed trials.
- The assertion covers URL equality. It cannot certify page rendering, payment success, business state, navigation safety or arbitrary autonomous task completion. Other relevant comparisons include scripted Playwright, different wait settings and equivalent local filtering. A live regression should be reproduced with an independent page-state assertion before making a reliability claim.

## Controlled latency

The [local performance test](../tests/e2e/performance.test.ts) creates a 100-product inventory. It checks 20 immediate clicks and two delayed changes. The page independently records one request per click, with no replay. In one local run the median was 67 ms, p95 was 83 ms and the 350/900 ms changes were confirmed after 407/960 ms. The opening view used 10 estimated tokens. CI repeats this test three times and prints all samples. Failure gates allow shared-runner variance but reject a fixed half-second delay in the median. Run `npm run build && npm run perf` after installing the browser.

## Reproduce an opt-in comparison

Use a trusted public-network environment and respect each site's traffic policy. The harness uses a new temporary directory and removes its own temporary browser files. The separate benchmark lockfile keeps comparison tools out of the shipped CLI.

```sh
npm ci
npm run build
npm ci --prefix bench --ignore-scripts
export WP_CHROMIUM=/absolute/path/to/chrome-headless-shell
ROUNDS=3 npm run bench:live
node bench/report.mjs bench/latest.json
npm run bench:report
node bench/report.mjs bench/repeat.json
```

The last two commands read committed measurements. The live runner retains partial results and exits nonzero on failed trials. Review stage, pass count and elapsed times together. Public benchmarks do not run automatically in PRs.

## Tool discovery

The default Webpilot MCP list contains 23 tools. Serializing just their names, descriptions and input schemas took 5,054 o200k_base tokens locally. The opt-in `--mcp --compact` list took 280 tokens for two tools, a 94% reduction in this specific serialization. The compact transport test guards against exceeding 600 tokens. A client may defer tool discovery or cache it. Each detailed `web_help` call adds its own cost. These counts are separate from the live results above, which used standard MCP.
