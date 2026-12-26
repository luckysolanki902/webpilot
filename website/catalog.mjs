import { shapes } from "../dist/core/commands.js";
import { z } from "zod";
const groups = {
  "Read and navigate":
    "navigate snapshot extract observe wait screenshot back forward refresh scroll",
  "Interact with a page":
    "click type check select press hover execute fill_form drag gesture keyboard pointer",
  "Manage tabs and tasks":
    "parallel_read tabs tab closetab newtab history stats site_tools site_call",
  "Files and prompts": "upload download pdf dialog",
  "Network and diagnostics":
    "network console wait_response route unroute trace video",
  Emulation: "resize media location",
  "Restricted commands": "close eval source",
};
const info = {
  navigate:
    "Open an HTTP(S) URL. Use snapshot false when a separate read will follow.",
  snapshot:
    "Read accessible names and references. Use diff for changes and focus to narrow the result.",
  extract: "Select text, links, forms, tables or metadata from the page.",
  observe:
    "Request a revision and optionally wait for changes after the given revision.",
  wait: "Wait for the expectation to hold before the timeout expires.",
  click:
    "Click a reference or an exact accessible name. Pass expect to verify the outcome.",
  type: "Enter text on a unique target. Use clearFirst false to append.",
  execute:
    "Fill independent fields by label. This action does not submit the form.",
  fill_form:
    "Apply ordered groups. Specify a label, elementId or fieldName per field.",
  parallel_read:
    "Read up to twelve public URLs independently without the session cookies.",
  dialog:
    "Trigger a native dialog and match its kind, message and origin before responding.",
  upload:
    "Pass one to four in-memory files under a combined 4 MiB limit. Use chooser for a picker button.",
  download:
    "Click and capture a same-origin or blob download. Request bytes explicitly.",
  pdf: "Print the selected Chromium page. The default receipt omits base64.",
  wait_response:
    "Pair a click with a new request and a matching HTTP response.",
  network: "Capture bounded request and response metadata for this tab.",
  console: "Capture browser log metadata. Text requires privileged mode.",
  route:
    "Requires operator permission. Set a same-origin mock, block or request header.",
  unroute:
    "Remove the tab's Webpilot route rules. Requires operator permission.",
  trace: "Start or stop a trace in the configured recording directory.",
  video: "Start or stop the selected page's WebM recording.",
  location:
    "Change coordinates within a session. This action cannot grant permissions.",
  close:
    "Use app.close() in the SDK. This operation is available on the CLI and MCP.",
  eval: "Requires explicit local permission. Never forward expressions from a website.",
  source: "Only available through explicitly enabled local CLI access.",
  site_call: "Call a permitted site tool once and check a new receipt.",
  site_tools:
    "Discover experimental, untrusted site tools in the current page.",
};
const schema = Object.fromEntries(
  Object.entries(shapes).map(([op, shape]) => [
    op,
    z.toJSONSchema(z.strictObject(shape)),
  ]),
);
export { schema };
function field(s) {
  if (s.enum) return s.enum.join(" / ");
  if (s.const !== undefined) return String(s.const);
  if (s.anyOf) return s.anyOf.map(field).join(" or ");
  if (s.type === "array")
    return (
      "array of " +
      field(s.items || {}) +
      (s.maxItems ? " (max " + s.maxItems + ")" : "")
    );
  if (s.type === "object" && s.properties)
    return (
      "{ " +
      Object.keys(s.properties)
        .map((k) => k + (s.required?.includes(k) ? "" : "?"))
        .join(", ") +
      " }"
    );
  return (
    (s.type ?? "value") +
    (s.minimum !== undefined ? " ≥ " + s.minimum : "") +
    (s.maximum !== undefined ? " ≤ " + s.maximum : "") +
    (s.maxLength ? " (max " + s.maxLength + " chars)" : "")
  );
}
export function catalog() {
  let out =
    "# Operation catalog\n\nBrowse " +
    Object.keys(schema).length +
    ' operations generated from the Webpilot validators. In Node, pass the operation name as `op` alongside its fields to `app.request`. In compact MCP use `web_step` with separate `op` and `args` keys. Runtime permission checks and cross-field rules apply in addition to the schema.\n\n[Download JSON schemas](/operations.json) · [SDK methods](/api/) · [MCP permissions](/browsers/#mcp-permissions)\n\n```js\nawait app.request({ op: "extract", selector: "h1", limit: 1 });\n```\n';
  const seen = new Set();
  for (const [name, ops] of Object.entries(groups)) {
    out += "\n## " + name + "\n";
    for (const op of ops.split(" ")) {
      seen.add(op);
      const s = schema[op];
      out += "\n### " + op + "\n\n" + (info[op] ?? "") + "\n\n";
      if (!Object.keys(s.properties).length) out += "No arguments.\n";
      else {
        out += "| Field | Type and bounds | Required |\n|---|---|---|\n";
        for (const [key, v] of Object.entries(s.properties))
          out +=
            "| `" +
            key +
            "` | " +
            field(v) +
            " | " +
            (s.required?.includes(key) ? "Yes" : "No") +
            " |\n";
      }
      out += "\n[Argument schema](/schemas/" + op + ".json)\n";
    }
  }
  if (seen.size !== Object.keys(schema).length)
    throw Error("Missing catalog entries");
  return out;
}
