// Recompute from attempts without trusting saved summaries or dropping errors.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { meta, rows } = JSON.parse(
  readFileSync(process.argv[2] ?? "bench/sdk31.json", "utf8"),
);
const names = ["Webpilot 3.1", "Webpilot 3.0", "Playwright", "Puppeteer"];
const tasks = meta.formsOnly
  ? ["Selenium", "HTTPBin"]
  : ["Login", "Checkboxes", "Selenium", "HTTPBin"];
assert.equal(meta.versions.baselinePlaywright, meta.versions.playwright);
assert.equal(meta.versions.baseline, "3.0.0");
assert.ok(Number.isInteger(meta.rounds) && meta.rounds > 0);
const byKey = new Map();
function key(name, task, round) {
  return [name, task, round].join("/");
}
for (const row of rows) {
  const k = key(row.name, row.task, row.round);
  assert(!byKey.has(k), "duplicate " + k);
  byKey.set(k, row);
  if (row.pass) {
    for (const t of [row.actionMs, row.openMs, row.totalMs])
      assert(Number.isFinite(t) && t >= 0);
    assert(Math.abs(row.totalMs - row.openMs - row.actionMs) < 0.002);
  }
}
assert.equal(rows.length, names.length * tasks.length * meta.rounds);
function median(a) {
  if (!a.length) return null;
  const t = a.toSorted((a, b) => a - b);
  return +((t[t.length >> 1] + t[(t.length - 1) >> 1]) / 2).toFixed(3);
}
const results = [];
for (const task of tasks) {
  const trials = names.map((name) =>
    Array.from({ length: meta.rounds }, (_, i) => {
      const row = byKey.get(key(name, task, i + 1));
      assert.ok(row, "missing trial");
      return row;
    }),
  );
  const form = ["Selenium", "HTTPBin"].includes(task);
  for (const [i, name] of names.entries()) {
    const passed = trials[i].filter((r) => r.pass);
    if (form && !i) for (const r of passed) assert.equal(r.path, "cdp");
    const pairs = passed.flatMap((r) => {
      const candidate = trials[0][r.round - 1];
      return candidate.pass ? [r.actionMs - candidate.actionMs] : [];
    });
    results.push({
      task,
      name,
      passed: passed.length,
      actionMedianMs: median(passed.map((r) => r.actionMs)),
      totalMedianMs: median(passed.map((r) => r.totalMs)),
      under25: form ? passed.filter((r) => r.actionMs < 25).length : "-",
      faster31: i
        ? pairs.filter((v) => v > 0).length + "/" + pairs.length
        : "-",
    });
  }
}
console.table(results);
if (rows.some((r) => !r.pass)) process.exitCode = 1;
