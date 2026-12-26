# Webpilot 5.3 release review

These are maintainer assessments for the configurations below. A+ means all checks for a named contract passed with direct evidence. A indicates a deployment or coverage limit. B means a measurable target remains unmet. These grades do not certify a production deployment or replace an independent security review.

| Review | Grade | Evidence and limits |
|---|---|---|
| 1. Dependencies and build | A | npm reported zero known advisories across full, production and benchmark trees and verified 169 signatures and 50 attestations. The package keeps its 82-file [allowlist](../../scripts/package.mjs) and has no install script. First use now downloads Chromium through the pinned Playwright installer. That download relies on HTTPS and Playwright's host, and Webpilot does not check a separate digest. |
| 2. Transport and isolation | A | The hosted service, HTTP MCP and durable worker never download a browser. [First-run tests](../../tests/e2e/firstrun53.test.ts) check this for HTTP MCP. The [5.2 boundary tests](../../tests/unit/isolation52.test.ts) still pass. Trusted Playwright callbacks can access the browser process, so untrusted code still needs infrastructure isolation. |
| 3. Sensitive data | A | Launch and install errors omit paths, mirror addresses and proxy credentials. Tests place a credential in the mirror URL and look for it in all output. Installer output is reduced to download percentages. Saved files are never overwritten, and duplicate matches are reported without the selector or page text. Operators still configure retention and disk quotas. |
| 4. Target identity and accuracy | A+ | All 368 public comparisons passed across clients and no form was submitted. During this work, 5.3 briefly reported some discarded uploads as verified. Fixtures now cover files cleared in a microtask, a zero-delay timer or a change handler. Three engines passed the [upload, prompt and destination checks](../../tests/e2e/engines53.test.ts). A page that discards a file later is outside this check. |
| 5. Concurrency and reliability | A+ | The [queued load test](../../scripts/load53.mjs) [verified 800/800 jobs](../sdk53-load.json) with 16 arrivals on eight slots. It refused all 800 discarded uploads, all 50 overflow jobs and all 50 cancelled jobs, and closed every context. Separate processes starting together shared one browser download. This covers one host and does not establish fleet capacity. |
| 6. Latency and resources | B | Uploads, reads, prompts and form fills improved on 5.2. Direct Playwright still delivered 22% and 11% more warm jobs per second in the two public runs, had lower p95 user latency in both, and answered prompts faster. One slow public site drove the variance. Peak sampled warm RSS was 481 and 478 MiB. A reserved page cuts a fresh visit from 47 to 17 ms and adds about 76 MiB. [Measurements](measurements53.md). |
| 7. Tokens and omissions | A | MCP definitions are unchanged from 5.2, at 386 tokens for compact discovery and 9,257 for the default 43 tools when the full definitions are serialized. Raw warm workflow output used 408 tokens against 84 for direct Playwright, which returns no fill receipt. Matching compact receipts used 180 each. Counts exclude inference, images, prompts and transport. |
| 8. Packaging and compatibility | A | A packed global install with an empty cache [completed its first navigation](../../scripts/firstrun53.mjs) in 43 seconds, including a 103 MiB download, and then started in 0.7 seconds. The [adapter](../../scripts/parity52.mjs) and [4.0 interface](../../scripts/compat5.mjs) checks passed. Windows and headed first use were not run end to end. |

## Automatic browser installation

The first browser action from the CLI, a named session, the local SDK or stdio MCP installs the matching Chromium when it is missing, then continues with the original navigation. Nothing has reached a page at that point, so no browser action is repeated. Warm starts do not run the installer. Progress goes to stderr.

- Set `WEBPILOT_SKIP_BROWSER_INSTALL=1` to turn it off everywhere, or pass `autoInstall: false` to the SDK. `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` and npm's offline setting also turn it off.
- It never applies to `WP_CHROMIUM`, `executablePath`, Firefox, WebKit, HTTP MCP or the hosted service. These report what is missing and how to fix it.
- It never installs system packages or removes other browsers from the cache. On Linux, missing system libraries still need the operator.
- A failed download reports the manual command and is attempted again on the next navigation.

## Test evidence

The local three-engine run passed **979 tests** in 50 files, including 701 unit tests, plus two latency tests that ran three times on their own. Line coverage was **84.55%** overall, **89.71%** in core and **96.17%** in the backend. The first two are lower than 5.2's 86.33% and 93.09%. Coverage does not count code that runs inside the page or in the CLI subprocesses that test installation. All Rust checks, 21 native browser tests and 24 Python tests passed, with one Python test skipped. An earlier parallel run failed one Firefox test because its 1.5-second upload limit was too short under load. We removed that limit and the complete suite then passed twice.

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

