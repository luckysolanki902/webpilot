# Reproduce the browser benchmarks

The [public results](../docs/benchmarks.md) separate direct Node library calls, agent workflows and concurrent jobs. Compare like workloads on a common browser build. Keep successful and failed attempts together.

## How to audit a result

Use Node 22.13+ or 24. From the repository root, install the locked dependencies and check the recorded samples without visiting the benchmark sites.

```sh
npm ci --ignore-scripts
npm ci --prefix bench --ignore-scripts
npm run build
node bench/verify54.mjs
```

- [First fill](sdk54-first.json) and [default stability](sdk54-default.json) use a new Node process and Chromium browser for every visit. The delayed field check runs separately from the timed SDK call.
- [Library trials](sdk54-libraries.json) cover warm form edits and navigation with Webpilot, Playwright and Puppeteer. The independent DOM check runs 100 ms after the timer stops.
- [Agent trials](sdk54-agent.json) cover opening, inspecting, filling and checking drafts through Webpilot MCP and Agent Browser. The timer includes tool calls. Reply tokens measure returned text only.
- [Queued run 1](sdk54-public.json) and [run 2](sdk54-repeat.json) cover four arrivals sharing two browser slots. Use both runs to inspect variability in throughput, memory and user latency.

The [recorded decision](sdk54-gate.json) retains all 283 performance checks, including 173 misses. Webpilot 5.4.0 shipped with a maintainer exception to the speed targets. The evidence check verifies that the result can be reproduced from the original attempts. It does not certify a performance win.

The raw SDK files retain internal release controls for regression checks. The [technical archive](history/) preserves the original reports, [audit findings](history/audits.md) and [earlier reproduction procedures](history/reproduction.md).

## Run on your machine

Use a clean profile without saved credentials. The [reproduction guide](../docs/benchmarks.md#reproduce) describes browser versions, setup and commands. Write new results under `bench/runs/` and leave the checked-in samples unchanged. Use synthetic values on public test pages and stop before submission.

## CLI and MCP clients

See the [agent workflow and implementation](../docs/benchmarks.md#agent-browser-and-webpilot-mcp) for the test conditions. The [adapter](forms.mjs) discovers fields from the browser observation and reads values back separately. Recheck all attempts before comparing latency and reply sizes.

## Contribute a counterexample

Use the [replication form](https://github.com/luckysolanki902/webpilot/issues/new?template=benchmark.yml). Include the untouched JSON files and generated table, even when another tool wins. Share a public workflow run if possible. Omit credentials, raw page contents, logs containing private data and local paths. Flag affiliation and adapter changes. To propose a faster client configuration, report both configurations on the same machine.

The project ran the checked-in samples. Independent results belong in separate linked records with the operator, revision and environment disclosed. Never pool runs across machines or silently replace earlier results.

## Release checks

Run the checks from a clean commit after installing both lockfiles as above. Use a quiet machine with Chromium sandbox support and network access to the public demo sites. The runner saves separate files for fresh processes, warm sessions, queued jobs, browser actions, agent workflows and local controls. It preserves failed trials and rejects a nonempty results directory.

```sh
export PLAYWRIGHT_BROWSERS_PATH="$(mktemp -d)"
npx --no-install playwright install chromium --only-shell
export WP_CHROMIUM="$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f -name 'chrome-headless-shell' -print -quit)"
mkdir -p bench/runs
export WEBPILOT52="$(mktemp -d "$PWD/bench/runs/baseline.XXXXXX")"
npm pack webpilot-cli@5.2.0 --ignore-scripts --pack-destination "$WEBPILOT52"
tar -xzf "$WEBPILOT52/webpilot-cli-5.2.0.tgz" -C "$WEBPILOT52" --strip-components=1
ln -s "$PWD/node_modules" "$WEBPILOT52/node_modules"
export WP_REPORT_DIR="$(mktemp -d "$PWD/bench/runs/gate.XXXXXX")"
npm run bench:sdk54
npm run verify:release54
```

The first-fill budget covers the call from dispatch to verified receipt on an open form with immediate readback. A second run keeps the default 100 ms stability check. Both use fresh processes and a further independent readback after 100 ms. The runner also times browser setup, navigation and the complete workflow. A missed budget, a tied or slower required comparison, invalid evidence or a failed verification blocks the release. Neither command publishes anything.
