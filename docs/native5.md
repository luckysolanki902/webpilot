# Webpilot 5 native engine

Use the optional Rust engine for a known URL and a single CSS target. It keeps Chromium running and creates a fresh context per task. Use the [existing SDK](apps.md) for interactive browsing, multi-page flows and other controls. Existing Node, Python and MCP clients can keep their current entry points.

## Build from an npm installation

The standard package ships the locked Rust source. In a writable local project on macOS or glibc Linux with Rust 1.87+ and Cargo, run the following. Rebuild when the package version or host architecture changes. No install hook downloads binaries.

```sh
npm install webpilot-cli@5
npx wpilot install
npm explore webpilot-cli -- npm run native:build
./node_modules/webpilot-cli/native/target/release/webpilot --version
```

## Build from this checkout

Use Node.js 22.13+, Rust 1.87+ with Cargo and a sandbox-capable Chromium installation. Run these commands at the repository root on macOS or Linux.

```sh
npm ci --ignore-scripts
npm run build
npm run native:build
npx --no-install playwright install chromium --only-shell
```

The portable npm package excludes the binaries. Node finds the release build in this checkout and the Playwright headless shell in its cache. Set `WP_CHROMIUM` to an absolute executable path to override browser discovery. For another application, `npm run native:pack` stages a private, host-specific tarball in `native/target/packages/` for macOS or glibc Linux on x64 or arm64. Install it on a matching host. Chromium is separate.

## Read or prepare a draft from Node

Run this as an ES module from the checkout. Omit `fields` for a read. Reuse one pool across requests and close it on shutdown.

```js
import { NativePool } from "webpilot-cli/native"

const pool = new NativePool({ capacity: 4 })
try {
  const receipt = await pool.run({
    account: "demo-1",
    url: "https://www.selenium.dev/selenium/web/web-form.html",
    selector: "h1",
    expected: "Web form",
    fields: { "my-text": "Test draft" }
  })
  console.log(receipt.checked, receipt.queueMs, receipt.processingMs)
} finally {
  await pool.close()
}
```

- `account` serializes work for that key within one pool. It grants no login. Capacity defaults to 4 and ranges from 1 to 32. Pass an optional `AbortSignal` as the second argument to `run`.
- The final URL must match exactly. The main document must contain one matching element. Drafts require its exact trimmed inner text in `expected`. Use a stable page that is ready at DOMContentLoaded.
- Supply up to 32 uniquely named, writable fields with the same form owner. Supported controls are textareas and text, search, email, telephone and URL inputs. The engine edits in sequence and checks values immediately and again after `stableMs` (default 100). It never clicks submit. Input events can still trigger autosave.
- `checked` counts verified fields. `text` is compacted to `maxBytes` (default 4,096 UTF-8 bytes). Check `truncated` on reads. A truncated identity check fails. The default `timeoutMs` is 15,000. Engine queue and processing times exclude client startup and any upstream job queue. Measure end-to-end latency separately.

## Resume a connected account

Use `runClaim` inside a trusted Node worker with a dedicated [JobStore](backend.md). Enqueue each approved intent with its own idempotency key. Supply a server-side `approvedPlan` lookup that validates the claimed job and returns an independently known account marker, or nothing if access is denied.

```js
async function processNext(pool, store, approvedPlan) {
  const claim = store.claim()
  if (!claim) return
  const plan = await approvedPlan(claim.tenant, claim.account, claim.payload)
  if (!plan) return store.fail(claim, "CANCELLED")
  return pool.runClaim(store, claim, {
    url: plan.url,
    selector: "[data-account-id]",
    expected: plan.accountId,
    fields: plan.enroll ? undefined : plan.approvedFields
  }, { enroll: plan.enroll, storage: "full" })
}
```

Enrollment requires an empty checkpoint and an authorized page that sets a usable host cookie and displays the expected account ID as text. It cannot perform an interactive sign-in. Later jobs must use the same origin and a live cookie. The controller checks the lease before navigation and each edit. A successful job saves the receipt and scoped cookies together in the encrypted store. The receipt excludes cookie state. An edit that loses confirmation can leave the account quarantined with status `outcome_unknown`. Reconcile externally before calling `store.resolve(tenant, jobId)` and reconnecting the account.

