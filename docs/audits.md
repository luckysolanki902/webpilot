# Webpilot 3.1 engineering review

All 423 local tests passed. Line coverage was 81.71% overall, 91.26% in core and 96.17% in the native form driver. All 984 local load jobs matched their expected outcomes.

The review covers the opt-in Chromium text driver, its Playwright fallback, Node SDK, CLI, MCP tools, load harness and release packaging. It uses code review, tests and measurements from this branch. Grades describe project evidence. They do not certify a deployment or replace an independent security assessment.

| Review | Grade | What we checked | Remaining limits |
|---|---|---|---|
| 1. Dependencies and build | A− | No known vulnerabilities reported by npm audit for the project, production dependencies or benchmark lockfile. Added only a benchmark alias for the published 3.0.0 baseline. Reviewed the 37-file tarball allowlist. | Container base tag can change. Package scans do not cover all OS libraries. |
| 2. Transport and isolation | A− | Checked REST and WebSocket authorization, negative host policies, session separation and the local Compose isolation test in CI. The CDP session is scoped to a single tab and its program is invalidated by main-frame navigation. No remote debugging port is published. | Shared hosts still need firewall policy, operator controls and production isolation testing. |
| 3. Sensitive data | B+ | Reviewed the driver’s argument passing, isolated execution world, object-group cleanup and receipts that omit field values. SDK, history and stdio tests check for accidental echo. Trace output records method names and times. | The page receives field values. Logging commands, raw browser traffic or page output can disclose them. No independent privacy audit. |
| 4. Target identity and accuracy | A | Tested record moves, duplicate names, disabled and hidden fields, replacement, focus diversion, invalidation, unexpected input, multiline event parity, delayed reset, prevented insertion and explicit pending validation. The [independent live checks](native.md) verify destinations and field state again after 100 ms. | Small public demo set. A correct DOM value does not establish a committed transaction. Unsignaled changes can happen after the observation period. |
| 5. Concurrency and reliability | A− | Verified ordered same-tab edits, abort cleanup, deadline watchdog, pool overflow rejection, missing-target and invalid-field failures, cookie and storage checks, and independent event logs in the [mixed load workload](../scripts/load31.mjs). | Single-host, closed-loop load. No durable scheduling or guarantees for hostile pages. A failed command can leave partial edits. |
| 6. Latency and resources | A− | Measured opening, action and end-to-end times separately with a pinned baseline. CI enforces a sub-25 ms median on 41 three-field edits with independent readback. [Load results](../bench/load31.json) include sampled process-tree RSS. | The target covers warmed, synchronous actions. The four-worker median exceeded 25 ms. RSS samples can count shared pages twice. |
| 7. Tokens and omissions | B+ | Measured 320 o200k_base tokens for two compact MCP definitions and 6,751 for the full 31. A three-field success receipt grows from 23 to 28 tokens with the explicit path. Checked token budgets, omissions and error receipts. | Text and schema estimates exclude provider framing, model reasoning and billable retries. |
| 8. Packaging and compatibility | A− | Tested Node ESM, strict TypeScript consumers, both CLI aliases, SDK, stdio MCP, typed helper, React integration and the Python service client. The existing default planner is unchanged for callers omitting fast mode. | Chromium-specific driver. No claim of native Windows, WebKit or Firefox parity. This branch is not a published npm release. |

[Reproduce the benchmarks](native.md) · [Service boundary](../deploy/README.md) · [Security policy](../SECURITY.md)

---

# Webpilot 3.0 release reviews

**Overall B+ for controlled backend applications.** Reviewed on December 25, 2026. These are project engineering checks. A indicates strong repeatable evidence in scope, B indicates useful controls with residual gaps, and C indicates a substantial release blocker. No third-party review or certification is implied.

