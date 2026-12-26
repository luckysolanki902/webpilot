// Loopback-only phase profile. Public sites measure what a user waits for.
// This removes network noise to attribute time to each client's own work.
// Fresh context per trial, interleaved clients, no retries or submissions.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { order } from "./sdk-drivers.mjs";
import {
  accounting,
  clients,
  provenance,
  reportPath,
  validateVersion,
} from "./sdk-series.mjs";
import { metrics, writeComparison } from "./sdk4.mjs";

const root = createRequire(new URL("../package.json", import.meta.url));
const phases = [
  "acquire",
  "open",
  "read",
  "fill",
  "upload",
  "prompt",
  "pdf",
  "follow",
  "close",
];
const checking = process.argv[2] === "--check";
const rounds = Number(process.env.ROUNDS ?? 60);
assert(Number.isInteger(rounds) && rounds >= 6 && rounds <= 200);
const timeout = 15000;
const viewport = { width: 1440, height: 900 };
const digest = (data) => createHash("sha256").update(data).digest("hex");
const html = `<!doctype html><title>Draft</title><h1>Profile</h1>
<form><input name="first"><input name="last"><textarea name="note"></textarea></form>
<input type="file" id="file"><button id="ask" onclick="window.answer=prompt('Name?')">Ask</button>
<a href="/next">Next</a>${"<p>Synthetic paragraph for a small document.</p>".repeat(40)}`;
const fields = { first: "Ada", last: "Demo", note: "Synthetic draft" };
const file = { name: "draft.txt", mimeType: "text/plain", base64: "YWJj" };

function summarize(rows) {
  return clients.map((client) => {
    const tried = rows.filter((r) => r.client === client);
    const good = tried.filter((r) => r.pass);
    const of = (k) => metrics(good.map((r) => r[k]));
    return {
      client,
      attempted: tried.length,
      verified: good.length,
      ...Object.fromEntries(phases.map((k) => [k, of(k)])),
      total: of("total"),
    };
  });
}
function sdkDriver(pool) {
  let s;
  const run = async (command) =>
    assert.equal((await s.request(command)).status, "verified");
  return {
    async acquire() {
      s = await pool.acquire();
    },
    async open(url) {
      await s.open(url, { snapshot: false });
      return s.engine.current;
    },
    read: async () => (await s.extract({ selector: "h1", full: true })).text,
    fill: async () =>
      assert.equal(
        (await s.fillNamed(fields, { stableMs: 0 })).status,
        "verified",
      ),
    upload: (origin) =>
      run({ op: "upload", origin, selector: "#file", files: [file] }),
    prompt: (origin) =>
      run({
        op: "dialog",
        origin,
        selector: "#ask",
        kind: "prompt",
        message: "Name?",
        accept: true,
        promptText: "demo",
      }),
    async pdf(origin) {
      const reply = await s.request({
        op: "pdf",
        origin,
        format: "Letter",
        includeBase64: true,
      });
      return JSON.parse(reply.text);
    },
    follow: async (url) =>
      assert.equal(
        (await s.click("Next", { role: "link", expect: { url } })).status,
        "verified",
      ),
    close: () => s?.close(),
  };
}
function directDriver(browser) {
  let context, page;
  return {
    async acquire() {
      context = await browser.newContext({ viewport });
      context.setDefaultTimeout(timeout);
    },
    async open(url) {
      page = await context.newPage();
      await page.goto(url, { waitUntil: "domcontentloaded" });
      return page;
    },
    read: () => page.locator("h1").innerText(),
    async fill() {
      for (const [name, value] of Object.entries(fields))
        await page.locator(`[name="${name}"]`).fill(value);
      const values = await page.evaluate(
        (names) => names.map((n) => document.getElementsByName(n)[0].value),
        Object.keys(fields),
      );
      assert.deepEqual(values, Object.values(fields));
    },
    upload: () =>
      page.locator("#file").setInputFiles({
        name: file.name,
        mimeType: file.mimeType,
        buffer: Buffer.from(file.base64, "base64"),
      }),
    async prompt() {
      const answered = page.waitForEvent("dialog").then(async (d) => {
        assert.equal(d.message(), "Name?");
        await d.accept("demo");
      });
      await Promise.all([answered, page.locator("#ask").click()]);
    },
    async pdf() {
      // Match Webpilot's margins, tagging, digest and encoding.
      const cm = "1cm";
      const bytes = await page.pdf({
        format: "Letter",
        tagged: true,
        margin: { top: cm, bottom: cm, left: cm, right: cm },
      });
      return {
        bytes: bytes.length,
        sha256: digest(bytes),
        base64: bytes.toString("base64"),
      };
    },
    async follow(url) {
      await Promise.all([
        page.waitForURL(url, { waitUntil: "domcontentloaded" }),
        page.getByRole("link", { name: "Next", exact: true }).click(),
      ]);
    },
    close: () => context?.close(),
  };
}