[Measurements and raw data](measurements53.md) · [5.2 measurements](measurements52.md) · [CI](../../.github/workflows/ci.yml)

---

# Webpilot 5.2 release review

These are maintainer assessments for the configurations below. A+ means all checks for a named contract passed with direct evidence. A indicates a deployment or coverage limit. B means a measurable target remains unmet. These grades do not certify a production deployment or replace an independent security review.

| Review | Grade | Evidence and limits |
|---|---|---|
| 1. Dependencies and build | A+ | npm reported zero known advisories across full, production and benchmark trees. Registry checks verified 169 signatures and 50 attestations. The 82-file npm package passed the [allowlist and export checks](../../scripts/package.mjs). Browser binaries and host packages need their own updates. |
| 2. Transport and isolation | A | [Boundary tests](../../tests/unit/isolation52.test.ts) reject all 16 additional operations on the tenant workflow API. No HTTP MCP evaluation or operator-selected upstream command is available through the workflow interface. Trusted Playwright callbacks can access the browser process. Untrusted code still needs infrastructure isolation. |
| 3. Sensitive data | A | [Recording controls](../../docs/recording52.md) restrict the directory, duration, retained bytes and count. Cleanup checks file identity and ownership. File, dialog and route operations enforce origins. Temporary data can exceed a retained-file limit. Operators must configure disk quotas, restrict privileged tools and review what gets recorded. |
| 4. Target identity and accuracy | A+ | All 276 scripted public-site comparisons passed across clients. Three engines passed file, picker, prompt, real loopback POST and download checks. Negative cases cover disabled triggers, stale and ambiguous targets, shadow trees, oversized files, wrong responses and caller mutation. Public drafts were never submitted. A verified edit cannot prove an external business transaction committed. |
| 5. Concurrency and reliability | A+ | The [eight-client test](../../scripts/load52.mjs) [verified 400/400 workflows](../sdk52-load.json) over 50 waves. All 400 contexts closed and all 50 excess requests were refused. Each workflow checked cookies, local storage, a mock, file, input, dialog, loopback POST, capture and download. This tests bounded concurrency on one host. It does not establish sustained fleet capacity. |
| 6. Latency and resources | B | Immediate form median / p95 was 9.20 / 15.58 ms. Warm queued p95 beat Playwright in both runs. Playwright led on navigation and all three default action medians. Peak sampled warm RSS reached 521 and 478 MiB. The local eight-client workload took 436 / 544 ms per workflow at 16.59 workflows/s including allocation and cleanup. [Phase investigation](performance52.md). |
| 7. Tokens and omissions | A | Compact MCP discovery used 370 tokens against 8,913 for the default 43 definitions. Raw warm workflow output used 408 tokens against 84 for direct Playwright, which returns no fill receipt. Matching compact receipts used 180 tokens each. Counts use o200k_base and exclude inference, images, prompts and transport. No universal cost reduction follows. |
| 8. Packaging and compatibility | A | Clean npm and Python distribution installs, NodeNext types, aliases, the runner fixture and all three engines passed locally. The [adapter check](../../scripts/parity52.mjs) matched SDK exports, 100 CLI commands, and 25 default or 45 expanded MCP definitions for each runtime. The [older interface check](../../scripts/compat5.mjs) covers existing Node exports, Python methods and standard and compact tool schemas. Windows and every tool invocation were outside this matrix. |

The local three-engine run passed **875 tests** across 44 files, including 653 unit tests. Line coverage was **86.33%** overall, **93.09%** in core and **96.17%** in the backend. All 24 Python tests passed with native integration enabled. The [visual runner](../../scripts/visual52.mjs) detected an intentional pixel difference and verified the diff attachment, video, trace, report and recovery.

Reproduce after installing the project and benchmark lockfiles and matching Playwright browsers.

```sh
npm run typecheck
npm run lint
WP_ALL_BROWSERS=1 npm run coverage
node scripts/visual52.mjs
node scripts/parity52.mjs
WAVES=50 node scripts/load52.mjs
npm run verify:package
npm run smoke
bash scripts/python-package.sh
```

The Python package script skips the optional native integration unless configured with the built engine and Chromium. See [CI](../../.github/workflows/ci.yml) for platform setup and the native environment variables.

[Capability matrix](../../docs/browser52.md) · [Measurements and raw data](measurements52.md) · [Earlier development measurements](benchmarks52.md)

---

# Webpilot 5.0 release review

These are maintainer grades for the tested configurations. A+ means the checks for that contract passed with direct evidence, A indicates a remaining coverage or deployment constraint, and B indicates a missed operational target. A grade does not certify a hosted service.

