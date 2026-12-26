# Webpilot | Multitasking in Chromium

A page still has one keyboard focus and a shared selection. Webpilot keeps pointer and keyboard work ordered. A group of independent edits can have several validations in flight at once. Reads can use fresh browser contexts in parallel. The caller supplies dependencies and evidence of success. Webpilot does not infer a site's business rules.

## Fill a form in one request

Pass the example as one JSON line to `webpilot --agent`. For CLI arguments save the object **without** op as fields.json and run `wpilot --session demo fill_form --file fields.json` after opening a page. For MCP call `web_fill_form` with the same arguments. Compact clients call web_step with op and args. All six operations are also available in a reusable run file.

```json
{"op":"fill_form","groups":[{"fields":[{"label":"Country","kind":"select","value":"India"}],"until":["Cities ready"]},{"fields":[{"label":"City","value":"Pune"},{"label":"Contact","value":"Example"},{"label":"Ready","kind":"checkbox","value":true}]}],"stableMs":300,"timeout":8000}
```

Use exactly one label, HTML fieldName or numeric elementId per field. Use option labels for single selects and booleans for checkboxes. Up to 32 fields must already exist and be visible in the main document. The planner pins nodes and checks for collisions and different form owners before editing. Unsupported controls, cross-frame forms, radio groups, dynamic replacement and rich text need separate steps. When a selector creates new fields, split the workflow and take a fresh snapshot.

Group independent fields only. Ordered groups wait for earlier values and any new exact visible receipts in until. Receipts must remain visible through the final check. Field verification checks DOM values, native validity and aria-invalid. The final group requires stability across polls for 100 ms by default. Prefer an explicit durable receipt for asynchronous validation. No submission is issued. Some pages autosave on every edit.

Results identify the checked prefix, unconfirmed attempts and skipped suffix by input order. These are checkpoints, not durable saves. Inspect the page after uncertainty. To resume, construct a new plan with the confirmed fields in the first group marked `"verifyOnly":true`. Webpilot checks this prefix and any specified receipts without redispatching those edits. A mismatch stops the plan. Put only remaining authorized edits in later groups. Never blindly replay a write. Keep values out of version control, logs and command histories.

## Native text input in 3.1

If you already know the HTML names, start with a navigation using `snapshot: false`. This example is a JSON Lines session for the Selenium demo.

```jsonl
{"op":"navigate","url":"https://www.selenium.dev/selenium/web/web-form.html","snapshot":false}
{"op":"fill_form","fast":true,"stableMs":0,"groups":[{"fields":[{"fieldName":"my-text","value":"Pilot"},{"fieldName":"my-textarea","value":"Draft"}]}]}
```

The Node SDK also provides [fillNamed](apps.md#known-forms). Existing calls without `fast` retain the normal planner. Requesting fast mode adds a path to the receipt.

- **cdp** uses an isolated Chromium execution world to pin one group of unique named text, email, URL, search or telephone inputs and textareas. It checks visibility, identity, focus, form ownership and keyed records. Chromium inserts the text in order. An input event must reach the expected field. Each subsequent write checks prior values. Final verification reads every field back. An explicit aria-busy state on the control or an ancestor delays progress.
- **batch** is an [SDK-only opt-in](apps.md#synchronous-forms-you-own) for immediate verification on exact origins. Its cancelable beforeinput event is synthetic. Keep CDP for sites that need trusted beforeinput events.
- **playwright** handles unsupported shapes such as empty strings, checkboxes, selectors by label or reference, multi-group workflows, explicit receipts, selects, passwords and pages with frames or open shadow roots. The fallback keeps the existing locator and actionability rules. Choosing it happens before any native edit. Missing, ambiguous or changed targets can stop the operation.

Keep the default 100 ms verification window when validation may be delayed. The benchmark uses `stableMs: 0` for immediate checks. Both modes can miss later changes outside the observation period. Fast mode never retries an uncertain write. If a native browser command outlives the deadline or cancellation by 250 ms, Webpilot requests tab closure. Inspect application state before resuming. Never log form payloads or sensitive page output.

## Search independent pages

```json
{"op":"parallel_read","concurrency":2,"tasks":[{"url":"https://quotes.toscrape.com/","contains":"Login"},{"url":"https://books.toscrape.com/","contains":"Travel"}],"budget":32,"timeout":20000}
```

The pool allows 1–4 concurrent workers, default 3, up to 12 tasks. Every page has a fresh context without session cookies, page JavaScript or service workers. Routing requests only top-level GET documents. Scripts, styling and other resources may be unavailable. Matches are case sensitive against whitespace-normalized body text. Each snippet gets its own token budget. Results retain input order. A miss or error produces an unconfirmed aggregate. With `firstMatch:true`, the first matching candidate wins and outstanding pages are closed. A skipped entry may already have sent a request. Use only trusted, independent, side-effect-free URLs. Redirects and GET handlers can produce effects, and the host network remains reachable. This is bounded speculation over supplied alternatives.

## Edit and check

- **drag** takes a moves array with from and to numeric refs and an exact new visible expect string per move. Up to 12 moves execute in order. Inspect after an unconfirmed move. Completed edits are not rolled back.
- **gesture** takes a unique CSS surface and paths in CSS pixels relative to its bounding box. The mouse supports one path. Chromium touch uses up to five coordinated contacts and ten interpolation steps. Inspect a screenshot first. The app may interpret touches as pan, zoom or selection. A sampled hit test cannot prevent all layout races.
- **site_tools** lists experimental WebMCP tools. Set WEBPILOT_WEBMCP on the server or daemon to a comma-separated list of trusted exact origins before launching. Leave unset for default off. **site_call** requires origin, tool, input and an expected new visible receipt. Origin permission covers every tool on that origin. Inspect tool effects before invocation. Tool definitions and returned page text are untrusted. Receipts cannot prove server-side success.

```json
{"op":"drag","moves":[{"from":4,"to":9,"expect":"Item moved"}]}
{"op":"gesture","surface":"canvas","device":"touch","paths":[{"from":{"x":40,"y":60},"to":{"x":90,"y":60}},{"from":{"x":180,"y":60},"to":{"x":230,"y":60}}],"expect":{"pixels":[{"x":90,"y":60,"rgba":[0,0,0,255]}]}}
{"op":"site_tools"}
{"op":"site_call","origin":"https://editor.example","tool":"align","input":{"ids":["a","b"]},"expect":"Aligned"}
```

Pixel conditions use backing-store coordinates on readable 2D canvases. Supply up to 32 exact RGBA samples. Choose anchors that change and verify every relevant object. For WebGL, blocked canvas reads or custom editors, use a text receipt and inspect screenshots. These operations do not provide autonomous object recognition, cloud document access or native Canva or Slides integrations. No private design was accessed.

## Live benchmarks

[Compare complete workflows](benchmarks.md) with Playwright, Puppeteer and Agent Browser. The guide separates browser-library timings from agent calls, including the cost of verification and the size of tool replies.
