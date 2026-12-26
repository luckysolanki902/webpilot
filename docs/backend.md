# Browser jobs for apps and AI agents

A user sends a task and can close the app immediately. A worker prepares its plan, restores one authorized account, verifies the identity, executes the task, saves changed state and records a receipt. Independent accounts can run in parallel. Tasks for one account take turns.

**Scope.** Version 4 adds an opt-in Node backend and an optional Python client. It runs on your infrastructure. The package supplies no hosted browser fleet, provider account or model. Run only on destinations where you have permission to automate. Keep the CLI, MCP and backend credentials separate. The [5.0 guide](native5.md) covers the optional Rust worker.

## Choose a worker in version 5

Use the existing Playwright path for interactive flows or full profiles. For single-origin accounts with cookies, supported IndexedDB records and known page markers, the [Rust worker](native5.md) can run a trusted claim in a fresh Chromium context. Use separate account bindings for different checkpoint formats. For predictable full-profile traffic, `ProfilePool.prime()` can prepare a single-use context with a short expiry. The [measurements including preparation](benchmarks5.md) explain the latency and memory tradeoff.

## Try ten isolated accounts

Use Node 22.13+ or 24. From the checkout, run the following local example. It enrolls ten synthetic accounts, closes each context, then submits a second round with the saved cookies. The example uses an in-memory store. Chromium must support sandboxing. Node may print its experimental SQLite warning.

```sh
npm ci --ignore-scripts
npm run build
npx --no-install playwright install chromium --only-shell
node examples/backend.mjs
```

See [the full program](../examples/backend.mjs), [timing and raw data](benchmarks4.md), [the eight reviews](audits.md) and [deployment boundaries](../deploy/README.md).

## Choose the interface

| Requirement | Entry point |
|---|---|
| One browser operation, local CLI or MCP | Existing SDK, CLI or MCP interface |
| Bursts of independent stateless work | `BrowserPool` plus `Scheduler` |
| Verified account continuity with your own orchestrator | `ProfilePool.run` |
| Queue, leases, recovery, state and receipts on one host | `JobStore` plus `BrowserWorker` |
| Another backend process in Node or Python | `serveJobs` on loopback and an authenticated HTTP client |

Existing `BrowserPool.acquire()` and `POST /v1/run` retain immediate overload errors. Delivery of durable jobs uses a separate, explicitly started listener. Service tokens, raw state and provider debugger endpoints never belong in agent tool parameters.

## Durable worker

Use a private parent directory, a file on a local disk and a stable 32-byte key loaded from a secret manager. A database created with a temporary key cannot be recovered after a restart. Keep keys, application payloads, browser state and credentials out of source control and logs. Protect routing metadata separately. The following wiring uses application-provided functions for the destination, consent and identity policies.

```ts
import {
  BrowserWorker, JobStore, ProfilePool, compactReceipt, serveJobs
} from "webpilot-cli/backend";

const store = new JobStore({ path: dbPath, key: secretKey, maxPending: 1000 });
const pool = new ProfilePool({ capacity: 4, restoreConcurrency: 2 });

const worker = new BrowserWorker({
  store, pool, tenant: tenantId, maxInFlight: 8,
  async plan(job) {
    // Validate payload first. Use a model only for unresolved fields.
    return buildApprovedDraft(job.account, job.payload, job.signal);
  },
  profile(job) {
    const site = authorizedConnection(job.tenant, job.account);
    return {
      origins: [site.origin],
      indexedDB: true,
      requireState: true,
      verify: async (app, context, signal) =>
        site.checkAuthenticatedSubject(app, context, signal)
    };
  },
  async execute(app, draft, job) {
    const url = approvedFormURL(job.tenant, job.account, draft);
    await app.open(url, { snapshot: false });
    await verifyDestinationAndVisibleForm(app, draft, job.signal);
    const reply = await app.fillNamed(draft.fields, {}, job.signal);
    return { receipt: compactReceipt(reply) };
  },
  onTiming(sample) { recordAggregateTiming(sample); }
}).start();

const api = await serveJobs({
  store, port: 8788,
  tenants: [{ token: serverCredential, tenant: tenantId, account: accountId }]
});
```