| Review | Grade | Evidence and remaining risk |
|---|---|---|
| 1. Dependencies and build | A+ | Production, development and benchmark npm audits reported zero advisories. npm verified 169 signatures and 50 attestations. Locked Rust builds passed rustfmt and Clippy with warnings denied. Trivy found no high or critical matches in Cargo.lock or the rebuilt arm64 service image. |
| 2. Transport and isolation | A | Tests cover private pipes, unsafe socket paths, input limits, a non-root service and loss of the egress gateway. Run the network checks on every deployment. Contexts on one host still share a browser process. |
| 3. Sensitive data | A | Restart tests restore encrypted, account-bound checkpoints. Wrong origins, mismatched accounts and revoked leases are rejected. Compose reads tenant credentials from a mounted secret. Private local pipes carry plaintext and the operator remains responsible for keys and retention. |
| 4. Target identity and accuracy | A+ | All 108 public jobs passed, including 54 unsubmitted drafts. Tests reject ambiguous or disabled fields, changed identity markers, navigation, replacement and delayed resets. Saved sessions require an application-authorized account and a trusted page marker. |
| 5. Concurrency and reliability | A+ | The paired full-profile and cookie fixtures passed 520 and 360 jobs respectively. They exercise rotating credentials, independent identities and browser restarts. Additional tests cover saturation, cancellation, expired work and uncertain writes. Recheck capacity under sustained production load. |
| 6. Latency and resources | B+ | Both isolated Rust workloads met the five burst goals. A fresh macOS command took 5.83 ms against a 5 ms goal. Playwright compatibility profiles peaked at 531 MiB. The Rust public-site p95 and throughput regressed against 4.0. See the [results under load](benchmarks5.md). |
| 7. Tokens and omissions | A | Each client returned 240 compact output tokens for 32 warm public jobs. Tests cover UTF-8 limits, clipping and rejection of truncated expected text. Compact receipts omit field detail. Model inputs and inference were outside the test. |
| 8. Packaging and compatibility | A | [Compatibility checks](../../scripts/compat5.mjs) cover 4.0 Node exports, the Python client and both MCP tool lists and schemas. Tests exercise the SDK, both aliases, MCP and the installed host wheel. The optional native build targets macOS and glibc Linux. Windows remains unverified. |

The local Node suite passed **656 tests** with 85.86% line coverage overall and 96.17% in the backend. Vitest covers 62.93% of the Node native adapter. Separate runs passed 19 Rust tests, 21 native Chromium and MCP tests and 24 installed Python tests. The [workflow](../../.github/workflows/ci.yml) checks offline reports, browser restarts and package contents.

## Service image

The previous image had 104 high and one critical OS matches. The service now uses a digest-pinned Ubuntu 26.04 base. Trivy 0.76.2 with the December 25, 2026 database reported **zero high or critical matches** for the rebuilt Linux arm64 image, covering 149 Ubuntu packages and the detected Node dependencies. The scan includes unfixed findings. This result is specific to the image, architecture and database. It cannot rule out unknown vulnerabilities. Repeat the [isolation checks](../../deploy/check.sh) and scan the exact deployment image before rollout.

