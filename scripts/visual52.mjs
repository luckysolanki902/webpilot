// Calibrate an ephemeral fixture, prove stability, then require a real pixel difference.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
function run(change, ...args) {
  const result = spawnSync(
    process.execPath,
    [
      "dist/index.js",
      "test",
      "--config",
      "tests/runner/playwright.config.mjs",
      ...args,
    ],
    {
      encoding: "utf8",
      timeout: 90000,
      env: { ...process.env, WP_TEST_CHANGE: change ? "1" : "" },
    },
  );
  if (result.status !== (change ? 1 : 0))
    throw Error(result.stderr + result.stdout);
  const report = JSON.parse(readFileSync("test-results/runner.json", "utf8"));
  assert.equal(report.stats.unexpected, change ? 1 : 0);
  assert.equal(report.stats.expected, change ? 1 : 2);
  const tests = report.suites.flatMap((s) => s.specs);
  const resultOf = (title) =>
    tests.find((s) => s.title === title).tests[0].results[0];
  const { attachments, errors } = resultOf("visual baseline");
  for (const name of ["video", "trace"])
    assert(
      attachments.some(
        (a) => a.name === name && readFileSync(a.path).length > 50,
      ),
    );
  if (change) {
    assert.match(errors[0].message, /pixels.*different/);
    assert(attachments.some((a) => a.name.includes("diff")));
  }
}
run(false, "--update-snapshots");
run(false);
run(true);
run(false);
console.log(
  "Passed fixture, stable baseline, intentional change detection, recovery and report checks",
);
