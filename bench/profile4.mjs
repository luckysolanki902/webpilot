// Local paired companion to sdk4.mjs. Run with WEBPILOT31 set to an exact
// v3.1.0 build. No provider, external network, actual accounts or submissions.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { metrics, tree } from "./sdk4.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const baseline = resolve(
  process.env.WEBPILOT31 || "bench/node_modules/webpilot31",
);
const version = (dir) =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
const api = (dir) => createRequire(join(dir, "package.json"));
const now = () => performance.now();

// 3.1 has no profile API. This fixture-only adapter supplies the same two-slot
// restore gate, preflight, one rebuild and live account verification as 4.0.
// Uses the frozen SDK's internal attach and warm hook, never the candidate SDK.
export async function legacyPool() {
  assert.equal(version(baseline), "3.1.0");
  const { chromium } = api(baseline)("playwright");
  const legacy = (file) =>
    import(pathToFileURL(join(baseline, "dist", file)).href);
  const { Webpilot, WebpilotError } = await legacy("sdk.js");
  const { warm } = await legacy("core/fast.js");
  return class {
    active = 0;
    waiting = [];
    constructor(options) {
      this.options = options;
      this.free = options.restoreConcurrency;
    }
    async run({ state, verify }, work) {
      if (this.active >= this.options.capacity)
        throw new WebpilotError("BUSY", "Full");
      const start = now();
      this.active++;
      const t = { rebuilds: 0 };
      let ctx, app;
      try {
        if (this.free > 0) this.free--;
        else await new Promise((resolve) => this.waiting.push(resolve));
        const restore = now();
        t.queueMs = restore - start;
        try {
          this.browser ??= chromium.launch({
            chromiumSandbox: this.options.sandbox,
            executablePath: process.env.WP_CHROMIUM,
            timeout: this.options.timeout,
          });
          const browser = await this.browser;
          for (let n = 0; n < 2; n++) {
            ctx = await browser.newContext({
              storageState: state,
              serviceWorkers: "block",
              acceptDownloads: false,
              viewport: { width: 1440, height: 900 },
            });
            if (!state) break;
            const actual = await ctx.storageState({ indexedDB: true });
            if (
              actual.cookies.find((c) => c.name === "identity")?.value ===
                state.cookies[0].value &&
              isDeepStrictEqual(actual.origins, state.origins)
            )
              break;
            await ctx.close();
            if (n === 1) throw Error("Profile restore mismatch");
            t.rebuilds++;
          }
        } finally {
          t.restoreMs = now() - restore;
          if (this.waiting.length) this.waiting.shift()();
          else this.free++;
        }
        app = Webpilot.attach(ctx, async () => {}, this.options.timeout);
        ctx.on("page", (p) => warm(p, undefined, true));
        const verifying = now();
        if (!(await verify(app, ctx)))
          throw new WebpilotError("UNCONFIRMED", "Wrong identity");
        const active = now();
        t.verifyMs = active - verifying;
        const value = await work(app, ctx);
        const saving = now();
        t.workMs = saving - active;
        const saved = await ctx.storageState({ indexedDB: true });
        t.saveMs = now() - saving;
        return { value, state: saved, timings: t };
      } finally {
        const closing = now();
        if (app) await app.close();
        else await ctx?.close();
        this.active--;
        t.closeMs = now() - closing;
        t.totalMs = now() - start;
      }
    }
    async close() {
      await (await this.browser)?.close();
    }
  };
}

export async function sample(
  mode,
  waves,
  restores,
  script = "scripts/load4.mjs",
  env = {},
) {
  const pending = promisify(execFile)(process.execPath, [script, "--" + mode], {
    cwd: root,
    env: {
      ...process.env,
      ...env,
      WAVES: String(waves),
      RESTORES: String(restores),
    },
    timeout: 180000,
    maxBuffer: 1024 * 1024,
  });
  const samples = [];
  let measuring = true;
  const monitor = (async () => {
    while (measuring) {
      samples.push(await tree(pending.child.pid));
      await delay(100);
    }
  })();
  try {
    const { stdout } = await pending;
    return {
      mode,
      peakMiB: Math.max(...samples),
      samples: samples.length,
      ...JSON.parse(stdout),
    };
  } finally {
    measuring = false;
    await monitor;
  }
}

