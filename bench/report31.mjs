// Recompute from attempts without trusting saved summaries or dropping errors.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { drivers, order } from "./sdk-drivers.mjs";
const { meta, rows, summary } = JSON.parse(
  readFileSync(process.argv[2] ?? "bench/sdk31-final.json", "utf8"),
);
const names = drivers(meta.versions.candidate);
const label = meta.versions.candidate.split(".").slice(0, 2).join("");
const legacy = names.includes("Webpilot 3.0");
const tasks = meta.formsOnly
  ? ["Selenium", "HTTPBin"]
  : ["Login", "Checkboxes", "Selenium", "HTTPBin"];
if (legacy) {
  assert.equal(meta.versions.baselinePlaywright, meta.versions.playwright);
  assert.equal(meta.versions.baseline, "3.0.0");
} else {
  if (["53", "54"].includes(label)) {
    assert.equal(meta.versions.baseline, "5.2.0");
    assert.equal(meta.versions.baselinePlaywright, meta.versions.playwright);
  }
  assert.equal(meta.postCheckMs, 100);
  assert.equal(typeof meta.formsOnly, "boolean");
  assert.ok(meta.versions.playwright && meta.versions.puppeteer);
}
assert.ok(Number.isInteger(meta.rounds) && meta.rounds > 0);
const byKey = new Map();
function key(name, task, round) {
  return [name, task, round].join("/");
}
for (const [idx, row] of rows.entries()) {
  if (!legacy) {
    const round = Math.floor(idx / (names.length * tasks.length));
    const task = Math.floor(idx / names.length) % tasks.length;
    assert.equal(row.round, round + 1);
    assert.equal(row.task, tasks[task]);
    assert.equal(row.name, order(names, task, round)[idx % names.length]);
  }
  const k = key(row.name, row.task, row.round);
  assert(!byKey.has(k), "duplicate " + k);
  byKey.set(k, row);
  assert.equal(typeof row.pass, "boolean");
  assert.equal(
    row.group,
    ["HTTPBin", "Selenium"].includes(row.task) ? "forms" : "navigation",
  );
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
    if (form && (!i || (["53", "54"].includes(label) && i === 1)))
      for (const r of passed) {
        if (legacy) assert.equal(r.path, "cdp");
        else assert.ok(["cdp", "playwright"].includes(r.path));
      }
    function wins(field) {
      if (!i) return "-";
      const pairs = passed.flatMap((r) => {
        const candidate = trials[0][r.round - 1];
        return candidate.pass ? [r[field] - candidate[field]] : [];
      });
      return pairs.filter((v) => v > 0).length + "/" + pairs.length;
    }
    results.push({
      task,
      name,
      passed: passed.length,
      actionMedianMs: median(passed.map((r) => r.actionMs)),
      totalMedianMs: median(passed.map((r) => r.totalMs)),
      under25: form ? passed.filter((r) => r.actionMs < 25).length : "-",
      [legacy ? "faster31Action" : `faster${label}Action`]: wins("actionMs"),
      [legacy ? "faster31Total" : `faster${label}Total`]: wins("totalMs"),
    });
  }
}
// Fail on discrepancies between saved and recomputed aggregate figures.
const aggregates = [];
for (const name of names) {
  for (const group of meta.formsOnly ? ["forms"] : ["navigation", "forms"]) {
    const all = rows.filter((r) => r.name === name && r.group === group);
    const passed = all.filter((r) => r.pass);
    const metrics = (field) => {
      if (!passed.length) return null;
      const series = passed.map((r) => r[field]).sort((a, b) => a - b);
      return {
        p50: median(series),
        p95: series[Math.ceil(0.95 * series.length) - 1],
        max: series.at(-1),
      };
    };
    aggregates.push({
      name,
      group,
      attempts: all.length,
      passed: passed.length,
      openMs: metrics("openMs"),
      actionMs: metrics("actionMs"),
      totalMs: metrics("totalMs"),
      ...(group === "forms"
        ? { actionsUnder25ms: passed.filter((r) => r.actionMs < 25).length }
        : {}),
    });
  }
}
assert.deepEqual(summary, aggregates);
console.table(results);
console.table(
  aggregates.map((r) => ({
    name: r.name,
    group: r.group,
    passed: r.passed,
    actionP50: r.actionMs?.p50,
    actionP95: r.actionMs?.p95,
    totalP50: r.totalMs?.p50,
    totalP95: r.totalMs?.p95,
  })),
);
if (rows.some((r) => !r.pass)) process.exitCode = 1;