async function measure() {
  const dir = resolve(
    process.env.WEBPILOT52 || "bench/node_modules/webpilot52",
  );
  const base = pathToFileURL(resolve(dir, "dist/sdk.js"));
  const version = (path) => JSON.parse(readFileSync(path, "utf8")).version;
  const baseline = version(resolve(dir, "package.json"));
  const candidate = root("./package.json").version;
  const playwright = root("playwright/package.json").version;
  validateVersion({ baseline, candidate, ...provenance });
  assert.equal(
    createRequire(base)("playwright/package.json").version,
    playwright,
  );
  const server = createServer((_, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(html);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const pools = [];
  for (const module of [
    await import(base.href),
    await import("../dist/sdk.js"),
  ])
    pools.push(
      new module.BrowserPool({
        capacity: 2,
        timeout,
        sandbox: true,
        ...accounting,
      }),
    );
  const browser = await root("playwright").chromium.launch({
    chromiumSandbox: true,
  });
  const drivers = () => [...pools.map(sdkDriver), directDriver(browser)];
  const rows = [];
  async function trial(round, client) {
    const d = drivers()[clients.indexOf(client)];
    const row = { round, client, pass: false };
    const timed = async (name, work) => {
      const start = performance.now();
      const value = await work();
      row[name] = +(performance.now() - start).toFixed(3);
      return value;
    };
    let stage;
    const step = (name, work) => {
      stage = name;
      return timed(name, work);
    };
    try {
      await step("acquire", d.acquire);
      const page = await step("open", () => d.open(origin + "/start"));
      assert.equal(await step("read", d.read), "Profile");
      await step("fill", d.fill);
      await step("upload", () => d.upload(origin));
      await step("prompt", () => d.prompt(origin));
      const state = await page.evaluate(async () => [
        Array.from(document.querySelector("form").elements, (e) => e.value),
        await document.querySelector("#file").files[0].text(),
        window.answer,
      ]);
      assert.deepEqual(state, [Object.values(fields), "abc", "demo"]);
      const pdf = await step("pdf", () => d.pdf(origin));
      const bytes = Buffer.from(pdf.base64, "base64");
      assert.equal(bytes.length, pdf.bytes);
      assert.equal(digest(bytes), pdf.sha256);
      assert(bytes.subarray(-64).includes("%%EOF"));
      await step("follow", () => d.follow(origin + "/next"));
      assert.equal(page.url(), origin + "/next");
      await step("close", d.close);
      row.total = +phases.reduce((sum, k) => sum + row[k], 0).toFixed(3);
      row.pass = true;
    } catch (error) {
      row.error = stage;
      console.error(client, stage, error.code ?? error.name);
      await Promise.resolve(d.close()).catch(() => {});
    }
    return row;
  }
  try {
    // One discarded trial per client launches browsers and warms code paths.
    for (const client of clients) assert((await trial(-1, client)).pass);
    for (let round = 0; round < rounds; round++)
      for (const client of order(clients, 0, round))
        rows.push(await trial(round, client));
  } finally {
    await Promise.all([browser.close(), ...pools.map((p) => p.close())]);
    server.closeAllConnections();
    server.close();
  }
  const meta = {
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    browser: browser.version(),
    playwright,
    baseline,
    candidate,
    ...provenance,
    rounds,
    timeout,
    note: "Loopback fixture. Fresh context per trial after one discarded warm-up per client. Fill has no stability window. PDF output settings match. Independent checks run outside phase timers.",
  };
  return { meta, summary: summarize(rows), rows };
}
function check({ meta, summary, rows }) {
  validateVersion(meta);
  assert(
    Number.isInteger(meta.rounds) && meta.rounds > 0 && meta.rounds <= 200,
  );
  const plan = Array.from({ length: meta.rounds }, (_, round) =>
    order(clients, 0, round).map((client) => [round, client]),
  ).flat();
  assert.deepEqual(
    rows.map((r) => [r.round, r.client]),
    plan,
  );
  for (const r of rows) assert.equal(typeof r.pass, "boolean");
  for (const r of rows.filter((r) => r.pass))
    for (const k of [...phases, "total"])
      assert(Number.isFinite(r[k]) && r[k] >= 0);
  assert.deepEqual(summary, summarize(rows));
  console.log("Validated", rows.length, "loopback trials");
  if (rows.some((r) => !r.pass)) process.exitCode = 1;
}
if (checking)
  check(
    JSON.parse(
      readFileSync(process.env.RESULTS || reportPath("local"), "utf8"),
    ),
  );
else {
  mkdirSync("bench/runs", { recursive: true });
  const output = process.env.RESULTS || reportPath("local");
  const report = await measure();
  writeComparison(output, report);
  check(JSON.parse(readFileSync(output, "utf8")));
  console.table(
    [...phases, "total"].map((k) =>
      Object.fromEntries([
        ["phase", k],
        ...report.summary.map((s) => [
          s.client,
          s[k] && `${s[k].p50.toFixed(2)} / ${s[k].p95.toFixed(2)}`,
        ]),
      ]),
    ),
  );
}
