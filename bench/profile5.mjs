// Ten synthetic accounts, three clients, two alternating trials each.
// Build 4.0 in a separate directory and point WEBPILOT40 at it.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { writeComparison } from "./sdk4.mjs";
import { sample, summary, checkRuns } from "./profile4.mjs";

const compact = process.env.COMPACT_FORMS === "1";
const path =
  process.env.RESULTS ||
  (compact ? "bench/profile5-compact.json" : "bench/profile5-local.json");
const baseline = resolve(
  process.env.WEBPILOT40 || "bench/node_modules/webpilot40",
);
const order = compact
  ? ["baseline", "compact", "compact", "baseline"]
  : ["baseline", "candidate", "primed", "primed", "candidate", "baseline"];
const check = (report) => {
  const { meta, runs } = report;
  assert.equal(meta.baseline, "4.0.0");
  assert.match(meta.candidate, /^5\.(?:0|2|3|4)\./);
  assert.equal(meta.accounts, 10);
  assert.equal(meta.compactForms ?? false, compact);
  assert.ok(
    Number.isInteger(meta.waves) && meta.waves >= 2 && meta.waves <= 32,
  );
  assert.ok(
    Number.isInteger(meta.restores) &&
      meta.restores >= 1 &&
      meta.restores <= meta.accounts,
  );
  for (const t of runs) {
    for (const r of t.rows) {
      assert.ok(Number.isInteger(r.index) && r.index >= 0 && r.index < 10);
      assert.ok(Number.isInteger(r.wave) && r.wave >= 0 && r.wave < meta.waves);
    }
  }
  checkRuns(report, order, true);
};
if (process.argv[2] === "--check") {
  check(JSON.parse(readFileSync(path, "utf8")));
  console.log("Validated ten-account comparison.");
} else {
  const release = (dir) => createRequire(join(dir, "package.json"));
  const build = (dir) => release(dir)("./package.json").version;
  const driver = (dir) => release(dir)("playwright/package.json").version;
  const root = process.cwd();
  assert.equal(build(baseline), "4.0.0", "Build WEBPILOT40 from Webpilot 4.0");
  assert.match(build(root), /^5\.(?:0|2|3|4)\./);
  assert.equal(driver(root), driver(baseline));
  const waves = Number(process.env.WAVES ?? 10),
    restores = Number(process.env.RESTORES ?? 2);
  assert.ok(Number.isInteger(waves) && waves >= 2 && waves <= 32);
  assert.ok(Number.isInteger(restores) && restores >= 1 && restores <= 10);
  const meta = {
    at: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    playwright: driver(root),
    baseline: build(baseline),
    candidate: build(root),
    waves,
    restores,
    accounts: 10,
    ...(compact ? { compactForms: true } : {}),
    notes: [
      (compact ? "A B B A." : "A B C C B A.") +
        " Each process enrolls ten synthetic users, closes Chromium, then starts with a cold wave. Warm results exclude the first wave.",
      "All modes use the same fixture, cookie rotation, IndexedDB, local storage and expected transient storage checks. Verify active account before editing a draft. No external requests or submissions.",
      compact
        ? "Compare the 4.0 default to the 5.0 opt-in compactForms preset with at most two live contexts, 800x600 viewport and WebGL disabled. No preparation. Different viewport and graphics settings make this a configuration comparison."
        : "baseline and candidate restore fresh contexts after arrival. primed prepares one fresh single-use context per identity before each warm wave, using that account's latest state. The prepared activation cap equals the restore cap, and time awaiting activation counts against the queue. Inclusive timing and throughput charge all preparation time to the burst.",
      "Queue measures waiting to begin restore after dispatch. Elapsed includes dispatch and return. Processing excludes queue. RSS samples the client process and descendants about every 100 ms, including seeding and idle preparation. Peak is per complete trial and may count shared memory repeatedly.",
      "No durable queue, provider login, inference or external network. All 5.0 profile modes use the SDK compatibility path. Aborted trials fail without generating a successful report.",
    ],
  };
  const runs = [];
  for (const mode of order) {
    const trial = await sample(mode, waves, restores, "scripts/load5.mjs", {
      WEBPILOT40: baseline,
    });
    runs.push(trial);
    console.log(mode, trial.verified, trial.peakMiB);
  }
  const report = { meta, runs, stats: summary(runs, true) };
  check(report);
  writeComparison(path, report);
}
