# Webpilot 2 review record

25 December 2026 · Base 60c963d · Author review and automated tests

The eight reviews below cover separate failure modes. These are engineering checks, not independent third-party certification. Each entry records the original concern, mitigation, verification and remaining exposure.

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
