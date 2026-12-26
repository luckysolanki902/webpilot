// Diagnostic only. Time operations inside the SDK on fresh public pages.
// Use only temporary wrappers on this benchmark's own Page and CDP session.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { accounting, provenance } from "./sdk-series.mjs";
import { BrowserPool } from "../dist/sdk.js";
import { warmSession } from "../dist/core/fast.js";

const root = createRequire(new URL("../package.json", import.meta.url));
// Only method names and elapsed times may enter a report. Do not
// serialize command parameters, binding contents or response data.
const protocol = new Set([
  "Page.getFrameTree",
  "Page.createIsolatedWorld",
  "Runtime.evaluate",
  "Runtime.callFunctionOn",
  "Runtime.addBinding",
  "Runtime.removeBinding",
  "Runtime.releaseObject",
  "Page.printToPDF",
  "IO.read",
  "IO.close",
]);
const pages = [
  [
    "https://www.selenium.dev/selenium/web/web-form.html",
    {
      op: "upload",
      selector: 'input[type="file"]',
      files: [{ name: "draft.txt", mimeType: "text/plain", base64: "YWJj" }],
    },
  ],
  [
    "https://the-internet.herokuapp.com/javascript_alerts",
    {
      op: "dialog",
      selector: 'button[onclick="jsPrompt()"]',
      kind: "prompt",
      message: "I am a JS prompt",
      accept: true,
      promptText: "Webpilot demo",
    },
  ],
  [
    "https://quotes.toscrape.com/",
    { op: "pdf", format: "Letter", includeBase64: true },
  ],
];
const pool = new BrowserPool({
  capacity: 1,
  sandbox: true,
  ...accounting,
  timeout: 15000,
});
const rows = [];
let browser;
try {
  for (let round = 0; round < 6; round++) {
    for (let i = 0; i < pages.length; i++) {
      const [url, command] = pages[(i + round) % pages.length];
      await pool.use(async (pilot) => {
        await pilot.open(url, { snapshot: false });
        const page = pilot.engine.current;
        await page.waitForLoadState("load");
        assert.equal(page.url(), url);
        browser ??= page.context().browser().version();
        const row = { round, op: command.op };
        const timed = async (name, fn) => {
          const start = performance.now();
          const out = await fn();
          row[name] = +((row[name] ?? 0) + performance.now() - start).toFixed(
            3,
          );
          return out;
        };
        const session = warmSession(page);
        assert.ok(session);
        const send = session.send.bind(session);
        const select = page.mainFrame().$.bind(page.mainFrame());
        session.send = (name, ...args) =>
          protocol.has(name)
            ? timed(name, () => send(name, ...args))
            : send(name, ...args);
        page.mainFrame().$ = async (...args) => {
          const handle = await timed("lookup", () => select(...args));
          assert.ok(handle);
          for (const name of [
            "evaluate",
            "ownerFrame",
            "click",
            "setInputFiles",
          ]) {
            const old = handle[name].bind(handle);
            handle[name] = (...a) =>
              timed(name === "click" && a[0]?.trial ? "trial" : name, () =>
                old(...a),
              );
          }
          return handle;
        };
        const receipt = await timed("total", () =>
          pilot.request({ ...command, origin: new URL(url).origin }),
        );
        assert.equal(receipt.status, "verified");
        assert.equal(page.url(), url);
        if (command.op === "pdf") {
          const output = JSON.parse(receipt.text);
          const bytes = Buffer.from(output.base64, "base64");
          assert(bytes.subarray(-64).includes("%%EOF"));
          assert.equal(
            createHash("sha256").update(bytes).digest("hex"),
            output.sha256,
          );
          row.bytes = bytes.length;
        } else if (command.op === "dialog") {
          assert.equal(
            (await page.locator("#result").innerText()).trim(),
            "You entered: Webpilot demo",
          );
        } else {
          assert.equal(
            await page
              .locator(command.selector)
              .evaluate((input) => input.files[0].text()),
            "abc",
          );
        }
        rows.push(row);
      });
    }
  }
} finally {
  await pool.close();
}
console.log(
  JSON.stringify(
    {
      date: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      browser,
      candidate: root("./package.json").version,
      ...provenance,
      playwright: root("playwright/package.json").version,
      rows,
    },
    null,
    2,
  ),
);
