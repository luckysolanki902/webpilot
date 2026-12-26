// Reuse the public-demo targets, direct Playwright controls and outcome checks.
// Each user gets a fresh context. No form submits, shared accounts or retries.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  suite as previous,
  scenarios,
  direct,
  verifyAction,
} from "./sdk52.mjs";
import { order } from "./sdk-drivers.mjs";
import {
  accounting,
  clients,
  provenance,
  reportPath,
  validateVersion,
  series,
  current,
} from "./sdk-series.mjs";

// sdk52 sets the six-wave default before sdk4 reads its environment.
const { runComparison, metrics, writeComparison } = await import("./sdk4.mjs");
const root = createRequire(new URL("../package.json", import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const suite = {
  ...previous,
  choices: ["5.2-compact", series + "-compact", "Playwright-native"],
  accounting,
  provenance,
  baseline: resolve(process.env.WEBPILOT52 || "bench/node_modules/webpilot52"),
  baselineVersion: "5.2.0",
  candidateVersion: series + ".",
  entry: import.meta.url,
  output: reportPath("public"),
};
const tasks = [
  ...scenarios.map(({ url, step }) => ({ url, step, name: step.op })),
  { ...scenarios.find((s) => s.step.op === "pdf"), name: "matched-pdf" },
];
const plan = Array.from({ length: 6 }, (_, round) =>
  tasks.flatMap((_, i) => {
    const task = tasks[(round + i) % tasks.length];
    return order(clients, tasks.indexOf(task), round).map((client) => ({
      round,
      client,
      task: task.name,
    }));
  }),
).flat();
const digest = (data) => createHash("sha256").update(data).digest("hex");
const now = () => performance.now();
const ms = (start) => +(now() - start).toFixed(3);
const timeout = 15000;
async function matched(page) {
  const margin = { top: "1cm", bottom: "1cm", left: "1cm", right: "1cm" };
  const bytes = await page.pdf({ format: "Letter", margin, tagged: true });
  return JSON.stringify({
    name: "page.pdf",
    bytes: bytes.length,
    sha256: digest(bytes),
    base64: bytes.toString("base64"),
  });
}
function summarize(rows) {
  return tasks.flatMap(({ name: task }) =>
    clients.map((client) => {
      const tried = rows.filter((r) => r.task === task && r.client === client);
      const good = tried.filter((r) => r.pass);
      const times = (k) => metrics(good.map((r) => r[k]));
      return {
        task,
        client,
        attempted: tried.length,
        verified: good.length,
        openMs: times("openMs"),
        actionMs: times("actionMs"),
        verifyMs: times("verifyMs"),
      };
    }),
  );
}
async function actions() {
  const candidate = root("./package.json").version;
  const base = pathToFileURL(resolve(suite.baseline, "dist/sdk.js"));
  const baseline = read(resolve(suite.baseline, "package.json")).version;
  const playwright = root("playwright/package.json").version;
  assert.equal(baseline, suite.baselineVersion);
  assert(candidate.startsWith(suite.candidateVersion));
  assert.equal(
    createRequire(base)("playwright/package.json").version,
    playwright,
  );
  const modules = [await import(base.href), await import("../dist/sdk.js")];
  const pools = modules.map(
    ({ BrowserPool }) =>
      new BrowserPool({
        capacity: 1,
        timeout,
        sandbox: true,
        ...accounting,
      }),
  );
  const browser = await root("playwright").chromium.launch({
    chromiumSandbox: true,
  });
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
    timeout,
    tasks: tasks.map(({ name, url }) => ({ name, url })),
    note: "Fresh contexts, post-load action timer, independent verification afterward. The matched PDF includes 1 cm margins, accessibility tags, digest and base64. The default PDF uses each client's own settings. No submissions or retries.",
  };
  const rows = [];
  try {
    for (const sample of plan) {
      const { step, url } = tasks.find((t) => t.name === sample.task);
      const command = { ...step, origin: new URL(url).origin };
      const row = { ...sample, pass: false };
      let sdk,
        context,
        page,
        stage = "setup";
      try {
        const pool = pools[clients.indexOf(sample.client)];
        if (pool) sdk = await pool.acquire();
        else {
          context = await browser.newContext({
            viewport: { width: 1440, height: 900 },
          });
          context.setDefaultTimeout(timeout);
        }
        stage = "open";
        const opening = now();
        if (sdk) {
          await sdk.open(url, { snapshot: false });
          page = sdk.engine.current;
        } else {
          page = await context.newPage();
          await page.goto(url, { waitUntil: "domcontentloaded" });
        }
        await page.waitForLoadState("load", { timeout });
        row.openMs = ms(opening);
        assert.equal(page.url(), url);
        const matching = sample.task === "matched-pdf";
        stage = "action";
        const start = now();
        const result = sdk
          ? await sdk.request(command)
          : matching
            ? await matched(page)
            : await direct(page, command);
        row.actionMs = ms(start);
        stage = "verify";
        const verifying = now();
        if (sdk) assert.equal(result.status, "verified");
        let bytes = result;
        if (step.op === "pdf") {
          if (sdk || matching) {
            const receipt = JSON.parse(sdk ? result.text : result);
            bytes = Buffer.from(receipt.base64, "base64");
            assert.equal(bytes.length, receipt.bytes);
            assert.equal(digest(bytes), receipt.sha256);
          }
          row.bytes = bytes.length;
          row.pages = bytes
            .toString("latin1")
            .match(/\/Type\s*\/Page\b/g)?.length;
          row.tagged = bytes.includes("/StructTreeRoot");
          assert(row.pages > 0);
          if (matching) assert(row.tagged);
        }
        await verifyAction(page, url, step, bytes);
        row.verifyMs = ms(verifying);
        row.pass = true;
      } catch {
        row.error = stage;
      } finally {
        await sdk?.close();
        await context?.close();
      }
      console.log(
        row.round,
        row.client,
        row.task,
        row.pass ? row.actionMs : row.error,
      );
      rows.push(row);
    }
  } finally {
    await Promise.all([browser.close(), ...pools.map((p) => p.close())]);
  }
  return { meta, rows, summary: summarize(rows) };
}
function checkActions(report) {
  const { meta, rows, summary } = report;
  validateVersion(meta);
  assert.deepEqual(
    meta.tasks,
    tasks.map(({ name, url }) => ({ name, url })),
  );
  assert.equal(rows.length, plan.length);
  rows.forEach(
    (
      {
        round,
        client,
        task,
        openMs,
        actionMs,
        verifyMs,
        pass,
        error,
        pages,
        tagged,
        bytes,
        ...rest
      },
      i,
    ) => {
      assert.deepEqual({ round, client, task, ...rest }, plan[i]);
      assert.equal(typeof pass, "boolean");
      if (!pass) {
        assert(["setup", "open", "action", "verify"].includes(error));
        return;
      }
      assert(!error);
      for (const v of [openMs, actionMs, verifyMs])
        assert(Number.isFinite(v) && v >= 0);
      if (task.endsWith("pdf")) {
        assert(
          Number.isInteger(pages) &&
            pages > 0 &&
            Number.isInteger(bytes) &&
            bytes > 1024,
        );
        assert.equal(typeof tagged, "boolean");
        if (task === "matched-pdf") assert(tagged);
      }
    },
  );
  for (let round = 0; round < 6; round++) {
    const pages = rows
      .filter((r) => r.round === round && r.pass && r.task === "matched-pdf")
      .map((r) => r.pages);
    assert(
      new Set(pages).size <= 1,
      "Different page counts in matched PDF trial",
    );
  }
  assert.deepEqual(summary, summarize(rows));
  console.log("Validated", rows.length, "action attempts");
  if (rows.some((r) => !r.pass)) process.exitCode = 1;
}

const mode = process.argv[2];
if (mode === "--check") {
  assert(
    !process.env.RESULTS && !process.env.ACTION_RESULTS,
    "Unset custom report paths for the archived comparison",
  );
  const files = ["public", "repeat", "actions", "libraries", "phases"].map(
    reportPath,
  );
  const [first, repeat, action, library, phases] = files.map(read);
  const runs = [first.meta, repeat.meta, action.meta];
  for (const meta of runs) validateVersion(meta);
  if (current) assert.equal(phases.tokenAccounting, "exact");
  assert.equal(new Set(runs.map((r) => r.date)).size, runs.length);
  for (const key of [
    "node",
    "platform",
    "arch",
    "browser",
    "baseline",
    "candidate",
    "playwright",
    "timeout",
  ])
    assert(
      runs.every((r) => r[key] && r[key] === runs[0][key]),
      key,
    );
  for (const [i, r] of [first, repeat].entries()) {
    await runComparison({ ...suite, report: files[i] });
    assert.equal(r.meta.capacity, 2);
    assert.equal(r.meta.warmWaves, 6);
    assert.equal(r.meta.warmPages, 0);
    assert.equal(r.meta.compactReceipts, true);
    if (r.bursts.some((b) => b.rows.some((row) => !row.pass)))
      process.exitCode = 1;
  }
  checkActions(action);
  for (const key of ["baseline", "candidate", "playwright"])
    assert.equal(library.meta.versions[key], first.meta[key]);
  assert(library.meta.browser.includes(first.meta.browser));
  assert.equal(library.meta.rounds, 8);
  assert.equal(library.meta.formsOnly, false);
  for (const key of [
    "node",
    "platform",
    "arch",
    "browser",
    "candidate",
    "playwright",
  ])
    assert.equal(phases[key], first.meta[key]);
  for (const key of ["node", "platform", "arch", "timeout"])
    assert.equal(library.meta[key], first.meta[key]);
  assert.equal(phases.rows.length, 18);
  for (const [i, row] of phases.rows.entries()) {
    assert.equal(row.round, Math.floor(i / 3));
    assert.equal(row.op, scenarios[(i + row.round) % 3].step.op);
    assert(row.total > 0);
    for (const [name, value] of Object.entries(row))
      if (name !== "op") assert(Number.isFinite(value) && value >= 0);
  }
} else {
  if (!process.send) mkdirSync("bench/runs", { recursive: true });
  if (mode === "--actions") {
    const file = process.env.ACTION_RESULTS || reportPath("actions");
    writeComparison(file, await actions());
    checkActions(read(file));
  } else await runComparison(suite);
}
