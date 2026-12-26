# Webpilot 5 application guide

Node 22.13+ or 24 and ESM are required. The package root now imports the SDK without opening stdin. Use the installed binaries for shell automation. Code that previously launched the file returned by require.resolve("webpilot-cli") must resolve "webpilot-cli/cli" instead.

## Install

```sh
npm install webpilot-cli@5
```

The Node SDK downloads matching Chromium on the first launch if it is missing. For a fixed browser environment, run `npx wpilot install --browser chromium` during provisioning and use `Webpilot.launch({ autoInstall: false })` in your app. Check a provisioned browser with `npx wpilot doctor`.

For hosting, start with [a separate networkless worker per tenant](../deploy/README.md). The SDK below is for trusted code.

## Known forms

Use `fillNamed` when your app knows the HTML names. The example uses a public test form and never submits it. Use Node.js on the server.

```js
import { Webpilot } from "webpilot-cli";

const browser = await Webpilot.launch();
try {
  await browser.open("https://www.selenium.dev/selenium/web/web-form.html", {
    snapshot: false
  });
  const result = await browser.fillNamed(
    { "my-text": "Pilot", "my-textarea": "Draft" },
    { stableMs: 0 }
  );
  const { path, completed } = JSON.parse(result.text);
  console.log(path, completed);
} finally {
  await browser.close();
}
```

The helper uses the same planner as `fill_form` with `fast: true`. The first argument maps exact HTML names to text. Names accept 1–128 ASCII letters, digits, underscores, periods, colons or hyphens. Pass an AbortSignal as the third argument. Property enumeration order determines edit order. Use explicit groups for dependencies or numeric names that require another order.

