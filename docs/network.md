# Inspect and verify browser traffic

Use `network` to see which requests failed, `console` to inspect browser messages and `wait_response` to pair one button click with a specific HTTP result. Capture starts on demand. Each tab has its own log and routing rules.

## Verify a response

This example assumes an application where the **Save draft** button sends a POST request to `/api/drafts` and the server responds with HTTP 201.

```ts
import { Webpilot } from "webpilot-cli";

const origin = "https://app.example.org";
const app = await Webpilot.launch();
try {
  await app.request({ op: "network", action: "start" });
  await app.request({ op: "console", action: "start" });
  await app.open(origin + "/editor");

  const result = await app.request({
    op: "wait_response",
    click: "Save draft",
    method: "POST",
    url: origin + "/api/drafts",
    status: 201,
    timeout: 5000,
  });
  console.log(result.status, result.text);
  for (const op of ["network", "console"] as const) {
    const log = await app.request({ op, action: "stop", limit: 10 });
    console.log(JSON.parse(log.text));
  }
} finally {
  await app.close();
}
```

The button name must match exactly. Webpilot checks actionability before listening, clicks once and looks for the first new main-frame request with the exact method and same-origin URL, including its query. Supported methods are GET, POST, PUT, PATCH and DELETE. An in-flight request, a redirect hop or a service worker response cannot satisfy the check. Remove any matching Webpilot mock before verification.

A verified result confirms the observed HTTP status. A simultaneous background request to the same endpoint can also match. Use a unique request URL or check a separate application receipt when exact attribution matters. On timeout, cancellation or mismatch, inspect the application state before deciding whether to retry the write.

## Inspect recent traffic

Use `action: "start"` to begin a fresh buffer, `"read"` to inspect it and `"stop"` to return the final events and release the listeners. Each log holds the latest 64 events. `limit` selects 1–64 rows, and `seen` counts all events since the last start. Up to 16 tabs may have active captures or rules per session.

- Network events include origin, method, resource type, outcome and HTTP status when available. An opaque endpoint ID groups equal paths during one capture. The log omits paths, queries, headers and bodies.
- Console events include level and source line. To include filtered text, opt into trusted routing and set `text: true` **when starting capture**.
- Trusted routing also enables `project: ["ok", "state"]` on `wait_response`. It returns up to eight named top-level JSON scalars in `fields`. Responses must be uncompressed `application/json` with a declared length of at most 32 KiB. Missing or nested fields and unsupported bodies give an unconfirmed result.

Console text and projected strings use best-effort filtering. Projected numbers with six consecutive digits or absolute values of at least 100,000 are redacted. Non-finite numbers leave the response unconfirmed. Webpilot suppresses long lines, common credential markers and likely sensitive values. Treat these outputs as private, untrusted page content. Only enable them for an application and agent you trust.

## Mock, block and tag test requests

Start a standalone session with `Webpilot.launch({ allowRoutes: true })` or the local CLI flag `--allow-routes`. The flag also works with stdio MCP. It enables these controls for the entire session and blocks service workers. The multi-tenant HTTP workflow service excludes these operations.

```ts
const endpoint = {
  op: "route",
  method: "GET",
  url: "https://app.example.org/api/availability",
} as const;

// Open a page on this origin first.
await app.request({
  ...endpoint,
  effect: { type: "mock", status: 503, body: '{"available":false}' },
});
try {
  await app.click("Check availability", { expect: "Try again later" });
} finally {
  await app.request({ ...endpoint, effect: { type: "remove" } });
}
```

| Effect | Scope |
| --- | --- |
| `{ type: "mock", body: "{}" }` | Serve JSON of up to 16,384 characters. Optional HTTP status is 200, 201 or 400–599. |
| `{ type: "block" }` | Abort matching calls. |
| `{ type: "headers", headers: { "x-webpilot-tag": "trial" } }` | Add up to four short public test labels. Requests with visible sensitive header names are blocked. |
| `{ type: "remove" }` | Remove one method and URL pair. |
| `{ op: "unroute" }` | Remove all Webpilot rules on the current tab. |

A tab supports eight distinct exact rules. Rules match same-origin main-frame fetch and XHR calls. They persist across navigation until removed or the tab closes. Use only public header tags because browser redirects can carry header overrides. Installing routes disables the browser HTTP cache. See [Playwright routing](https://playwright.dev/docs/api/class-page#page-route) and [header overrides](https://playwright.dev/docs/api/class-route#route-fallback).

## CLI and MCP

```sh
webpilot --session inspect open https://example.org
webpilot --session inspect network '{"action":"start"}'
webpilot --session inspect refresh
webpilot --session inspect network '{"action":"stop","limit":5}'
webpilot --session inspect close
```

MCP tools are `web_network`, `web_console`, `web_wait_response`, and in trusted mode `web_route` and `web_unroute`. Use each operation individually. The batch interface excludes these operations.
