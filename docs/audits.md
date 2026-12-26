# Webpilot 5.3 release review

These are maintainer assessments for the configurations below. A+ means all checks for a named contract passed with direct evidence. A indicates a deployment or coverage limit. B means a measurable target remains unmet. These grades do not certify a production deployment or replace an independent security review.

| Review | Grade | Evidence and limits |
|---|---|---|
| 1. Dependencies and build | A | npm reported zero known advisories across full, production and benchmark trees and verified 169 signatures and 50 attestations. The package keeps its 82-file [allowlist](../scripts/package.mjs) and has no install script. First use now downloads Chromium through the pinned Playwright installer. That download relies on HTTPS and Playwright's host, and Webpilot does not check a separate digest. |
| 2. Transport and isolation | A | The hosted service, HTTP MCP and durable worker never download a browser. [First-run tests](../tests/e2e/firstrun53.test.ts) check this for HTTP MCP. The [boundary tests](../tests/unit/isolation52.test.ts) still pass. Trusted Playwright callbacks can access the browser process, so untrusted code still needs infrastructure isolation. |
| 3. Sensitive data | A | Launch and install errors omit paths, mirror addresses and proxy credentials. Tests place a credential in the mirror URL and look for it in all output. Installer output is reduced to download percentages. Saved files are never overwritten, and duplicate matches are reported without the selector or page text. Operators still configure retention and disk quotas. |
| 4. Target identity and accuracy | A+ | All 368 public trials passed across the complete test matrix, including internal controls and no form was submitted. During this work, 5.3 briefly reported some discarded uploads as verified. Fixtures now cover files cleared in a microtask, a zero-delay timer or a change handler. Three engines passed the [upload, prompt and destination checks](../tests/e2e/engines53.test.ts). A page that discards a file later is outside this check. |
| 5. Concurrency and reliability | A+ | The [queued load test](../scripts/load53.mjs) [verified 800/800 jobs](../bench/sdk53-load.json) with 16 arrivals on eight slots. It refused all 800 discarded uploads, all 50 overflow jobs and all 50 cancelled jobs, and closed every context. Separate processes starting together shared one browser download. This covers one host and does not establish fleet capacity. |
| 6. Latency and resources | B | Direct Playwright delivered 22% and 11% more warm jobs per second in the two public runs, had lower p95 user latency in both, and answered prompts faster. One slow public site drove the variance. Peak sampled warm RSS was 481 and 478 MiB. A reserved page cuts a fresh visit from 47 to 17 ms and adds about 76 MiB. [Measurements](benchmarks.md). |
| 7. Tokens and omissions | A | MCP definitions use 386 tokens for compact discovery and 9,257 for the default 43 tools when the full definitions are serialized. Raw warm workflow output used 408 tokens against 84 for direct Playwright, which returns no fill receipt. Matching compact receipts used 180 each. Counts exclude inference, images, prompts and transport. |
| 8. Packaging and compatibility | A | A packed global install with an empty cache [completed its first navigation](../scripts/firstrun53.mjs) in 43 seconds, including a 103 MiB download, and then started in 0.7 seconds. The [adapter](../scripts/parity52.mjs) and [interface compatibility](../scripts/compat5.mjs) checks passed. Windows and headed first use were not run end to end. |

## Automatic browser installation

The first browser action from the CLI, a named session, the local SDK or stdio MCP installs the matching Chromium when it is missing, then continues with the original navigation. Nothing has reached a page at that point, so no browser action is repeated. Warm starts do not run the installer. Progress goes to stderr.

- Set `WEBPILOT_SKIP_BROWSER_INSTALL=1` to turn it off everywhere, or pass `autoInstall: false` to the SDK. `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` and npm's offline setting also turn it off.
- It never applies to `WP_CHROMIUM`, `executablePath`, Firefox, WebKit, HTTP MCP or the hosted service. These report what is missing and how to fix it.
- It never installs system packages or removes other browsers from the cache. On Linux, missing system libraries still need the operator.
- A failed download reports the manual command and is attempted again on the next navigation.

## Test evidence

The local three-engine run passed **979 tests** in 50 files, including 701 unit tests, plus two latency tests that ran three times on their own. Line coverage was **84.55%** overall, **89.71%** in core and **96.17%** in the backend. Coverage does not count code that runs inside the page or in the CLI subprocesses that test installation. All Rust checks, 21 native browser tests and 24 Python tests passed, with one Python test skipped. An earlier parallel run failed one Firefox test because its 1.5-second upload limit was too short under load. We removed that limit and the complete suite then passed twice.

```sh
npm run typecheck
npm run lint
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
