# Webpilot 5.2 browser capabilities

Use the Node SDK when your application owns the workflow. Use the CLI or MCP when an agent chooses the next step. Webpilot checks file names, form values, origins or response status where the operation provides that evidence. A matching UI or HTTP response alone cannot prove that a business transaction committed.

## What works where

| Capability | Webpilot 5.2 interface | Scope |
|---|---|---|
| File selection and picker buttons | `upload` with optional `chooser` | Up to four in-memory files totalling 4 MiB. Exact origin and a unique main-frame CSS target. |
| Download and save | `download`, CLI `--save`, SDK `includeBase64` | Same-origin HTTP(S) or blob. 4 MiB output cap. No client-provided host paths over MCP. |
| Alerts, confirmations and prompts | `dialog` | One click with an expected dialog kind, message and decision. Unexpected dialogs are dismissed. |
| Intercept and modify requests | `route` and `unroute` | Opt-in exact, same-origin fetch/XHR rules, public test headers or blocking. Use a trusted Page for general rewriting. |
| Mock responses | `route` with a JSON mock | Cannot claim a verified response against that mock. |
| Inspect responses | `network`, `wait_response` | Bounded metadata. Trusted mode adds selected JSON fields. Full responses via a trusted Page. |
| Browser console | `console` | Per-tab log. Operator opt-in for text. |
| PDF | `pdf` | Chromium. Optional bytes, paper size and orientation. |
| Video | `video` | WebM for the selected page. Operator chooses the artifact root. |
| Execution traces | `trace` and `wpilot show-trace` | Inspect the context timeline and DOM snapshots in Trace Viewer. Replay the timeline without repeating live writes. |
| Chromium, Firefox and WebKit | `browser`, CLI `--browser` | Chromium is the default without a device. Named form edits use portable Playwright actions outside Chromium. |
| Mobile device emulation | `device` or `--device` | Playwright presets include UA, scale, screen, touch and viewport. Firefox lacks mobile mode. Emulation cannot reproduce physical hardware. |
| Geolocation and time zone | `geolocation`, `geolocationOrigin`, `timezoneId`, `locale` | Only the exact origin gets a location permission. `location` changes coordinates alone. |
| Screenshot comparisons | `expect(page).toHaveScreenshot()` | Uses Playwright Test through the Webpilot fixture. Keep baselines specific to the rendering environment. |
| Test runner and reports | `wpilot test`, `wpilot show-report`, `webpilot-cli/test` | Playwright Test provides projects, parallel workers, retries, sharding, assertions and reporters. |
| Arbitrary page JavaScript via MCP | `--mcp --allow-mcp-eval` and `web_eval` | Local stdio only. Disabled by default. No Node process execution tool. |

The Rust worker focuses on Chromium reads and forms. The Python service client and hosted workflow API retain their existing, narrower operation lists.

## Use the upstream interfaces

For trusted Node apps, `webpilot-cli/playwright` re-exports Playwright 1.66.1, including its default export, named exports and types. Existing tests can use the Playwright Test runner through `wpilot test`. Import the optional `pilot` fixture from `webpilot-cli/test` to mix native assertions with checked actions.

```sh
npx wpilot playwright --help
npx wpilot playwright-cli --help
npx wpilot playwright-mcp --help
```

