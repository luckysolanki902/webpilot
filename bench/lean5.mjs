// Extra 5.0 configuration sweep, independent of the paired release test.
// Same accounts and validity checks. Count all scheduling wait as queue time.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { sample, summary, checkRuns } from "./profile4.mjs";
import { writeComparison } from "./sdk4.mjs";

const file = process.env.RESULTS || "bench/lean5-local.json";
const order = ["two", "three", "three", "two"];
function validate(report) {
  const { meta } = report;
  assert.match(meta.candidate, /^5\.(?:0|2|3|4)\./);
  assert.equal(meta.accounts, 10);
  assert.equal(meta.restores, 2);
  assert.deepEqual(meta.limits, { two: 2, three: 3 });
  assert.ok(
    Number.isInteger(meta.waves) && meta.waves >= 2 && meta.waves <= 32,
  );
  checkRuns(report, order, true);
}
if (process.argv[2] === "--check") {
  validate(JSON.parse(readFileSync(file, "utf8")));
  console.log("Validated the live-context limit sweep.");
} else {
  const load = createRequire(import.meta.url);
  const meta = {
    at: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    playwright: load("playwright/package.json").version,
    candidate: load("../package.json").version,
    waves: Number(process.env.WAVES ?? 8),
    restores: 2,
    accounts: 10,
    limits: { two: 2, three: 3 },
    notes: [
      "Exploratory ABBA sweep of two Webpilot 5.0 SDK configurations. The reference 4.0 run was separate. No idle preparation or remote provider.",
      "Each burst sends all ten synthetic accounts to one local profile pool, with up to two concurrent restorations. A second scheduler caps active mounts plus checked-out contexts at two or three.",
      "Wait inside beforeAcquire counts toward queue and total latency. A slot stays reserved through checkpoint and close. Same IndexedDB, storage, cookie rotation, field checks, invalid identity and overload checks as the release benchmark.",
      "First burst of each trial launches a cold browser. Warm percentiles exclude the first burst. Peak samples process-tree RSS including seeding every ~100 ms, with possible double counting or missed peaks.",
    ],
  };
  assert.ok(
    Number.isInteger(meta.waves) && meta.waves >= 2 && meta.waves <= 32,
  );
  const runs = [];
  for (const mode of order) {
    const run = await sample(
      mode,
      meta.waves,
      meta.restores,
      "scripts/lean5.mjs",
    );
    runs.push(run);
    console.log(mode, run.verified, run.peakMiB);
  }
  const report = { meta, runs, stats: summary(runs, true) };
  validate(report);
  writeComparison(file, report);
}
