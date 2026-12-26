// Loopback cold, warm and reserved-page profile. Each round starts a new
// browser process, then repeats the same open and read in a fresh context.
// "Cold" means a new browser with OS file caches warm, not a rebooted machine.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";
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
const states = ["cold", "warm", "reserved"];
const rounds = Number(process.env.ROUNDS ?? 24);
assert(Number.isInteger(rounds) && rounds >= 3 && rounds <= 100);
const viewport = { width: 1440, height: 900 };

function summarize(rows) {
  return clients.map((client) => {
    const tried = rows.filter((r) => r.client === client);
    const good = tried.filter((r) => r.pass);
    return {
      client,
      attempted: tried.length,
      verified: good.length,
      ...Object.fromEntries(
        [...states, "idleMiB", "reservedMiB"].map((k) => [
          k,
          metrics(good.map((r) => r[k])),
        ]),
      ),
    };
  });
}
// Browser processes only. RSS counts shared pages in every process.
function browserMemory() {
  const rows = execFileSync("ps", ["-Ao", "pid=,ppid=,rss="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number));
  const ids = new Set([process.pid]);
  for (let size = 0; size !== ids.size;) {
    size = ids.size;
    for (const [pid, parent] of rows) if (ids.has(parent)) ids.add(pid);
  }
  ids.delete(process.pid);
  const total = rows.reduce((sum, [p, , kb]) => sum + (ids.has(p) ? kb : 0), 0);
  return +(total / 1024).toFixed(1);
}
function webpilot({ BrowserPool }) {
  return () => {
    const pool = new BrowserPool({
      capacity: 2,
      warmPages: 1,
      sandbox: true,
      timeout: 15000,
      ...accounting,
    });
    return {
      async visit(url) {
        const s = await pool.acquire();
        await s.open(url, { snapshot: false });
        const { text } = await s.extract({ selector: "h1", full: true });
        return [text, () => s.close()];
      },
      reserve: () => pool.prime(),
      close: () => pool.close(),
    };
  };
}
function direct({ chromium }) {
  return () => {
    let launch, spare;
    const page = async () => {
      const browser = await (launch ??= chromium.launch({
        chromiumSandbox: true,
      }));
      return (await browser.newContext({ viewport })).newPage();
    };
    return {
      async visit(url) {
        const p = spare ?? (await page());
        spare = undefined;
        await p.goto(url, { waitUntil: "domcontentloaded" });
        return [await p.locator("h1").innerText(), () => p.context().close()];
      },
      async reserve() {
        spare = await page();
      },
      close: async () => (await launch)?.close(),
    };
  };
}
async function measure() {
  const dir = resolve(
    process.env.WEBPILOT52 || "bench/node_modules/webpilot52",
  );
  const version = (path) => JSON.parse(readFileSync(path, "utf8")).version;
  const baseline = version(resolve(dir, "package.json"));
  const candidate = root("./package.json").version;
  validateVersion({ baseline, candidate, ...provenance });
  const base = pathToFileURL(resolve(dir, "dist/sdk.js"));
  assert.equal(
    createRequire(base)("playwright/package.json").version,
    root("playwright/package.json").version,
  );
  const make = [
    webpilot(await import(base.href)),
    webpilot(await import("../dist/sdk.js")),
    direct(root("playwright")),
  ];
  let visits = 0;
  const server = createServer((_, res) => {
    visits++;
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><h1>Ready</h1>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/start";
  const rows = [];
  async function trial(round, client) {
    const row = { round, client, pass: false };
    const driver = make[clients.indexOf(client)]();
    const before = visits;
    try {
      for (const state of states) {
        if (state === "reserved") {
          await sleep(100);
          row.idleMiB = browserMemory();
          await driver.reserve();
          await sleep(100);
          row.reservedMiB = browserMemory();
        }
        const start = performance.now();
        const [text, close] = await driver.visit(url);
        row[state] = +(performance.now() - start).toFixed(3);
        assert.equal(text, "Ready");
        await close();
      }
      assert.equal(visits - before, states.length);
      row.pass = true;
    } catch (error) {
      console.error(client, error.code ?? error.name);
    } finally {
      await driver.close();
    }
    return row;
  }
  try {
    for (const client of clients) assert((await trial(-1, client)).pass);
    for (let round = 0; round < rounds; round++)
      for (const client of order(clients, 0, round))
        rows.push(await trial(round, client));
  } finally {
    server.closeAllConnections();
    server.close();
  }
  const meta = {
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    playwright: root("playwright/package.json").version,
    baseline,
    candidate,
    ...provenance,
    rounds,
    note: "Loopback. Acquire, open and read. Cold includes a new browser process. Warm uses a fresh context in it. Reserved uses one untouched page opened during idle time.",
  };
  return { meta, summary: summarize(rows), rows };
}
function check({ meta, summary, rows }) {
  validateVersion(meta);
  assert(
    Number.isInteger(meta.rounds) && meta.rounds > 0 && meta.rounds <= 200,
  );
  assert.deepEqual(
    rows.map((r) => [r.round, r.client]),
    Array.from({ length: meta.rounds }, (_, round) =>
      order(clients, 0, round).map((client) => [round, client]),
    ).flat(),
  );
  for (const r of rows) assert.equal(typeof r.pass, "boolean");
  for (const r of rows.filter((r) => r.pass))
    for (const k of [...states, "idleMiB", "reservedMiB"])
      assert(Number.isFinite(r[k]) && r[k] >= 0);
  assert.deepEqual(summary, summarize(rows));
  console.log("Validated", rows.length, "cold and warm trials");
  if (rows.some((r) => !r.pass)) process.exitCode = 1;
}
if (process.argv[2] === "--check")
  check(
    JSON.parse(readFileSync(process.env.RESULTS || reportPath("cold"), "utf8")),
  );
else {
  mkdirSync("bench/runs", { recursive: true });
  const output = process.env.RESULTS || reportPath("cold");
  writeComparison(output, await measure());
  const report = JSON.parse(readFileSync(output, "utf8"));
  check(report);
  console.table(
    report.summary.map((s) => ({
      client: s.client,
      ...Object.fromEntries(
        [...states, "idleMiB", "reservedMiB"].map((k) => [
          k,
          `${s[k].p50.toFixed(1)} / ${s[k].p95.toFixed(1)}`,
        ]),
      ),
    })),
  );
}