| Review | Grade | Evidence | Residual risk |
|---|---|---|---|
| 1. Dependencies and build | A− | npm audit on full, runtime-only and benchmark lockfiles returned zero known vulnerabilities. Fixed package paths and 35-file tarball check. | Docker base tag can change. Image CVEs and provenance need a release gate. |
| 2. Transport and isolation | A− | Reviewed per-tenant browser allocation, fresh contexts, loopback authentication, HTTPS host policy, DNS classification and numeric connections. REST/WS negative cases, manual HTTPS success and sandboxed container smoke passed. | The [isolated stack](../deploy/README.md) passed the permitted live read, denied direct networking, rejected a foreign token and denied an unlisted tunnel. Shared kernel, gateway and host firewall remain in scope for deployment review. |
| 3. Sensitive data | B | Tool handlers reject unknown keys and mask errors. Service error codes omit page text. Browser child environment is restricted in service mode. SDK telemetry records operation, outcome and duration. | Authorized outputs, screenshots and model inputs may expose data. Caller must sanitize, redact and protect credentials. |
| 4. Target identity | A− | Existing stale-reference, replacement, duplicate and ambiguous-target tests plus explicit field and expected-state checks in the SDK and workload. | UI confirmation cannot guarantee a business transaction. |
| 5. Concurrency and reliability | A− | 2,900 verified jobs across candidate builds, 675 overflow refusals, relaunch after disconnection, cleanup on exceptions, aborted work, queue bounds and local storage isolation. Reviewed deadline cancellation and response limits. | Short load duration. No cross-host scheduling, durable jobs, rollback or process-failure recovery guarantees. |
| 6. Latency and resources | B+ | Recorded per-stage times and both default and direct workflows. Endurance p95 was 1,699 ms under concurrent load. | No process-tree memory soak, capacity SLO or reliable cold-start distribution. |
| 7. Token use and omissions | B | Audited bounded tool output, stale response handling, budget/omission regressions and both model SDK loops with simulated replies. | No paid model calls, end-to-end token billing or model accuracy claims. Character caps differ from token limits. |
| 8. Packaging and compatibility | A− | Local suite passed 337 tests with 80.18% line coverage, 95.65% SDK and 81.11% service. Tested packed ESM import, both CLI names, typed SDK consumers, React hook, Python HTTP client and Docker. | No PyPI release, native Windows validation or full consumer framework matrix. |

[Native and load results](native.md) · [Service deployment](apps.md) · [Security policy](../SECURITY.md)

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

[Live results, reproduction and limitations](live.md) · [Public navigation](../bench/navigation22.json) · [Forms](../bench/forms22.json) · [Observer trials](../bench/observe22.json)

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

See the [2.1 guide and raw trial links](multitasking.md). CI enforces the earlier thresholds with the planner included. Browser callbacks run outside Node instrumentation. Pure hit-test and text-matching checks also run directly under Vitest.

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

Reproduce with npm ci, npm run build, npx playwright install chromium --only-shell, npm run coverage and npm run smoke. See [outcome evidence and feature inventory](parity.md) for the separate 600 observations. The published live navigation samples predate the record guard. Scanning keyed elements on every read adds work, and plain text action expectations now require an additional 300 ms of observed stability by default. Local latency gates use heading conditions.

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

The navigation path no longer always waits for network idle. Outcome checks replace unconditional action sleeps. Repeated focused output can reuse the last projection after a live state check. Local tests enforce latency ceilings and exercise cache invalidation. Public samples include outliers and first visits. Full tree reads remain a cost on large pages. The exact tokenizer also has a startup cost. See [timings](benchmarks.md).

## 7. Token budgets and information loss

Unbounded snapshots after each interaction duplicated unchanged information. View budgets now use a real tokenizer, retain urgent rows preferentially and expose omitted counts. Unit cases include multilingual text, surrogate pairs, long lines, special tokenizer strings, state changes and duplicate controls. A small budget can still omit needed evidence. Expand a view or request a specific condition when the answer matters. History and protocol metadata are separate from view budgets.

## 8. Packaging, compatibility and test coverage

The release check allowlists the ten expected package files, checks the executable header and excludes local fixtures, paths and benchmark artifacts. Unit contracts, CLI process tests, MCP transport tests, local Chromium, and repeated timing tests run independently of live websites. The build requires Node 22.13+ and the new CLI contract is documented in the README. The CI matrix covers Linux Node 22 and 24. Windows named sessions, a live local ranking model and other browser engines remain outside this matrix. Nothing in CI publishes a package or deploys a service.