[Native deployment boundaries](../../docs/native5.md#deployment-boundaries) · [Security policy](../../SECURITY.md) · [Benchmark details](benchmarks5.md)

---

# Webpilot 4.0 candidate review

The local Node 22 suite passed 609 tests, including 439 unit tests. The installed Python wheel passed ten additional tests. Line coverage reached 87.42% overall and 97.35% in the backend. The backend has separate CI thresholds for lines, statements, functions and branches. The [benchmark report](benchmarks4.md) contains the raw observations, earlier regressions and reproduction commands.

These grades reflect maintainer checks on the candidate. A means strong evidence for the tested contract. B means a material deployment or validation gap. The grades do not certify a production service. Re-evaluate isolation, retention, performance and recovery on the infrastructure that will run the jobs.

| Review | Grade | What passed and what remains |
|---|---|---|
| 1. Dependencies and build | B | Full, production and benchmark npm audits reported zero findings. npm verified 169 registry signatures and 50 attestations. The package check verifies 53 archive entries. The Linux image has outstanding OS advisories detailed below. |
| 2. Transport and isolation | B+ | The [isolated service check](../../deploy/check.sh) passed, including gateway loss. Tests cover fixed account credentials, cross-account denial, request limits and cancellation on the loopback jobs API. The new trusted worker needs its own network controls. Browserbase lifecycle tests use mocks. |
| 3. Sensitive data | A− | Local payloads, results and browser state use authenticated encryption with separate key derivation for request matching. Tests cover restart, wrong keys, state scoping and revocation. Routing metadata remains visible. Operators own key rotation, remote deletion and backup retention. |
| 4. Target identity and accuracy | A | All 60 public jobs passed independent DOM checks. Synthetic login tests check cookies, local storage, IndexedDB and wrong, stale or revoked accounts before edits. Actual identity providers can require reauthentication. Public tasks never submitted a transaction. |
| 5. Concurrency and reliability | A− | Four processes shared 80 jobs across ten accounts. Both versions passed all 480 paired jobs combined. A separate 160-job run passed. Tests exercise lease loss, abort, restart and uncertain writes. External side effects require reconciliation. SQLite coordinates one host. |
| 6. Latency and resources | B+ | In local warm bursts, first-result median fell from 365 to 245 ms and per-user p95 from 1,486 to 1,365 ms. Public warm first-result latency was effectively tied with default 3.1 including setup. All four finished 64 ms later at the median. Samples are small and RSS is approximate. |
| 7. Tokens and omissions | A | The compact view reports clipping and requires specified text. Only fully verified field receipts can be summarized. Warm public responses used 272 tokens for tuned 3.1 and 4.0, or 120 with optional summaries. Counts omit provider framing, inference and input tokens. |
| 8. Packaging and compatibility | A− | TypeScript, CLI, installed npm consumer, backend export, Python client and local Chromium workflows passed. Node SQLite emits an experimental warning on Node 22.17. The local queue needs a persistent key and disk. No Windows or hosted provider certification. |

## Container findings

Trivy 0.76.2 on Linux arm64 with the December 25, 2026 database reported 104 high and one critical Debian package matches across 49 advisory IDs. It reported zero Node package matches at these severities. No fixed version was listed for those OS matches. The critical match was [libxml2, CVE-2026-6653](https://security-tracker.debian.org/tracker/CVE-2026-6653). Package detection does not establish runtime reachability. Review the base image, apply vendor updates and [rescan](../../deploy/README.md) before deploying. Passing CI does not clear this finding.

[Backend guide](../../docs/backend.md) · [Benchmark methodology](benchmarks4.md) · [Security policy](../../SECURITY.md)

---

# Webpilot 3.1.0 engineering review

The [release-branch CI run](https://github.com/luckysolanki902/webpilot/actions/runs/51836550005) passed all ten checks. Its full suite ran 494 tests, including 340 unit tests. The installed Python wheel passed five additional tests. Line coverage was 82.79% overall, 91.81% in core and 97.22% in the form driver. The [public benchmark](native.md) passed all 192 attempts.

These are maintainer grades. A+ means the checks below passed with reproducible results and no known material gap for that specific contract. A indicates strong evidence with an important limit. B indicates a gap that affects deployment or the performance target. The grades cover this release on the configurations tested. A hosted service still needs review on its actual infrastructure.

| Review | Grade | Evidence and remaining risks |
|---|---|---|
| 1. Dependencies and build | B+ | Zero findings from npm audit in production, development and benchmark dependency trees. Verified 169 registry signatures and 50 attestations. CI checks the locked npm origins, SHA-512 integrity, install hooks, entry points and 37-file tarball. The initial runtime scan flagged bundled npm tools and Debian libraries. The new runtime removes package managers and uses a pinned Node 24 Debian 13 base. OS and browser updates remain a deployment gate. See [scan instructions](../../deploy/README.md). |
| 2. Transport and isolation | A | The live [Compose check](../../deploy/check.sh) verified non-root execution, read-only mounts, a networkless worker, sandboxed Chromium, denied hosts and ports, no credential in the gateway, matching host policy and fail-closed behavior on gateway loss. REST and WebSocket tests exercise authentication, job limits and cancellation. Host egress rules, VM boundaries and production failover remain operator responsibilities. |
| 3. Sensitive data | A | Tests verify that the driver keeps field values out of receipts, command history and metrics. Configuration parse errors omit credentials. Model tools sanitize control characters and withhold exceptions. The destination receives entered text and extracted page content may contain secrets. No independent privacy assessment. |
| 4. Target identity and accuracy | A+ | Exact locators, ambiguous names, frame and shadow fallbacks, record moves, focus diversion, hidden and disabled controls, cancelable edits, busy states, delayed resets and native validity have regression tests. A separate in-page check after 100 ms verified field values and navigation destinations for all four clients. This covers the sampled DOM state. Confirm business transactions independently. |
| 5. Concurrency and reliability | A | A disconnected browser can be replaced without invalidating leases on other processes. Load tests verify isolation, overload rejection, event order, invalid partial writes, timeouts and cleanup. The process comparison verified 7,680 edits. Tests use one host with closed-loop jobs. There is no cross-host recovery or transaction rollback. |
| 6. Latency and resources | A | The public form action p95 was 18.792 ms. With eight workers, synchronous p95 was 9.62 ms for repeated edits and 20.64 ms in mixed load. Eight simultaneous first edits reached 29.58 ms. Trusted mixed load reached 52.02 ms. The four-process mixed test exceeded 25 ms and Playwright had a lower navigation p95. The 4.398 ms median navigation lead is within observed variation. Reported tree RSS can miss peaks. No service-level guarantee. |
| 7. Tokens and omissions | A+ | Tested serialized OpenAI and Claude tool result budgets, escape sequences, Unicode, truncated output, long input bounds and invalid correlation IDs. Compact MCP discovery measured 320 o200k_base tokens versus 6,751 for all 31 definitions. These are text bounds and estimates. Provider framing, image tokens and reasoning cost are outside the measurement. |
| 8. Packaging and compatibility | A+ | Tested Node 22 and 24 on Linux, macOS arm64, TypeScript consumers, both CLI names, SDK exports, stdio MCP, React, the installed Python client, strict archive metadata and live REST and WebSocket integration. Chromium is required. The Python package depends on the local service. No native Windows or alternative engine claim. |

### Post-release checks

[Main CI](https://github.com/luckysolanki902/webpilot/actions/runs/51836897891) passed. Fresh installs from [npm](https://www.npmjs.com/package/webpilot-cli/v/3.1.0) and [PyPI](https://pypi.org/project/webpilot-cli-client/3.1.0/) ran a live workflow together. The original Python example selected a missing h1 on example.org. The [corrected example](../../python/README.md) reads the first body line. The command returned UNCONFIRMED for the missing heading and completed when tested with the body selector.

Trivy 0.76.2 on Linux arm64 reported 171 high or critical package matches on the original Debian 12 build, including 37 matches in npm's own tools. The Debian 13 runtime build reported 105 OS matches across 49 advisory IDs, one critical, and zero Node package matches at these severities. Trivy listed no fixed versions for that release. Debian lists the installed version of [libxml2 as affected by CVE-2026-6653](https://security-tracker.debian.org/tracker/CVE-2026-6653). These are package matches. The scan did not establish whether the affected code is reachable through Webpilot. Rescan before deploying.

[Reproduce benchmarks](native.md) · [Worker boundary](../../deploy/README.md) · [Security policy](../../SECURITY.md) · [Application guide](../../docs/apps.md)

---

# Webpilot 3.0 release reviews

**Overall B+ for controlled backend applications.** Reviewed on December 25, 2026. These are project engineering checks. A indicates strong repeatable evidence in scope, B indicates useful controls with residual gaps, and C indicates a substantial release blocker. No third-party review or certification is implied.

| Review | Grade | Evidence | Residual risk |
|---|---|---|---|
| 1. Dependencies and build | A− | npm audit on full, runtime-only and benchmark lockfiles returned zero known vulnerabilities. Fixed package paths and 35-file tarball check. | Docker base tag can change. Image CVEs and provenance need a release gate. |
| 2. Transport and isolation | A− | Reviewed per-tenant browser allocation, fresh contexts, loopback authentication, HTTPS host policy, DNS classification and numeric connections. REST/WS negative cases, manual HTTPS success and sandboxed container smoke passed. | The [isolated stack](../../deploy/README.md) passed the permitted live read, denied direct networking, rejected a foreign token and denied an unlisted tunnel. Shared kernel, gateway and host firewall remain in scope for deployment review. |
| 3. Sensitive data | B | Tool handlers reject unknown keys and mask errors. Service error codes omit page text. Browser child environment is restricted in service mode. SDK telemetry records operation, outcome and duration. | Authorized outputs, screenshots and model inputs may expose data. Caller must sanitize, redact and protect credentials. |
| 4. Target identity | A− | Existing stale-reference, replacement, duplicate and ambiguous-target tests plus explicit field and expected-state checks in the SDK and workload. | UI confirmation cannot guarantee a business transaction. |
| 5. Concurrency and reliability | A− | 2,900 verified jobs across candidate builds, 675 overflow refusals, relaunch after disconnection, cleanup on exceptions, aborted work, queue bounds and local storage isolation. Reviewed deadline cancellation and response limits. | Short load duration. No cross-host scheduling, durable jobs, rollback or process-failure recovery guarantees. |
| 6. Latency and resources | B+ | Recorded per-stage times and both default and direct workflows. Endurance p95 was 1,699 ms under concurrent load. | No process-tree memory soak, capacity SLO or reliable cold-start distribution. |
| 7. Token use and omissions | B | Audited bounded tool output, stale response handling, budget/omission regressions and both model SDK loops with simulated replies. | No paid model calls, end-to-end token billing or model accuracy claims. Character caps differ from token limits. |
| 8. Packaging and compatibility | A− | Local suite passed 337 tests with 80.18% line coverage, 95.65% SDK and 81.11% service. Tested packed ESM import, both CLI names, typed SDK consumers, React hook, Python HTTP client and Docker. | No PyPI release, native Windows validation or full consumer framework matrix. |

[Native and load results](native.md) · [Service deployment](../../docs/apps.md) · [Security policy](../../SECURITY.md)

Before handling mutually untrusted users, run a longer soak with Chromium RSS and crash recovery, validate production firewall rules, enforce customer quotas and secret rotation, exercise the authorized model configuration and commission independent security review.

---

# Webpilot 2.2 engineering reviews

**Overall B for trusted Chromium workflows.** These are author assessments based on code inspection, automated tests, and recorded public runs. A means strong repeatable controls within scope. B indicates useful controls with material gaps. C signals a major unresolved gap. Plus and minus reflect the strength of evidence. No external certification is implied.

| Area | Grade | Evidence and residual risk |
|---|---|---|
| 1. Dependencies and build | A− | Reviewed the pinned pngjs decoder and type dependency in the lockfile. Runtime, full and benchmark npm audits returned zero known findings. Only browser-generated PNGs enter the decoder. No independent release provenance verification. |
| 2. Transport and isolation | B+ | Loopback auth and client isolation tests retained. Tested targeted cancellation, duplicate IDs, a blocked output writer and queue limits. An isolated read may bypass the page queue. GETs can have effects and can reach host-accessible resources. |
| 3. Sensitive data | B− | Semantic baseline and diff tests omit input values. Progress exposes step number, operation and status. Visual capture is opt-in and retains the latest baseline per observed tab. Screenshots, exposed text, overlays and stdout can contain sensitive information. No universal image redaction. |
| 4. Target identity | B+ | Tests cover old cursors, tab changes, navigation, moving surfaces, ambiguous regions, same-pixel replacements, stale refs and duplicate fields. A weak map tracks DOM identity. Offscreen regions are refused. Changes between checks and invisible business identity remain risks. |
| 5. Concurrency and reliability | B+ | Verified observation during writes, simultaneous validation, read progress during a wait, queue recovery, duplicate requests, failure and abort behavior. All 150 scripted client attempts passed on six public sites. No transaction rollback. Transient states can be missed and the sample cannot establish a production success rate. |
| 6. Latency and resource use | B− | Paired idle reads were about 5.9× faster. Changed reads were close. Existing navigation and form medians were slightly slower than 2.1. The longest 2.2 navigation took 14.76 seconds. Visual mode has a four-million-pixel viewport ceiling, interval backoff and per-frame output backpressure. No long-duration memory gate. |
| 7. Token use and omissions | B+ | Tested text budgets, removal and repeated-line handling, order changes, idle output and compact discovery. 320 compact versus 6,701 standard schema tokens. Text snapshots can omit details. Cursor metadata cost an extra token on the observed fixture. No image cost or model billing measured. |
| 8. Packaging and compatibility | B+ | Typecheck, 13-file npm allowlist, installed tarball smoke checks, both CLI names, HTTP, stdio and real Chromium coverage. Node 22 and 24 Linux matrix. Desktop automation, Firefox, WebKit and native Windows sessions remain outside scope. |

[Live results, reproduction and limitations](https://github.com/luckysolanki902/webpilot/blob/c7a7009bca9cdbdfd47af1fa7f1e110282048ccf/docs/live.md) · [Public navigation](../navigation22.json) · [Forms](../forms22.json) · [Observer trials](../observe22.json)

---

# Webpilot 2.1 engineering reviews

## 2.1 assessment

**Overall B for trusted Chromium tasks.** Author review of the changed code, CI logs, public comparisons and local regression cases. Grades use the rubric below. This is a review of controls and evidence, without independent certification or an external penetration test.

| Area | Grade | What was checked | Remaining exposure |
|---|---|---|---|
| 1. Dependency and build supply chain | A− | No new runtime dependencies. npm audits for full, production and benchmark dependency trees each reported zero known findings. Actions remain commit-pinned with read-only permissions. | Future advisories and release provenance. |
| 2. Transport and isolation | B+ | HTTP authorization and per-client browser tests retained. Parallel pages use separate contexts with scripts and service workers disabled. Cookie isolation, cancellation, concurrency bounds and first-match cleanup tested. WebMCP defaults off and requires an exact allowed origin. | Browser network access, redirects, effects from GET handlers and tools on approved origins. The global session queue serializes independent plans. |
| 3. Sensitive data | B | Field reports contain ordered statuses and counts. Failure and history tests check for value leakage. Live rows store metrics only. Search snippets start at the match and enforce per-item budgets. | Untrusted visible text, subsequent snapshot output, WebMCP schemas, screenshots and saved plans may expose private content. |
| 4. Targeting accuracy | B | Pinned handles, duplicate aliases, different form owners, stale refs, connected record-key changes, relabeled inputs, out-of-bounds gestures and obstructed paths tested. Final fields are read back. | UI movement between checks, invisible business identity and app-specific canvas interpretation. |
| 5. Reliability and concurrency | B+ | Tested a form whose first validation cannot finish until the second field changes. Also tested prerequisite resets, disappearing state, missing receipts, partial recovery, cancellation, stale drags, multi-touch, pixel checks and WebMCP registration. All 72 scored live tasks passed. | An observed receipt can precede a later rollback. A stopped plan may already have issued irreversible requests. |
| 6. Latency and resources | B | Three CI timing repetitions on every PR. The first 2.1 CI run recorded 66–67 ms p50 and 68–72 ms p95 for the local heading fixture. Four paired live read rounds gave a 2.60× median ratio. No more than four workers per read plan. | High, varying local host load. Agent Browser and Playwright MCP both had lower form medians. No sustained soak or process-wide memory ceiling. |
| 7. Token use and information loss | A− | Compact discovery measured 312 o200k_base tokens under the 600 gate. Webpilot medians were 54 response tokens for navigation and 170.5 for forms. Normalization and non-ASCII snippet boundaries tested. | Tool envelopes, schemas, requests and model billing are separate. Cropped results can miss context. |
| 8. Packaging and compatibility | B+ | Typecheck, formatting, unit and Chromium jobs on Node 22 and 24. Package manifest allowlist now covers 11 files. Assurance packs, installs and invokes both names in isolation. | Linux CI and Chromium only. Experimental APIs and site support vary. No authenticated Canva tenant or other production editor was tested. |

See the [2.1 guide and raw trial links](https://github.com/luckysolanki902/webpilot/blob/c7a7009bca9cdbdfd47af1fa7f1e110282048ccf/docs/multitasking.md). CI enforces the earlier thresholds with the planner included. Browser callbacks run outside Node instrumentation. Pure hit-test and text-matching checks also run directly under Vitest.

---

# Historical Webpilot 2.0 review record

25 December 2026 · Base 60c963d · Author review and automated tests

The eight reviews below cover separate failure modes. These are engineering checks, not independent third-party certification. Each entry records the original concern, mitigation, verification and remaining exposure.

## Graded review of the PR

**Overall B for trusted local Chromium use.** A means the main scenarios have repeatable controls and limited residual risk within scope. B means meaningful tests with material gaps. C means a major unresolved limitation. Plus and minus indicate the strength of the evidence within each grade. These are author judgments, with no numerical weighting. The grades cover the reviewed version only.

| Area | Grade | Evidence and remaining risk |
|---|---|---|
| 1. Supply chain | A− | Zero known npm findings across runtime, development and benchmark checks. No release provenance check. |
| 2. Isolation | B+ | Unauthorized requests and cross-session separation tested. A trusted browser still has host network reach. |
| 3. Sensitive data | B− | Secret fields and history covered. Page labels, screenshots and extracts may expose secrets. |
| 4. Reference identity | B | Changed keys went from 10 wrong clicks to 10 refusals. Unkeyed records and changes between check and click remain possible. |
| 5. Action reliability | B | Premature success fell from 10 to zero in the 250 ms rollback case. Later rollbacks and non-atomic workflows remain possible. |
| 6. Latency and resources | B− | Repeated local latency gates. Public tail reached 23.3 s. No sustained memory or large-page load gate. |
| 7. Token budgets | A− | Exact multilingual view tests and compact schema ceiling. No guarantee that a trimmed view includes the decisive fact. |
| 8. Packaging and compatibility | B+ | Tarball allowlist and clean install with both commands. Only Linux is in CI. |

## Test quality

- **CI B+**. Seven jobs cover Node 22 and 24 on Linux, package checks, audits, browser tests, three latency runs and the assurance job. The assurance job runs the full suite with coverage and installs the packed release in a temporary folder. Neither public sites nor the comparative harness gate merges.
- **Unit B+**. 87 Vitest cases including parameterized inputs. Local combined coverage reached 94.23% of parser lines. The test count includes simple invalid input variants.
- **E2E B**. 25 tests including the latency fixture, real Chromium, CLI subprocesses and both MCP transports. Local fixtures give repeatable outcomes. There is no real account workflow or extended soak run.
- **Coverage B−**. Combined local V8 results reached 69.22% lines, 68.47% branches, 68.23% statements and 64.17% functions. Core lines reached 83.70%. Child process execution is outside the V8 report. Entry point line coverage is zero and session coverage is 3.5%. Global minimums are 65% lines and 62% for the other measures. Core minimums are 80% except functions at 75%.

Reproduce with npm ci, npm run build, npx playwright install chromium --only-shell, npm run coverage and npm run smoke. See [outcome evidence and feature inventory](https://github.com/luckysolanki902/webpilot/blob/c7a7009bca9cdbdfd47af1fa7f1e110282048ccf/docs/parity.md) for the separate 600 observations. The published live navigation samples predate the record guard. Scanning keyed elements on every read adds work, and plain text action expectations now require an additional 300 ms of observed stability by default. Local latency gates use heading conditions.

## 1. Dependency and build supply chain

The base npm audit reported 19 affected dependency entries (5 critical, 9 high, 4 moderate and 1 low). These counts include tooling and transitive dependencies. Updated Playwright, MCP SDK, Vitest and related lockfile entries, removed unused runtime dependencies and replaced the tsup pipeline with TypeScript. Rechecked npm audit on the main and isolated benchmark lockfiles. Both reported zero known findings locally. The PR workflow installs with lifecycle scripts disabled, uses commit-pinned actions, disables checkout credential persistence and grants read-only repository permission. New advisories can change this result.

## 2. Local transport and browser isolation

The earlier HTTP handler reused a browser across requests. HTTP now binds to loopback with bearer authentication and a per-session engine. Unknown sessions, unauthorized clients and browser-origin requests are rejected. Initialization is bounded, sessions expire, and named CLI sockets use a private owner-checked directory. The transport tests exercise two HTTP clients, independent tabs, auth failures and an actual daemon. Any authorized client can still navigate to resources reachable by the host. Use only trusted clients and networks.

## 3. Sensitive data and output handling

Playwright accessibility JSON can include actual field contents. Snapshot projection omits field values and children, summaries retain only operation names and measurements, and agent transports exclude eval and source. Tests cover password and edited field values, control characters, URL credentials and history. Screenshots, page-provided labels, downloaded content, explicit extracts and visible results may contain private data. Optional local model ranking sends candidate labels to a local service only when requested. The model endpoint was mocked in tests.

## 4. Reference identity and targeting

Numeric positions and duplicate names could point to the wrong control. The engine scopes Playwright refs by page and document, retains role, name and contextual identity, and targets via strict locators. It rejects stale refs by default. Recovery is opt-in and requires an expected result and a single equivalent non-link. E2E covers row reorder, same-label replacement, frames, duplicate targets, history navigation and separate tabs. Equivalent labels cannot prove business identity. Avoid recovery on irreversible actions.

## 5. Action reliability and concurrency

Fixed sleeps could return early and timeout fallbacks could dispatch another click. The new engine serializes requests, validates the workflow first, checks preexisting success conditions, and stops on ambiguous outcomes. Tests exercise delayed updates, batch stop, a server-side action count, cancellation and queued work. A cancelled operation may already have reached the application. No transaction rollback or automatic retry is promised.

## 6. Latency and resource use

The navigation path no longer always waits for network idle. Outcome checks replace unconditional action sleeps. Repeated focused output can reuse the last projection after a live state check. Local tests enforce latency ceilings and exercise cache invalidation. Public samples include outliers and first visits. Full tree reads remain a cost on large pages. The exact tokenizer also has a startup cost. See [timings](https://github.com/luckysolanki902/webpilot/blob/c7a7009bca9cdbdfd47af1fa7f1e110282048ccf/docs/benchmarks.md).

## 7. Token budgets and information loss

Unbounded snapshots after each interaction duplicated unchanged information. View budgets now use a real tokenizer, retain urgent rows preferentially and expose omitted counts. Unit cases include multilingual text, surrogate pairs, long lines, special tokenizer strings, state changes and duplicate controls. A small budget can still omit needed evidence. Expand a view or request a specific condition when the answer matters. History and protocol metadata are separate from view budgets.

## 8. Packaging, compatibility and test coverage

The release check allowlists the ten expected package files, checks the executable header and excludes local fixtures, paths and benchmark artifacts. Unit contracts, CLI process tests, MCP transport tests, local Chromium, and repeated timing tests run independently of live websites. The build requires Node 22.13+ and the new CLI contract is documented in the README. The CI matrix covers Linux Node 22 and 24. Windows named sessions, a live local ranking model and other browser engines remain outside this matrix. Nothing in CI publishes a package or deploys a service.