const order = ["legacy", "candidate", "candidate", "legacy"];
export function summary(runs, withPreparation = false) {
  const out = [];
  for (const mode of new Set(runs.map((run) => run.mode))) {
    const trials = runs.filter((r) => r.mode === mode);
    for (const phase of ["cold", "warm", "combined"]) {
      const include = (wave) =>
        phase === "combined" || (phase === "cold") === (wave === 0);
      const rows = trials.flatMap((t) => t.rows.filter((r) => include(r.wave)));
      const batches = trials.flatMap((t) =>
        t.batches.filter((_, i) => include(i)),
      );
      const item = {
        mode,
        phase,
        jobs: rows.length,
        bursts: batches.length,
        rebuilds: rows.reduce((n, r) => n + r.rebuilds, 0),
        jobsPerSec: Number(
          (
            (rows.length * 1000) /
            batches.reduce((n, b) => n + b.lastMs, 0)
          ).toFixed(3),
        ),
      };
      for (const key of [
        "dispatchMs",
        "queueMs",
        "processingMs",
        "elapsedMs",
        "restoreMs",
        "verifyMs",
        "workMs",
        "saveMs",
        "closeMs",
      ])
        item[key] = metrics(rows.map((r) => r[key]));
      for (const key of ["firstMs", "lastMs"])
        item[key] = metrics(batches.map((b) => b[key]));
      if (withPreparation) {
        item.primed = rows.filter((r) => r.primed === true).length;
        item.inclusiveMs = metrics(rows.map((r) => r.inclusiveMs));
        for (const key of ["primeMs", "firstInclusiveMs", "lastInclusiveMs"])
          item[key] = metrics(batches.map((b) => b[key]));
        item.inclusiveJobsPerSec = Number(
          (
            (rows.length * 1000) /
            batches.reduce((n, b) => n + b.lastInclusiveMs, 0)
          ).toFixed(3),
        );
        item.peakMiB = Math.max(...trials.map((t) => t.peakMiB));
      }
      out.push(item);
    }
  }
  return out;
}
function check({ meta, runs, stats }) {
  assert.equal(meta.baseline, "3.1.0");
  assert.match(meta.candidate, /^4\.0\./);
  checkRuns({ meta, runs, stats }, order);
}
export function checkRuns(
  { meta, runs, stats },
  order,
  withPreparation = false,
) {
  assert.deepEqual(
    runs.map((r) => r.mode),
    order,
  );
  for (const t of runs) {
    assert.equal(t.batches.length, meta.waves);
    assert.equal(t.verified, 10 * meta.waves);
    assert.equal(t.rows.length, t.verified);
    assert.equal(t.rejectedIdentities, 4);
    assert.equal(t.overloads, meta.waves);
    assert.equal(t.restores, meta.restores);
    assert.ok(t.peakMiB > 0 && t.samples > 0);
    for (const [i, b] of t.batches.entries()) {
      const wave = t.rows.filter((r) => r.wave === i);
      assert.equal(wave.length, 10);
      assert.equal(new Set(wave.map((r) => r.index)).size, 10);
      assert.equal(b.firstMs, Math.min(...wave.map((r) => r.elapsedMs)));
      assert.equal(b.lastMs, Math.max(...wave.map((r) => r.elapsedMs)));
      const primed = t.mode === "primed" && i > 0;
      if (withPreparation) {
        assert.ok(
          primed
            ? Number.isFinite(b.primeMs) && b.primeMs > 0
            : b.primeMs === 0,
        );
        assert.ok(Math.abs(b.firstInclusiveMs - b.primeMs - b.firstMs) < 0.003);
        assert.ok(Math.abs(b.lastInclusiveMs - b.primeMs - b.lastMs) < 0.003);
      }
      for (const r of wave) {
        if (withPreparation) {
          assert.equal(r.primed === true, primed);
          assert.ok(Math.abs(r.inclusiveMs - b.primeMs - r.elapsedMs) < 0.003);
          for (const key of [
            "dispatchMs",
            "restoreMs",
            "verifyMs",
            "workMs",
            "saveMs",
            "closeMs",
          ]) {
            assert.ok(Number.isFinite(r[key]) && r[key] >= 0);
          }
        }
        assert.ok(Math.abs(r.totalMs - r.queueMs - r.processingMs) < 0.003);
        assert.ok(
          r.processingMs > 0 && r.queueMs >= 0 && r.elapsedMs >= r.totalMs,
        );
        assert.ok([0, 1].includes(r.rebuilds));
      }
    }
  }
  assert.deepEqual(stats, summary(runs, withPreparation));
}

async function compare() {
  const file = process.env.RESULTS || "bench/profile4-local.json";
  if (process.argv[2] === "--check") {
    check(JSON.parse(readFileSync(file, "utf8")));
    console.log("Verified ten-account benchmark.");
    return;
  }
  const waves = Number(process.env.WAVES ?? 6),
    restores = Number(process.env.RESTORES ?? 2);
  assert.ok(Number.isInteger(waves) && waves >= 2 && waves <= 32);
  assert.ok(Number.isInteger(restores) && restores > 0 && restores <= 10);
  const playwright = api(root)("playwright/package.json").version;
  assert.equal(api(baseline)("playwright/package.json").version, playwright);
  const meta = {
    at: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    playwright,
    baseline: version(baseline),
    candidate: version(root),
    waves,
    restores,
    accounts: 10,
    notes: [
      "Rotating ten-account bursts, fresh contexts, one browser process per trial, first wave launches Chromium after seed browser closes.",
      "Legacy is a custom 3.1.0 adapter with identical synthetic account, IndexedDB, cookie and local storage checks. Neither path submits forms.",
      "One rebuild permitted before navigation. Identity failure stops before edit. An aborted trial fails the command and has no completed summary.",
      "Each arrival time starts at burst dispatch. Queue is restore-gate wait, processing is time inside pool excluding that wait. Elapsed includes initial dispatch and return.",
      "Process-tree RSS sampled about every 100 ms including seeding. Shared pages may count repeatedly. No provider network, durable queue, paid model or object storage.",
    ],
  };
  const runs = [];
  for (const mode of order) {
    const run = await sample(mode, waves, restores);
    runs.push(run);
    console.log(mode, run.verified, run.peakMiB);
  }
  const report = { meta, runs, stats: summary(runs) };
  check(report);
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
)
  await compare();