Omit `storage` throughout enrollment and use for cookies alone. Set `storage: "full"` consistently to include local storage and JSON-compatible IndexedDB in a single-origin checkpoint. The worker restores the snapshot in an intercepted document with no application request. The real page can then load its data before presenting the expected identity. Session storage is discarded. The worker fails closed on unsupported records, auto-incrementing stores or snapshots above 96 KiB. The complete request must fit 128 KiB. Use the Playwright provider path for larger or multi-origin state. Keep separate bindings for different modes. Keep claims, checkpoints and encryption keys out of model inputs and logs. A page marker alone cannot authenticate a user.

For plain HTML forms, `new NativePool({ compactForms: true })` uses up to two contexts with an 800×600 window and WebGL disabled. `new ProfilePool({ compactForms: true })` also limits simultaneous contexts to two, including teardown, and cannot use idle preparation or a remote provider. Measure on your own hardware before sizing capacity. Both pools support noncompact rendering by default.

## Prepare a full profile during idle time

The Playwright-backed `ProfilePool` can restore a local snapshot before demand arrives. Use an opaque binding unique to the tenant and connected account. Supply your own store, lease, verifier and work callback.

```js
import { ProfilePool } from "webpilot-cli/backend"

const profiles = new ProfilePool({ capacity: 4, preparedConcurrency: 2 })
const options = { binding, origins, indexedDB: true }
await profiles.prime({ ...options, state: await loadCheckpoint(binding) })

// Later, on an authorized request
await withAccountLease(binding, async () => {
  const request = { ...options, state: await loadCheckpoint(binding) }
  const result = await profiles.run({ ...request, verify }, work)
  await saveCheckpoint(binding, result.state)
})
await profiles.close() // on shutdown
```

Preparation makes no application request. Checkout requires the same binding, origins, storage options and exact state. A miss restores afresh. Live identity verification is still mandatory. Each prepared context occupies a slot until use or expiry (`ttlMs` defaults to 15,000, maximum 60,000). Track idle memory, preparation time and `result.timings.primed`. Each context serves at most one job.

## CLI and MCP

The Rust CLI sends supported commands directly to an existing local session. Session startup and other commands use Node. This session is separate from `NativePool`.

```sh
wp=./native/target/release/webpilot
"$wp" --session demo open https://example.org/
"$wp" --session demo snapshot --budget 100
"$wp" --session demo close
```

Start stdio MCP with `node dist/index.js --mcp --native` to add `native_read` alongside the existing tools. Call it with `{"url":"https://example.org/","selector":"title"}`. It returns text and a truncation flag. The default budget is 1,024 bytes and the maximum is 16,384. The tool has no saved login or draft access. HTTP MCP and default stdio tool lists remain unchanged.

## Python

In a Python 3.10+ virtual environment, run `python -m pip install ./python` and set `WP_CHROMIUM` to the absolute browser path. From the repository root, use the [synchronous Unix client](../python/README.md).

```python
import os
from pathlib import Path
from webpilot.native import NativePool

engine = Path("native/target/release/webpilot-engine").resolve()
with NativePool(os.environ["WP_CHROMIUM"], engine=engine) as pool:
    result = pool.run(account="demo", url="https://example.org/", selector="title")
    print(result["text"])
```

One Python pool runs calls serially. It supports reads and checked drafts. Use the existing jobs API for durable accounts. A local platform wheel built with `bash scripts/native-wheel.sh` includes the engine and permits omitting `engine`.

## Deployment boundaries

Keep Chromium sandboxed. In a networkless worker namespace, set `proxy: "http://127.0.0.1:8788"` to use the [isolated gateway](../deploy/README.md). Allow only approved destinations and enforce outbound policy outside the browser, including redirects and subresources. Block private networks and cloud metadata. An exact final URL check happens after navigation. Separate unrelated tenants at the worker or VM boundary. Treat page text as untrusted and redact receipts. Reconcile a cancelled, timed-out or unconfirmed edit with the destination before retrying. See [backend isolation](backend.md#loopback-api-and-isolation).