The example assumes prior enrollment. Use a separate server-authorized enrollment job with `requireState: false` to let the user sign in via an approved interface. The verifier must confirm the expected stable identity before returning true. The first successful job saves the checkpoint. If a connector depends on tab-only state or device binding, require the user to reconnect. Do not import a user's regular Chrome profile or pass credentials to an LLM. [Playwright storage state](https://playwright.dev/docs/api/class-browsercontext#browser-context-storage-state)

Start a worker with `start(pollMs)`, or use `await worker.drain()` for a finite batch. A committed job wakes active workers sharing the same JobStore instance, including HTTP submissions. Bursts in the same turn share one wakeup. Other database connections and processes discover jobs on the next poll, every 100 ms by default. Shut down the listener, then await `worker.close()` and `pool.close()` before `store.close()`. Closing a worker cancels its active jobs. Drain first if graceful completion is required. Give each pool one worker and use separate worker processes for unrelated trust domains.

## Queue and ownership

- Use an opaque account key scoped to the tenant, issuer, approved destination group and actual connected identity. Map it on your server. An untrusted payload is never authoritative for account selection.
- `enqueue({tenant, account, idempotencyKey, payload, deadlineMs})` persists a bounded JSON job. A duplicate returns the same ID. Reusing a key with different content or another account conflicts within that tenant. Default deadline is five minutes including queueing. A full store rejects admission.
- Claims rotate across eligible tenants and accounts. Each account has one active lease. The default 30-second lease renews every ten seconds. Dead workers' unmarked jobs can be reclaimed. Plan and verify callbacks must tolerate replay and honor their AbortSignal. Do not issue irreversible actions there.
- Local state and a successful job receipt commit in one transaction. Expiration, cancellation and revocation invalidate stale workers. The local store encrypts payloads, outputs and profile state. Tenant and account IDs, timings and status remain metadata. Limit JSON to 1 MiB per job payload or result and 8 MiB per state. Restrict access to the DB, WAL and backups. `store.prune(epochMs)` removes old terminal jobs and their idempotency keys after your retention window. Unresolved attempts are retained.
- `worker.revoke(tenant, account)` forgets local state and cancels current outstanding jobs. Also block future requests in your application, invalidate live provider access and remove any remote state. Revocation cannot undo a completed action. Old job receipts need a separate retention policy.
- Multiple controllers can use one local SQLite file. WAL requires a shared host. For a fleet, route each binding consistently to its owning controller, or build a transactional coordinator with equivalent locks. Do not mount SQLite over a network filesystem. [SQLite WAL](https://www.sqlite.org/wal.html)
- `store.counts(tenant)` gives queue depth, eligible accounts, quarantines and oldest waits. Set independent quotas for tenants, origins, concurrent providers and provider starts. `maxPending` is a store-wide cap. Configure ingress fairness before this cap.

## External actions and ambiguous outcomes

The safe default for an agent is a draft. Require permission for each external action and bind it to the subject, destination, plan revision and content. Keep the browser callback trusted. A callback with a raw browser handle can bypass any application convention, so do not evaluate model-supplied code.

For a permitted write, supply `authorizeCommit(job, plan)` and call `await job.commit(async () => sendAndConfirm())` inside `execute`. Check the target again before sending. The function must throw if it cannot independently verify the receipt. Only one attempt can be marked. If the process loses the receipt, the job becomes `outcome_unknown` and the account is quarantined. Verify the external result, then call `store.resolve(tenant, id)`. Re-enroll if needed. There is no automatic resubmission or guarantee of exactly-once side effects. Use the destination's own idempotency mechanism where available.

## Scheduling for latency

A wider browser pool can increase the delay seen by the first person in a burst. Measure both first completion and slowest completion. Track prewarming outside and inside wall time.

- `Scheduler({capacity, startConcurrency, rampMs, maxPending})` dispatches distinct accounts fairly. Set the initial width below capacity to stagger launches. The first completion or ramp timer expands it. `resize(0)` pauses new jobs. `run(key, work, {signal, waitMs})` supports cancellation while waiting. The callback owns ongoing cancellation. Use `new Scheduler(...)` for in-process work.
- `BrowserPool({warmPages: 2, capacity: 4, tokenAccounting: "upper-bound"})` reserves untouched, one-use pages only when `await pool.prime()` runs. Call between bursts during real idle time. Include this cost in capacity planning. Checked-out contexts are destroyed, never recycled between accounts. This applies to stateless pools. Never prime authenticated profiles across tenants.
- `ProfilePool` runs a separate restore gate, two simultaneous restores by default. Local scopes restrict captured host cookies, exact origin local storage and optional IndexedDB. Preflight compares the saved state with the restored one before any application request. One fresh local context may be built on mismatch. The trusted verifier must still confirm the live account. A stored snapshot cannot extend server-side authentication.
- Keep model planning outside occupied browser time. `maxInFlight` bounds planning and browser work together. The optional worker `rate: {starts, windowMs}` caps rolling starts per worker at acquisition. Set a provider-wide quota outside the process if other replicas use the same account.
- Supply a worker `capacity(mounted)` callback to use measured limits. For a Linux cgroup v2 container, `capacityFor(containerResources(), measuredBudget, mounted)` combines CPU, available memory and task limits. Set `bytesPerSlot` and `tasksPerSlot` from observed high-water deltas, with `reserveBytes`, `reserveTasks` and `slotsPerCpu` appropriate to the deployment. Include controller and idle overhead. For a conservative cap use zero in place of mounted and enforce a measured static ceiling as well. A failed probe or zero headroom pauses admission. This heuristic cannot replace kernel limits.
- The returned successful job stores `result.value` and `result.timing`. `queueMs` includes waiting before claim, browser slot and restore admission. `planningMs` covers the planning callback. `processingMs` covers the remaining work through cleanup. `browser` breaks out restore, verify, work, save and close. The stored sample ends before the final receipt transaction. `onTiming` includes that transaction and reports outcomes on failure. Failed stages can lack a breakdown. Track network delivery, business outcome and human approval time in your application.

## Cloud providers

The `ProfileProvider` adapter accepts an opaque reference and returns a leased Playwright context plus an asynchronous release function. The worker resolves `profileRef` from trusted account metadata. The provider owns the persistent state, so omit `requireState` and local snapshots. Use a distinct account key when switching from local storage to a provider. The worker rejects mixed state so a provider job cannot overwrite a local checkpoint. Assign a unique remote context to each authorized account. Recheck the live identity on every restore.

```ts
import { browserbaseProvider, ProfilePool } from "webpilot-cli/backend";
const pool = new ProfilePool({
  capacity: 4,
  restoreConcurrency: 2,
  provider: browserbaseProvider({
    sessions: client.sessions,
    resolveContext: lookupAndFenceAccount,
    onCreated: recordCleanupObligation,
    awaitSync: confirmTerminationAndCheckpoint
  })
});
```

Inject a configured SDK session client or a wrapper binding its project. The adapter requests persistence, suppresses session recording and logs, and explicitly requests release. The application must track orphaned provider sessions, verify checkpoint synchronization and refuse stale writers across processes. A lost release or timeout may quarantine a reference locally. Reconcile externally before creating another pool. The adapter is covered by lifecycle mocks. Verify the actual paid environment, account limits, provider recording settings and data residency before use. [Browserbase release](https://docs.browserbase.com/platform/browser/long-sessions/keep-alive) · [Contexts](https://docs.browserbase.com/platform/browser/core-features/contexts)

## Loopback API and isolation

Use `POST /jobs` with `{idempotencyKey,payload,deadlineMs?}`, `GET /jobs/:id` and `DELETE /jobs/:id` with the same server-side bearer token. JSON request bodies are capped at 64 KiB and responses at 1 MiB. Check `resultOmitted` before assuming a result is complete. A fixed credential can see only its bound tenant/account. A dynamic resolver grants tenant-wide access and belongs only on a trusted controller. Do not expose the port, token or debugger to browsers. [Python example](../python/README.md)

Origins in a profile are a storage boundary. Network policy belongs to the deployment. Deny direct access to private networks and cloud metadata, inspect redirects, restrict outbound destinations, sandbox Chromium and separate customers at the worker or VM boundary. The [existing isolated service](../deploy/README.md) is a separate deployment path. The trusted backend does not inherit that gateway. Keep browser state, page data, approval records and traces out of public logs. Never put arbitrarily supplied websites inside a privileged browser.
