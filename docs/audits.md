# Webpilot 5.4 release review

The [tested revision](https://github.com/luckysolanki902/webpilot/commit/defdbc12a40afdf13fbe4ca5ad82a048af81e6da) passed all 14 CI checks. It met 110 of 283 performance checks. The maintainer approved the release with those misses recorded. The [full decision](../bench/sdk54-gate.json) includes slower runs, ties and failed timing targets.

These grades summarize the evidence for each configuration. A+ indicates that the named checks all passed. A indicates a coverage or deployment limit. B indicates a missed target. The grades are maintainer assessments and do not certify a production deployment.

| Review | Grade | Evidence and limits |
|---|---|---|
| 1. Dependencies and build | A | The [CI workflow](../.github/workflows/ci.yml) passed the high-severity dependency checks and moderate-severity production check. The [package allowlist](../scripts/package.mjs) verifies 82 files and excludes install hooks. The first-use browser download depends on Playwright and its distribution infrastructure. |
| 2. Transport and isolation | A | The [isolation tests](../tests/unit/isolation52.test.ts) and container job passed. Trusted Playwright callbacks can access the browser process. Restrict untrusted jobs with separate infrastructure and egress controls. |
| 3. Sensitive data | A | The [receipt lookup](../src/core/view.ts) uses fixed status strings and field counts. It contains no customer-entered values. Browser storage, logs and downloaded files still require application-level access controls and retention limits. |
| 4. Target identity and accuracy | A+ | [Fresh browser tests](../tests/e2e/first54.test.ts) check navigation changes, resets, replacement controls, cancellation and concurrent contexts. All 24 first visits and 32 warm SDK visits passed independent checks. A delayed change after the last check can still invalidate an edit. |
| 5. Concurrency and reliability | A | Webpilot verified all 56 queued jobs in the [first run](../bench/sdk54-public.json) and [repeat](../bench/sdk54-repeat.json). A preliminary development run had navigation failures. The release runs cover four arrivals on two slots. They do not establish a production concurrency limit. |
| 6. Latency and resources | B | Five of 12 immediate first edits took less than 25 ms. All 16 warm edits did. Warm queue latency improved over direct Playwright in both runs, while Webpilot used more peak memory. [Read the results and limits](benchmarks.md). |
| 7. Tokens and omissions | A | All 24 fresh form receipts matched the reference o200k_base count. [Tests](../tests/unit/receipts54.test.ts) cover 128 canonical successful receipts and variations, including reordered fields and invalid outcomes. Very large or pathological output may use a conservative byte bound. Visible reply tokens exclude model prompts, images and transport overhead. |
| 8. Packaging and compatibility | A | The [CI run](https://github.com/luckysolanki902/webpilot/actions/runs/51926873459) checked Node 22 and 24, three browser engines, Python packaging and Rust on Linux and macOS. Windows and headed first use were outside the matrix. |

## Automatic browser installation

The first browser action from the CLI, a named session, the local SDK or stdio MCP installs the matching Chromium when it is missing, then continues with the original navigation. Nothing has reached a page at that point, so no browser action is repeated. Warm starts do not run the installer. Progress goes to stderr.

- Set `WEBPILOT_SKIP_BROWSER_INSTALL=1` to turn it off everywhere, or pass `autoInstall: false` to the SDK. `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` and npm's offline setting also turn it off.
- It never applies to `WP_CHROMIUM`, `executablePath`, Firefox, WebKit, HTTP MCP or the hosted service. These report what is missing and how to fix it.
- It never installs system packages or removes other browsers from the cache. On Linux, missing system libraries still need the operator.
- A failed download reports the manual command and is attempted again on the next navigation.

## Test evidence

Each Node version passed 879 unit tests and 275 browser tests. The separate coverage job passed 1,156 tests across 56 files and reported 84.46% line coverage. The parity job passed 20 tests. These jobs have overlapping coverage. The [documentation build](https://github.com/luckysolanki902/webpilot/actions/runs/51926873381) checks the rendered guides, examples and browser interactions.

```sh
npm run typecheck
npm run lint
node bench/verify54.mjs
WP_ALL_BROWSERS=1 npm run coverage
node scripts/firstrun53.mjs
node scripts/visual52.mjs
node scripts/parity52.mjs
WAVES=50 node --expose-gc scripts/load53.mjs
npm run verify:package
npm run smoke
bash scripts/python-package.sh
```

[Public measurements](benchmarks.md) · [Complete audit history](../bench/history/audits.md) · [CI](../.github/workflows/ci.yml)

## Container findings

The [recorded container scan](../bench/history/audits.md#container-findings) reported high and critical Debian package matches on the tested image. The report covers that image and database snapshot only. [Scan the actual deployment image](../deploy/README.md) and review the [security policy](../SECURITY.md) before use.