Omit `stableMs` for the usual 100 ms stability window. Set it to zero only when synchronous readback is sufficient. The native path waits for explicit busy states to clear and checks all values and validity. A page can schedule a later reset without signaling that work is pending. Use an explicit receipt in that case. [Eligibility, failure and retry behavior](multitasking.md#native-text-input-in-31)

The installer uses the bundled Playwright CLI. Headed sessions need full Chromium. Supply `--headed` to preinstall it. A custom `WP_CHROMIUM` or `executablePath` skips automatic downloads. Test the sandboxed service separately.

### Measure your first form edit

For an interactive app, time navigation and the first verified edit separately. This example uses the [Webpilot practice form](https://webpilot.luckysolanki.com/practice/) and checks a local draft without submitting it.

```js
import { Webpilot } from "webpilot-cli";

const browser = await Webpilot.launch();
try {
  const start = performance.now();
  await browser.open("https://webpilot.luckysolanki.com/practice/", { snapshot: false });
  const opened = performance.now();
  const result = await browser.fillNamed({ destination: "Kyoto", notes: "Window seat" });
  const end = performance.now();
  const history = JSON.parse((await browser.request({ op: "history" })).text);
  console.log({
    navigationMs: opened - start,
    fillMs: end - opened,
    fields: JSON.parse(result.text).fields,
    receiptTokens: history.at(-1).tokens,
  });
} finally {
  await browser.close();
}
```

The example includes the default 100 ms stability window. Successful named edits of up to 32 fields can use exact, precomputed o200k_base counts for the complete standard receipt. The lookup contains no field values. The count is for the receipt alone and excludes prompts, tool definitions and transport. See the [first-use and warm measurements](benchmarks.md).

### Synchronous forms you own

For immediate edits on a known origin you can opt into a single renderer call. Set `synchronousFormOrigins` on `Webpilot.launch` or `BrowserPool`. This option is unavailable to CLI, MCP and service requests.

```js
const pool = new BrowserPool({
  capacity: 8,
  browserCount: 1,
  synchronousFormOrigins: ["https://orders.example.org"]
});
try {
  await pool.use(async browser => {
    await browser.open("https://orders.example.org/draft", { snapshot: false });
    const result = await browser.fillNamed({ first: "Ada", memo: "Draft" }, { stableMs: 0 });
    console.log(JSON.parse(result.text).path);
  });
} finally {
  await pool.close();
}
```

- Grant only exact, canonical HTTP(S) origins without a trailing slash. All pages on a granted origin qualify. Keep the default for third-party sites, asynchronous validation, trusted `beforeinput` handlers or code that needs event-loop turns between fields.
- A `batch` receipt means the driver dispatched a cancelable **synthetic** `beforeinput` (`isTrusted === false`) followed by Chromium editing through [execCommand](https://developer.mozilla.org/en-US/docs/Web/API/Document/execCommand). The command is deprecated. Webpilot checks trusted input delivery, identity and validity. Test application behavior on every browser upgrade. Cancellation cannot interrupt a synchronous browser call already in flight.
- Unsupported shapes can use the `cdp` or `playwright` paths before typing. A failed write can leave a partially updated form. Inspect the page before retrying. Immediate success covers the sampled values only.
- `browserCount` defaults to one. Increase it up to eight within capacity to spread leases over Chromium processes. This costs memory and startup time. Keep tenants isolated independently. [Queued load test](benchmarks.md#queued-load-test)

## A trusted Node worker

```js
import {BrowserPool, WebpilotError} from "webpilot-cli";

const pool = new BrowserPool({capacity: 4, timeout: 15000});
try {
  const result = await pool.use(async browser => {
    await browser.open("https://www.selenium.dev/selenium/web/web-form.html");
    await browser.fill({"Text input": "Pilot", Textarea: "Draft"});
    return browser.extract({selector: "h1", format: "text"});
  });
  console.log(result.text);
} catch (error) {
  if (error instanceof WebpilotError) console.error(error.code);
  throw error;
} finally {
  await pool.close();
}
```

Keep one pool per trust boundary for the worker lifetime. Each lease has fresh cookies and storage. Use pool.use for automatic cleanup, or acquire and close leases explicitly. Capacity defaults to four and is capped at 32. Excess work fails immediately with BUSY. A session accepts 64 pending operations. Ordinary writes run in order. Independent read plans and observation have special scheduling. An AbortSignal can be supplied as the second argument to request. Use close during shutdown.

The typed result includes status, text, durationMs and an optional base64 image. Extract returns text even when the selected format is tables or links. Use JSON.parse on the text of a stats response. A click without an expectation may return ok when dispatched. For proof, pass an expectation such as `await browser.click("Save", {role:"button", expect:"Saved"})`. A verified page message provides UI evidence only. Application-level idempotency and reconciliation still matter.

Errors use INVALID, BUSY, CLOSED, CANCELLED, FAILED and UNCONFIRMED. An uncertain write may have reached its destination. Never replay it automatically. Check the target state using a separate authorized read.

## Tool calls with OpenAI and Claude

[Runnable model loops](../examples/agents.mjs) use the [OpenAI Responses API](https://developers.openai.com/api/docs/guides/function-calling) and [Claude Messages API](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls). Install the provider SDK in your own app. Both are development dependencies here. Configure MODEL and the corresponding provider API key through the environment. Real API requests may incur fees.

```sh
node examples/agents.mjs openai
node examples/agents.mjs claude
```

```js
import {browserTool} from "webpilot-cli";
const tool = browserTool({
  docs: async () => pool.use(async browser => {
    await browser.open("https://playwright.dev/");
    return (await browser.extract({selector:"h1"})).text;
  })
});
```

Use tool.openai in the tools array and pass each function call to tool.openaiResult. Append the output items and result to the next input. For Claude use tool.anthropic, preserve assistant content and place tool.anthropicResult in the next user message. The example permits three sequential calls. The handler checks the tool name, arguments and registered page key. Pass `{ maxTokens: 512 }` as the second argument to `browserTool` to bound the serialized result. The default is 2,048 with a range of 32–8,192. The estimate uses o200k_base and conservative byte limits for long runs, excluding provider framing. An additional 8,000 UTF-16 code unit limit applies to job text. Check `truncated` and `omittedCodeUnits` before assuming a complete result. Control characters are sanitized. Provider billing can differ. Only register authorized read operations. Page data can contain prompt injection or private information and will be sent to the provider. Review and filter it before returning it. Use stdio MCP for local MCP-aware hosts. A remote model cannot reach a loopback server directly.

## Private service

Run one service in the backend's network namespace. Keep credentials out of the frontend. The service reads WEBPILOT_TENANTS once at startup and listens on 127.0.0.1 at PORT or 8787. Each tenant entry needs a unique 32–128 character base64url-compatible random token, an array of exact lowercase HTTPS hosts and optionally capacity from 1 to 8. Generate a fresh token per tenant. Replace it on restart for rotation. Store production credentials in a secret manager.

```sh
export WEBPILOT_TOKEN="$(node -p 'require("crypto").randomBytes(32).toString("base64url")')"
export WEBPILOT_TENANTS="$(node -p 'JSON.stringify([{token:process.env.WEBPILOT_TOKEN,hosts:["playwright.dev"],capacity:2}])')"
node dist/index.js service
```

Send a backend POST to /v1/run with Content-Type application/json and Authorization Bearer followed by the tenant token. Supply the same JSON to /v1/stream over WebSocket with the same authorization header. The socket accepts one text message, returns indexed step results, then a done frame. Browser-origin requests are rejected.

```json
{"steps":[{"op":"navigate","url":"https://playwright.dev/"},{"op":"extract","selector":"h1"}]}
```

Start with navigation. Each job gets a fresh context and up to 12 steps. See the [operation allowlist](../src/service.ts). Click requires an expectation. One request or result step is limited to 64 KiB. The default deadline is 30 seconds. HTTP 429 means the tenant's pool was full. A 504 response conveys uncertainty. Inspect completed and the target state before any retry. The HTTP API returns results on success and stops at the first failure. Socket disconnects cancel active jobs. Use application authentication, quotas, output sanitation and CSRF protection before dispatching named workflows.

Each tenant gets a separate browser process on demand. The service blocks service workers and browser WebSockets, filters requests and uses an HTTPS CONNECT proxy that validates DNS results before connecting to a numeric address. The proxy refuses private or mixed destination sets and ports other than 443. This is defense in depth. Require independent outbound network controls and separate containers or VMs for mutually untrusted tenants. Do not allow shared or user-controlled domains. The SDK, CLI and legacy MCP transports run with host network access.

## Frontend, Python and deployment

- [React](../examples/Heading.tsx) calls a same-origin app route. Install React 18+ separately. The hook prevents duplicate in-flight dispatches and discards stale results. Client cancellation cannot roll back a dispatched job.
- [Next.js](../examples/route.js), [Express](../examples/express.mjs) and [Fastify](../examples/fastify.mjs) use [a server-owned workflow](../examples/job.mjs). Supply your own session checks. The Next.js example uses a separate server bearer credential for testing. Replace it with session authorization before connecting the React component.
- Install the [Python client](https://pypi.org/project/webpilot-cli-client/) with `python3 -m pip install 'webpilot-cli-client>=5.4,<6'`. Use the loopback service or optional Rust worker. [Run the example](../python/README.md#run-a-workflow).
- Webpilot emits OpenTelemetry spans named webpilot.OPERATION and a webpilot.operation.duration histogram in milliseconds. Register providers before importing Webpilot. Only operation and outcome labels are attached by this integration. Review application logs separately.

```python
import os
from webpilot import Webpilot
client = Webpilot(os.environ["WEBPILOT_TOKEN"])
print(client.run([{"op":"navigate","url":"https://playwright.dev/"},
                  {"op":"extract","selector":"h1"}])[-1]["text"])
```

Build with `docker build -t webpilot:3 .`. Run as the image's non-root user with an init process, resource limits and a reviewed [Playwright seccomp profile](https://playwright.dev/docs/docker) for Chromium sandboxing. The default Docker profile blocked the sandbox on our test host. The tested [v1.66.1 profile](https://github.com/microsoft/playwright/blob/v1.66.1/utils/docker/seccomp_profile.json) has SHA-256 `cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`. A sidecar must share the loopback network namespace. Publishing a port alone does not provide access.

```sh
docker run --rm --init --shm-size=1g --memory=3g --cpus=2 --pids-limit=512 \
  --security-opt seccomp=./seccomp_profile.json -e WEBPILOT_TENANTS webpilot:3
```

Run `npm run test:service-live` to check Python and WebSocket against a public site using a temporary local service. Live tests are opt-in. Use the [audit gates](audits.md) before expanding beyond controlled internal workloads.
