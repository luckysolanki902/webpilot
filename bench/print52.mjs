// Independent PDF diagnostic. Match the print layout, tagged output and receipt.
// Keep the original public comparison of default settings in sdk52.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "../dist/playwright.js";
import { BrowserPool } from "../dist/sdk.js";
const url = "https://quotes.toscrape.com/";
const pool = new BrowserPool({
  capacity: 1,
  sandbox: true,
  timeout: 15000,
  tokenAccounting: "upper-bound",
});
const browser = await chromium.launch({ chromiumSandbox: true });
const margin = { top: "1cm", bottom: "1cm", left: "1cm", right: "1cm" };
const digest = (b) => createHash("sha256").update(b).digest("hex");
const rows = [];
try {
  for (let round = 0; round < 6; round++) {
    for (const client of round % 2
      ? ["Playwright", "Webpilot"]
      : ["Webpilot", "Playwright"]) {
      let pilot, context, page;
      try {
        if (client === "Webpilot") {
          pilot = await pool.acquire();
          await pilot.open(url, { snapshot: false });
          page = pilot.engine.current;
        } else {
          context = await browser.newContext({
            viewport: { width: 1440, height: 900 },
          });
          page = await context.newPage();
          await page.goto(url, {
            waitUntil: "domcontentloaded",
            timeout: 15000,
          });
        }
        await page.waitForLoadState("load", { timeout: 15000 });
        const start = performance.now();
        let receipt;
        if (pilot) {
          const reply = await pilot.request({
            op: "pdf",
            origin: new URL(url).origin,
            format: "Letter",
            includeBase64: true,
          });
          receipt = reply.text;
        } else {
          const bytes = await page.pdf({
            format: "Letter",
            margin,
            tagged: true,
          });
          receipt = JSON.stringify({
            name: "page.pdf",
            bytes: bytes.length,
            sha256: digest(bytes),
            base64: bytes.toString("base64"),
          });
        }
        const ms = +(performance.now() - start).toFixed(3);
        const output = JSON.parse(receipt);
        const bytes = Buffer.from(output.base64, "base64");
        assert.equal(page.url(), url);
        assert(bytes.subarray(-64).includes("%%EOF"));
        assert(bytes.includes("/StructTreeRoot"));
        assert.equal(digest(bytes), output.sha256);
        assert.equal(bytes.length, output.bytes);
        const pages = bytes
          .toString("latin1")
          .match(/\/Type\s*\/Page\b/g)?.length;
        assert(pages > 0);
        rows.push({ client, round, ms, pages, bytes: bytes.length });
      } finally {
        await context?.close();
        await pilot?.close();
      }
    }
    assert.equal(rows.at(-2).pages, rows.at(-1).pages);
  }
  console.log(
    JSON.stringify(
      {
        date: new Date().toISOString(),
        browser: browser.version(),
        node: process.version,
        platform: process.platform,
        url,
        rows,
      },
      null,
      2,
    ),
  );
} finally {
  await pool.close();
  await browser.close();
}