These entry points run the upstream Playwright CLI, its `cli` command and its `mcp` command respectively. Microsoft also publishes [Playwright CLI](https://github.com/microsoft/playwright-cli) and [Playwright MCP](https://github.com/microsoft/playwright-mcp) separately. To match those releases exactly, install them in the same project and specify `--standalone` immediately after the subcommand.

```sh
npm install @playwright/cli@0.1.27 @playwright/mcp@0.0.88
npx wpilot playwright-cli --standalone --help
npx wpilot playwright-mcp --standalone --caps=vision,pdf,devtools
```

The [compatibility check](../scripts/parity52.mjs) compares module identity, CLI help with 100 commands and MCP discovery with 25 default or 45 expanded tools against the corresponding installed runtime. The standalone and bundled releases can differ in tool definitions, including the network request schema. Discovery verifies the definitions, without executing every possible command or flag combination.

**Choose the trust boundary before launching.** These upstream modes use Playwright’s full permissions, separate sessions and their own configuration. They bypass Webpilot workflow restrictions. Only a local operator can select them at startup. Keep untrusted tasks on a restricted service. `wpilot --mcp` uses Webpilot’s own tool schemas and leaves arbitrary page evaluation disabled by default.

## Launch a device

Install the browser that the device uses. Playwright's iPhone presets normally select WebKit. Explicit engine and viewport settings override preset defaults.

```sh
wpilot install --browser webkit
wpilot install --browser firefox
wpilot doctor --browser firefox
wpilot --session phone --device "iPhone 13" --timezone Asia/Kolkata --locale en-IN open https://example.org
wpilot --session phone media '{"colorScheme":"dark","reducedMotion":"reduce"}'
wpilot --session phone close
```

Set launch options when starting a named session. Other calls use its original context. The CLI takes `--geolocation LAT,LON` and `--geolocation-origin https://example.org`. A device name must match a Playwright [device descriptor](https://playwright.dev/docs/emulation). On macOS the bundled Firefox process receives a separate temporary app-data home to avoid depending on access to a personal profile. See the [upstream Firefox launch issue](https://github.com/microsoft/playwright/issues/42768).

```ts
import { Webpilot } from "webpilot-cli";

const pilot = await Webpilot.launch({
  browser: "chromium",
  device: "Pixel 5",
  timezoneId: "Asia/Kolkata",
  geolocation: { latitude: 19.076, longitude: 72.878 },
  geolocationOrigin: "https://example.org",
});
try {
  await pilot.open("https://example.org");
  const heading = await pilot.withPage(page => page.locator("h1").innerText());
  console.log(heading);
} finally {
  await pilot.close();
}
```

`withPage` schedules a trusted Node callback with the selected Playwright Page on the session's input queue. Use it for frames, WebSockets, custom response handlers, large file streams and other native APIs. Await all work inside the callback. Calling queued pilot methods from inside that callback will wait on the callback itself. Never forward an arbitrary function from an untrusted agent to this interface. Code with a Page can access its context and browser, including other contexts in a shared pool.

Use `Webpilot.fromPage(page)` to work inside your existing Playwright setup. Close the wrapper when finished. The original owner keeps responsibility for closing the browser and context. Use sound isolation between tenants, including separate processes or hosts for untrusted code.

For viewport input, send `pointer` events such as `{"events":[{"action":"click","x":50,"y":80,"count":2}]}`. Use `button:"right"` for context menus. A `keyboard` sequence can combine `press`, `insert`, `down` and `up`. Pair held inputs within one call. Input dispatch returns `ok`. Verify the page outcome separately.

## Save files and inspect a run

```sh
wpilot --session report --artifacts ./private-runs open https://example.org
wpilot --session report trace '{"action":"start"}'
wpilot --session report video '{"action":"start"}'
wpilot --session report refresh
wpilot --session report pdf '{"origin":"https://example.org","format":"A4"}' --save report.pdf
wpilot --session report video '{"action":"stop"}'
wpilot --session report trace '{"action":"stop"}'
wpilot --session report close
```

Run `wpilot show-trace` with the trace path under `./private-runs`. For Node, set `artifactsDir` and call `pilot.request({ op: "trace", action: "start" })` and the matching stop operation. Read the relative artifact name and byte count from the stop receipt. Recording is opt-in, with one active trace and one active video per session and 32 start attempts in total. The wrapper limits each capture to two minutes and checks finalized outputs against 32 MiB per file and 128 MiB per session. Set disk quotas for temporary browser writes. See [retention and cleanup](recording52.md). Traces and videos can expose private form data, tokens and page contents. Keep these directories private.

The CLI creates new files exclusively for `--save`. For large upload arguments, use `upload --file input.json` in a private directory. The file is an arguments object with base64 data. See [files and dialogs](files.md) and [network inspection](network.md).

## Author tests

Create `cart.spec.mjs` in an ESM project.

```js
import { test, expect } from "webpilot-cli/test";

test("add an item", async ({ pilot, page }) => {
  await page.setContent('<button onclick="this.textContent=\'Added\'">Add</button>');
  await pilot.click("Add", { expect: "Added" });
  await expect(page.getByRole("button")).toHaveText("Added");
  await expect(page).toHaveScreenshot("cart.png");
});
```

The test runner uses Playwright Test directly. Provision Chromium before running it.

```sh
wpilot install --browser chromium
wpilot test cart.spec.mjs --update-snapshots
wpilot test cart.spec.mjs --reporter=html --trace=retain-on-failure
wpilot show-report
```

Review and commit the first baseline. In CI run without `--update-snapshots`. See the [runner fixture](../tests/runner/parity.pw.mjs) and the [intentional change check](../scripts/visual52.mjs).

## MCP permissions

Start with `wpilot --mcp --compact`. Use `web_help` for schemas and `web_step` to call an operation. Standard mode exposes individual `web_*` tools. Enable only the flags a trusted local project needs.

- `--allow-routes` enables exact request rules, console text and small response projections. It blocks service workers for a new standalone context. Scrubbing cannot identify every secret.
- `--artifacts DIR` enables video and trace recording. The client cannot supply a file path in a recording action.
- `--allow-mcp-eval` grants arbitrary JavaScript in the page. For example, call `web_eval` with `{"expression":"document.title"}`. The page can make authenticated requests and read data. Never run page-supplied expressions or enable this flag in untrusted sessions. An evaluation timeout closes the affected tab. A 64 KiB reply limit applies after evaluation and serialization. Use OS memory limits for untrusted pages.

The HTTP MCP server excludes all three grants. For hosted workflows use the existing tenant and destination allowlists. File, recording, network and raw input actions require individual calls outside the batch executor.
