import { Webpilot } from "../dist/sdk.js";
import { createServer } from "node:http";
import { readFileSync as read } from "node:fs";
import { resolve, extname } from "node:path";
import { once } from "node:events";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { pages, origin } from "./pages.mjs";
import { parse, split } from "../dist/cli/parser.js";
import { createHash } from "node:crypto";
const headers = JSON.parse(read("vercel.json", "utf8")).headers[0].headers;
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  const name = resolve(
    "public",
    "." + path + (path.endsWith("/") ? "index.html" : ""),
  );
  if (!name.startsWith(resolve("public") + "/"))
    return res.writeHead(403).end();
  try {
    const data = read(name);
    const type = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".json": "application/json",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    for (const { key, value } of headers) res.setHeader(key, value);
    res
      .writeHead(200, { "content-type": type[extname(name)] || "text/plain" })
      .end(data);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base =
  process.env.DOCS_ORIGIN || "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch();
  const p = await browser.newPage({
    viewport: { width: 1440, height: 930 },
    colorScheme: "light",
    permissions: ["clipboard-write", "clipboard-read"],
  });
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.url());
  });
  const start = await p.goto(base + "/");
  assert.equal(start.status(), 200);
  await p.evaluate(() => document.fonts.ready);
  if (process.env.DOCS_PREVIEW)
    await p.screenshot({ path: process.env.DOCS_PREVIEW + "-light.png" });
  const copy = p.locator("button.copy:visible").first();
  await copy.click();
  await p.getByText("Copied", { exact: true }).waitFor();
  assert(
    (await p.evaluate(() => navigator.clipboard.readText())).includes(
      "npm install",
    ),
  );
  await p.getByRole("tab", { name: "Python" }).first().click();
  assert.equal(
    await p
      .locator("[role=tab][aria-selected=true]")
      .allTextContents()
      .then((a) => a.join("/")),
    "Python/Python",
  );
  await p.keyboard.press("ArrowRight");
  assert.equal(await p.locator("article [role=tabpanel]:visible").count(), 2);
  await p.locator(".theme").click();
  assert.equal(await p.locator("html").getAttribute("data-theme"), "dark");
  await p.keyboard.press("Control+k");
  await p.getByRole("searchbox").fill("upload");
  await p.locator('.results a[href="/operations/#upload"]').first().waitFor();
  await p.keyboard.press("Enter");
  await p.waitForURL("**/operations/#upload");
  assert.equal(
    await p
      .locator("#upload")
      .innerText()
      .then((t) => t.replace("#", "").trim()),
    "upload",
  );
  await p.setViewportSize({ width: 390, height: 844 });
  await p.locator(".hamburger").click();
  await p.locator('nav a[href="/"]').click();
  await p.getByRole("tab", { name: "Node.js" }).first().click();
  if (process.env.DOCS_PREVIEW)
    await p.screenshot({ path: process.env.DOCS_PREVIEW + "-mobile.png" });
  for (const page of pages) {
    const response = await p.goto(base + page.url);
    assert.equal(response.status(), 200, page.url);
    assert.equal(await p.locator("h1").count(), 1, page.url);
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      page.url,
    );
  }
  await p.goto(base + "/benchmarks/");
  const workload = p.getByLabel("Compare a workflow");
  const options = await workload.locator("option").allTextContents();
  assert.equal(options.length, 17);
  assert.equal(
    await workload.locator("option:checked").innerText(),
    "Open and fill a form",
  );
  assert.match(
    await p.locator("[data-trial]:visible .metric-row").first().innerText(),
    /259\.43 ms/,
  );
  for (const label of options) {
    await workload.selectOption({ label });
    const visible = p.locator("[data-trial]:visible");
    assert.equal(await visible.count(), 1);
    assert.equal(
      await visible.getAttribute("data-trial"),
      String(options.indexOf(label)),
    );
    const labels = await visible
      .locator(".metric-row strong")
      .allTextContents();
    const expected = label.startsWith("Agent draft")
      ? ["Webpilot MCP", "Agent Browser"]
      : options.indexOf(label) < 3
        ? ["Webpilot 5.3", "Playwright", "Puppeteer"]
        : ["Webpilot 5.3", "Playwright"];
    assert.deepEqual(labels, expected, label);
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
  }
  await p.goto(base + "/practice/");
  const writes = [];
  p.on("request", (r) => writes.push(r.url()));
  await p.locator("#preview").click();
  assert.equal(
    await p.locator("#receipt").textContent(),
    "Enter a destination",
  );
  await p.getByLabel("Destination", { exact: true }).fill("Kyoto");
  await p.getByLabel("Travel notes", { exact: true }).fill("Window seat");
  await p.locator("#preview").click();
  assert.equal(
    await p.locator("#receipt").textContent(),
    "Draft ready for Kyoto · Window seat",
  );
  await p.locator("#reset").click();
  assert.equal(await p.locator("#receipt").textContent(), "No draft yet");
  assert.deepEqual(writes, []);
  const app = Webpilot.fromPage(p);
  try {
    const empty = await app.click("Preview draft", {
      role: "button",
      expect: { heading: "Enter a destination" },
    });
    assert.equal(empty.status, "verified");
    await app.fillNamed({ destination: "Kyoto", notes: "Window seat" });
    const outcome = await app.click("Preview draft", {
      role: "button",
      expect: { heading: "Draft ready for Kyoto · Window seat" },
    });
    assert.equal(outcome.status, "verified");
    assert.deepEqual(writes, []);
    const guide = read("public/practice/index.md", "utf8");
    const command = guide.match(
      /^wpilot --session practice (download .+) --save webpilot-receipt.txt$/m,
    );
    assert(command, "missing download example");
    const request = parse(split(command[1]));
    assert.equal(request.origin, origin);
    const result = await app.request({
      ...request,
      origin: new URL(base).origin,
      includeBase64: true,
    });
    assert.equal(result.status, "verified");
    const receipt = JSON.parse(result.text);
    const expected = read("public/practice/webpilot-receipt.txt");
    assert.equal(receipt.name, "webpilot-receipt.txt");
    assert.equal(receipt.bytes, expected.length);
    assert.equal(
      receipt.sha256,
      createHash("sha256").update(expected).digest("hex"),
    );
    assert.deepEqual(Buffer.from(receipt.base64, "base64"), expected);
  } finally {
    await app.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "Passed receipt download, copy, themes, synchronized tabs, keyboard search, mobile navigation and",
    pages.length,
    "pages",
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
