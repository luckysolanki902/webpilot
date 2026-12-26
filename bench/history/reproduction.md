# Can you reproduce the browser comparison?

## Webpilot 5.2

[Reproduce all 276 trials](measurements52.md#reproduce) across two burst runs, three browser actions and four library tasks. [Investigate the timing differences](performance52.md). To check the published samples without contacting public sites, run these commands from the repository root after installing both lockfiles.

```sh
node bench/sdk52.mjs --check --release
node bench/report31.mjs bench/sdk52-release-libraries.json
```

## Webpilot 5.0

[macOS arm64](../results/5.0.0) · [Linux x64](../results/5.0.0-linux) · [Hosted run](https://github.com/luckysolanki902/webpilot/actions/runs/51898807155) · [Node SDK, Playwright and Puppeteer](../sdk5-libraries.json)

Both agent runs used [Webpilot 5.0.0](https://github.com/luckysolanki902/webpilot/commit/a43901ea194b751b12aeb8554d98346514e7f8ba). Every client used the same browser on its machine. The Mac used Chromium build 1260 from the root lockfile. Linux used build 1259 from the benchmark lockfile. Compare clients within each machine. Network paths, hardware and browser builds differ across machines. The 5.0.1 documentation patch includes the results and the SDK runner.

To reproduce the SDK comparison, install both lockfiles as shown below. Choose the root browser build with the following commands from the repository root. The single SDK script also supports the historical 3.1 data format.

```sh
npm run build
export PLAYWRIGHT_BROWSERS_PATH="$PWD/bench/runs/sdk-browsers"
node_modules/.bin/playwright install chromium --only-shell
export WP_CHROMIUM="$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f -name chrome-headless-shell -print -quit)"
ROUNDS=12 RESULTS=bench/runs/sdk5-repeat.json node bench/sdk31.mjs
node bench/report31.mjs bench/runs/sdk5-repeat.json
```

The Node test cycles through all six driver orders twice per site. Navigation includes opening Quotes to Scrape or The Internet, clicking a link, and reaching the expected URL at DOMContentLoaded. Form timing starts on an open Selenium or HTTPBin page. Webpilot uses `fillNamed` with `stableMs: 0`. Playwright and Puppeteer fill the named fields sequentially and read the values back. Each tool gets the same additional DOM check 100 ms after timing stops. Startup is recorded separately. No forms are submitted.

Recompute the published tables without visiting a website.

```sh
node bench/report31.mjs bench/sdk5-libraries.json
node bench/compare.mjs report bench/results/5.0.0
node bench/compare.mjs report bench/results/5.0.0-linux
```

For the earlier native SDK comparison, see [Webpilot 3.1, npm 3.0.0, Playwright and Puppeteer](native.md). Recompute the checked-in results offline with `node bench/report31.mjs` from the repository root.

## CLI and MCP clients

Give four clients the same six tasks in Chromium. Keep the failures. Find out whether the answer changes when you count only the controls the client needs to act.

[macOS run](../results/2.2.1) · [Linux run](../results/2.2.1-linux) · [Submit an independent run](https://github.com/luckysolanki902/webpilot/issues/new?template=benchmark.yml) · [Older development runs](https://github.com/luckysolanki902/webpilot/blob/c7a7009bca9cdbdfd47af1fa7f1e110282048ccf/docs/live.md#live-comparisons)

[Download the offline explorer](https://github.com/luckysolanki902/webpilot/raw/refs/heads/main/bench/results/2.2.1/explore.html) and open the file in a browser. Switch sites to inspect individual trials.

## Run on your machine

Use a fresh clone, Node 22.13+ or 24, Git and a supported macOS or Linux system. Use a clean OS profile without existing browser automation settings or credentials. Live tests visit public sites with synthetic data. They never press a form submit button. No model or API key is involved.

```sh
git clone https://github.com/luckysolanki902/webpilot.git
cd webpilot
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
export PLAYWRIGHT_BROWSERS_PATH="$PWD/bench/runs/browsers"
bench/node_modules/.bin/playwright install chromium --only-shell
export WP_CHROMIUM="$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f -name chrome-headless-shell -print -quit)"
test -x "$WP_CHROMIUM" && npm run bench:compare
```

The commands above install headless shell build 1259 from the benchmark lockfile and use it for all four clients. Use an empty browser directory on the first run. Without `WP_CHROMIUM`, the runner uses the root Playwright installation, a different browser build. On Linux, install system dependencies with Playwright's `--with-deps` flag if needed. Compare the browser version in meta.json before comparing machines.

For a 24-trial smoke check use `ROUNDS=1 npm run bench:compare`. Use the default four rounds for balanced order. The runner logs its output directory under `bench/runs/`. Open explore.html locally for a breakdown by site, or read README.md. The first failed task makes the final exit status nonzero. If setup fails, partial JSON may be all that survives.

**Fork option** — In your fork, enable Actions and manually run **Compare browser clients** from the default branch. Download the browser-comparison artifact, including on failed runs. The workflow uses Ubuntu 22.04 because Playwright MCP could not start its Chromium sandbox on the tested ubuntu-latest runner. Hosted runner IPs may be rate-limited. Live sites never gate pull requests.

## How to audit a result

Recompute a table or rebuild the interactive view from the three JSON files. Both work offline with Node alone.

```sh
node bench/compare.mjs report bench/results/2.2.1
node bench/compare.mjs report bench/results/2.2.1-linux
node bench/explore.mjs bench/results/2.2.1
```

Each report records commit, working tree state, platform, browser, client versions and SHA-256 digests of the root and benchmark lockfiles in that order. The scorer rejects missing, duplicate and malformed trials. The recorded pass flag comes from each adapter. Metadata and pass flags are self-reported. Review the execution log and source before trusting third-party data.

| Task | Success rule | Trials per client |
| --- | --- | ---: |
| [Navigation](../live.mjs) | Click Login on Quotes to Scrape, Travel on Books to Scrape, Checkboxes on The Internet or Get started on Playwright. Match the complete destination URL. | 16 |
| [Forms](../forms.mjs) | Fill two Selenium fields or three HTTPBin fields. Read all values back in a separate command. | 8 |

Each suite starts one session per client before timing. Sessions persist across rounds. The starting client rotates for each task and round. No automatic retry replaces a failed trial. Do not combine navigation and form medians.

- **Time** runs from starting the navigation command through checking the result. This includes network delay, command overhead and local processing. Browser launch and explicit post-trial reporting are excluded. Tokenization happens inside the timed form loop and after the navigation timer. Timings reflect the adapters used here. For 16 or fewer successes, nearest-rank p95 is the slowest success.
- **Reply tokens** sum the text the harness consumed, using o200k_base. Webpilot navigation requests a focused 120-token view. Agent Browser uses an interactive snapshot. File-backed Playwright snapshots contribute selected lines plus command output. The comparison depends on these choices. Request text, transport wrappers, tool schemas, images and model inference are excluded.
- **Control tokens** count only the trimmed matched link line or the matched textbox lines in field order, joined with newlines, using the same rule for every tool. These omit verification, so they cannot estimate complete task cost. The older filteredTokens field retains other command text.
- **Calls** count client requests. Some clients batch operations. Webpilot checks fields via wait steps while the other clients evaluate the expected values in the page. These checks share a success condition but use different mechanisms.
- **Pass rate** includes every attempt. Medians and p95 include successful attempts only. Check failure stages before comparing latency. Repeated scripted trials cannot establish autonomous accuracy or production reliability.

## Contribute a counterexample

Use the [replication form](https://github.com/luckysolanki902/webpilot/issues/new?template=benchmark.yml). Include the untouched JSON files and generated table, even when another tool wins. Share a public workflow run if possible. Omit credentials, raw page contents, logs containing private data and local paths. Flag affiliation and adapter changes. To propose a faster client configuration, report both configurations on the same machine.

Both checked-in samples were run by the project. Independent results belong in separate linked records with the operator, revision and environment disclosed. Never pool runs across machines or silently replace earlier results.
