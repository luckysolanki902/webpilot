# API reference

Import `Webpilot` from `webpilot-cli` in an ESM application. A session serializes actions on its selected tab. Use one session per account. See [examples](/examples/) for runnable workflows.

## Start a session

| Entry point | Lifecycle |
|---|---|
| `await Webpilot.launch(options?)` | Create a browser and session. Call `await app.close()` in a finally block. |
| `Webpilot.fromPage(page)` | Wrap an existing Playwright page. The caller owns the browser and page. |
| `new BrowserPool({ capacity: 4 })` | Reuse the browser process and give each job a separate context. `pool.use(fn)` handles disposal. |
| `app.withPage(callback)` | Use the native page inside the session queue. Do not call another queued app method inside the callback. |

Common launch settings include `browser`, `device`, `headed`, `timeout`, `timezoneId` and `locale`. See [devices and permissions](/browsers/). Keep host configuration separate from model-supplied input.

By default, the 5.3 SDK installs missing managed Chromium when launching a browser. Set `autoInstall: false` on `Webpilot.launch` or `BrowserPool` to require a preinstalled browser. `fromPage` reuses a running browser. See [browser provisioning](/troubleshooting/#browser-will-not-start).

## Call a method

| Method | Purpose |
|---|---|
| `app.open(url, options?)` | Navigate. Set `snapshot: false` when you already know what to read. |
| `app.snapshot({ focus, budget })` | Find accessible targets, roles and references. |
| `app.extract({ selector, limit })` | Return selected text. Use `type` for links, tables or form data. |
| `app.click(name, { role, expect })` | Click once and check an expectation. |
| `app.fill(fields)` | Map accessible labels to values. |
| `app.fillNamed(fields, options?, signal?)` | Group text edits by exact HTML names. |
| `app.request(command, signal?)` | Submit a single typed operation. Browse the [operation catalog](/operations/) for accepted fields. |

```ts
import type { Command, Result, Webpilot } from "webpilot-cli";

export async function readTitle(app: Webpilot): Promise<Result> {
  const command: Command = { op: "extract", selector: "title", limit: 1 };
  return app.request(command, AbortSignal.timeout(5000));
}
```

## Interpret the result

A resolved SDK call returns `text`, `status` and `durationMs`. An operation can also return image data. `ok` means the command ran. `verified` means its verification passed. Use the operation guide to interpret the receipt. SDK failures reject with `WebpilotError`.

| Error code | Recovery |
|---|---|
| `INVALID` | Correct the request or choose a permitted operation. |
| `FAILED` | Inspect the target, browser and destination before retrying. |
| `UNCONFIRMED` | A side effect may have happened. Reconcile the destination first. |
| `BUSY` | Pool capacity or a session queue is full. Apply backpressure. |
| `CANCELLED` | Check cancellation and the destination state before rescheduling. |
| `CLOSED` | Start a fresh session only if a new attempt is appropriate. |

## Choose a package entry point

| Import | Scope |
|---|---|
| `webpilot-cli` | Sessions, browser pools, typed operations and errors |
| `webpilot-cli/playwright` | Native Playwright API and types |
| `webpilot-cli/test` | Test runner and `pilot` fixture |
| `webpilot-cli/service` | Private service with restricted workflows |
| `webpilot-cli/backend` | Durable queues, workers and account profiles |
| `webpilot-cli/native` | Optional local Rust worker |
| `webpilot-cli/react` | UI integration for job progress |

See the [Node guide](/node/) for application wiring and [operations](/operations/) for field types, constraints and raw JSON schemas.
