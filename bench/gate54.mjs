// Offline release decision. Validate raw attempts before reading any summary.
// A failed performance comparison is expected to exit nonzero independently
// of correctness CI. Nothing here publishes, tags or rewrites measurements.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAgentForms } from "./agent54.mjs";
import { metrics } from "./sdk4.mjs";

const names = ["Webpilot 5.4", "Webpilot 5.2", "Playwright"];
const variants = ["5.4-compact", "5.2-compact", "Playwright-native"];
const formSites = ["Selenium", "HTTPBin"];
const times = ["openMs", "actionMs", "totalMs"];
const firstTimes = [...times, "readyMs", "workflowMs"];
function finite(v) {
  assert(Number.isFinite(v) && v >= 0, "Missing or invalid observation");
}
export function checkFirst({ meta, rows }, stableMs = 0) {
  const { versions, rounds } = meta;
  assert(Number.isInteger(rounds) && rounds >= 4 && rounds <= 12);
  assert.equal(meta.stableMs, stableMs, "Wrong first-fill stability window");
  assert.equal(meta.tokenAccounting, "exact");
  assert.equal(meta.postCheckMs, 100);
  assert.match(versions.candidate, /^5\.4\.\d+$/);
  assert.equal(versions.baseline, "5.2.0");
  assert(
    versions.playwright && versions.playwright === versions.baselinePlaywright,
  );
  assert.equal(rows.length, names.length * rounds * formSites.length);
  const seen = new Set();
  for (const row of rows) {
    assert(names.includes(row.name) && formSites.includes(row.task));
    assert(
      Number.isInteger(row.round) && row.round >= 1 && row.round <= rounds,
    );
    const key = [row.name, row.task, row.round].join("/");
    assert(!seen.has(key), "Duplicate trial " + key);
    seen.add(key);
    assert.equal(row.pass, true, "Failed verification " + key);
    if (row.name.startsWith("Webpilot")) {
      assert.equal(row.exact, true, "Inexact accounting " + key);
      // Both supported paths encode to the same length for each fixed demo.
      // Recheck the parent encoder's verdict against these pinned counts.
      assert.equal(
        row.tokens,
        row.task === "Selenium" ? 26 : 28,
        "Wrong token count " + key,
      );
      assert(
        ["cdp", "playwright"].includes(row.path),
        "Invalid fill path " + key,
      );
    }
    for (const k of firstTimes) finite(row[k]);
    assert(
      row.actionMs >= stableMs,
      "Action ended before its stability window " + key,
    );
    assert(Math.abs(row.openMs + row.actionMs - row.totalMs) < 0.003);
    assert(Math.abs(row.readyMs + row.totalMs - row.workflowMs) < 0.003);
  }
}
export function compare(
  metric,
  [candidate, baseline, playwright],
  higher = false,
) {
  for (const v of [candidate, baseline, playwright]) finite(v);
  const pass = higher
    ? candidate > Math.max(baseline, playwright)
    : candidate < Math.min(baseline, playwright);
  return { metric, candidate, baseline, playwright, pass };
}
// Compare exactly the same site and round. A tie is not a faster visit.
export function paired(metric, rows, key) {
  const byClient = names.map((name) => {
    const index = new Map();
    for (const r of rows.filter((r) => r.name === name)) {
      const id = r.task + "/" + r.round;
      assert(!index.has(id), "Duplicate matched observation " + id);
      finite(r[key]);
      index.set(id, r[key]);
    }
    return index;
  });
  const [candidate, baseline, playwright] = byClient;
  const pairs = candidate.size;
  assert(pairs && baseline.size === pairs && playwright.size === pairs);
  const faster = (other) => {
    let n = 0;
    for (const [id, value] of candidate) {
      assert(other.has(id), "Missing matched observation " + id);
      if (value < other.get(id)) n++;
    }
    return n;
  };
  const fasterThan52 = faster(baseline);
  const fasterThanPlaywright = faster(playwright);
  return {
    metric,
    pairs,
    fasterThan52,
    fasterThanPlaywright,
    pass: Math.min(fasterThan52, fasterThanPlaywright) > pairs / 2,
  };
}
export function firstBudget(rows) {
  const observations = rows
    .filter((r) => r.name === names[0])
    .map((r) => r.actionMs);
  assert(observations.length);
  observations.forEach(finite);
  const max = Math.max(...observations);
  return {
    metric: "first.actionMs.max",
    max,
    limitExclusive: 25,
    pass: max < 25,
  };
}

function profile(checks, label, stats, keys) {
  for (const key of keys) {
    for (const quantile of ["p50", "p95"]) {
      checks.push(
        compare(
          [label, key, quantile].join("."),
          stats.map((s) => s[key][quantile]),
        ),
      );
    }
  }
}
function samples(checks, label, rows, keys) {
  const stats = names.map((name) => {
    const attempts = rows.filter((r) => r.name === name);
    assert(attempts.length);
    return Object.fromEntries(
      keys.map((k) => [k, metrics(attempts.map((r) => r[k]))]),
    );
  });
  profile(checks, label, stats, keys);
  for (const key of keys)
    checks.push(paired(label + "." + key + ".paired", rows, key));
}

// The immediate path and the SDK default have different timing contracts.
// Keep their elapsed values, trial counts and pairings separate throughout.
export function firstChecks(first, defaults, libraryMeta, version) {
  checkFirst(first, 0);
  checkFirst(defaults, 100);
  assert.notEqual(
    first.meta.date,
    defaults.meta.date,
    "Repeated first-fill run",
  );
  assert.match(version.browser, /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(libraryMeta.browser.split(/\s+/).at(-1), version.browser);
  const checks = [firstBudget(first.rows)];
  for (const [label, { meta, rows }] of [
    ["first", first],
    ["default", defaults],
  ]) {
    assert(Number.isFinite(Date.parse(meta.date)));
    assert.equal(meta.browser, libraryMeta.browser, "Mismatched browser build");
    for (const key of ["node", "platform", "arch"])
      assert.equal(meta[key], version[key], key);
    for (const key of ["candidate", "baseline", "playwright"])
      assert.equal(meta.versions[key], version[key], key);
    for (const site of formSites) {
      samples(
        checks,
        label + "." + site,
        rows.filter((r) => r.task === site),
        firstTimes,
      );
    }
    samples(checks, label, rows, firstTimes);
  }
  return checks;
}

export function evaluate(reports) {
  const {
    first,
    default: defaults,
    libraries,
    public: initial,
    repeat,
    actions,
    local,
    cold,
  } = reports;
  const version = initial.meta;
  for (const report of [initial, repeat, actions, local, cold]) {
    for (const key of [
      "candidate",
      "baseline",
      "playwright",
      "node",
      "arch",
      "platform",
    ])
      assert.equal(report.meta[key], version[key], key);
    assert.equal(report.meta.tokenAccounting, "exact");
  }
  assert.equal(local.meta.browser, version.browser);
  assert.equal(local.meta.rounds, 60);
  assert.equal(cold.meta.rounds, 24);
  for (const report of [libraries, actions, local, cold])
    assert(report.rows.every((r) => r.pass === true));
  const checks = firstChecks(first, defaults, libraries.meta, version);
  for (const group of ["navigation", "forms"]) {
    const rows = libraries.rows.filter((r) => r.group === group);
    samples(checks, "library." + group, rows, times);
    for (const site of new Set(rows.map((r) => r.task))) {
      samples(
        checks,
        "library." + site,
        rows.filter((r) => r.task === site),
        times,
      );
    }
  }
  for (const task of ["upload", "dialog", "pdf", "matched-pdf"]) {
    const stats = names.map((name) =>
      actions.summary.find((s) => s.client === name && s.task === task),
    );
    // Independent verification is outside the SDK timer for every driver.
    profile(checks, "action." + task, stats, ["openMs", "actionMs"]);
  }
  for (const [i, report] of [initial, repeat].entries()) {
    assert(report.bursts.every((b) => b.rows.every((r) => r.pass === true)));
    for (const phase of ["cold", "warm"]) {
      const stats = variants.map((v) =>
        report.summary.find((s) => s.variant === v && s.phase === phase),
      );
      const label = "queue." + (i + 1) + "." + phase;
      // No priming in this experiment. Both waves include absolute user
      // latency and complete-burst throughput. Preserve raw and equivalent tokens.
      profile(checks, label, stats, [
        "queueMs",
        "processingMs",
        "elapsedMs",
        "acquireMs",
        "openMs",
        "readMs",
        "fillMs",
        "firstVerifiedMs",
        "allSettledMs",
        "peakMiB",
      ]);
      checks.push(
        compare(
          label + ".jobsPerSec",
          stats.map((s) => s.jobsPerSec),
          true,
        ),
      );
      for (const key of ["totalTokens", "totalCompactTokens"])
        checks.push(
          compare(
            label + "." + key,
            stats.map((s) => s[key]),
          ),
        );
    }
  }
  for (const [label, report, keys] of [
    [
      "local",
      local,
      [
        "acquire",
        "open",
        "read",
        "fill",
        "upload",
        "prompt",
        "pdf",
        "follow",
        "close",
        "total",
      ],
    ],
    ["start", cold, ["cold", "warm", "reserved", "idleMiB", "reservedMiB"]],
  ])
    profile(
      checks,
      label,
      names.map((name) => report.summary.find((s) => s.client === name)),
      keys,
    );
  const failed = checks.filter((r) => !r.pass).length;
  return {
    pass: failed === 0,
    failed,
    total: checks.length,
    candidate: version.candidate,
    baseline: version.baseline,
    playwright: version.playwright,
    checks,
  };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const release = process.argv.includes("--release");
  const dir = resolve(
    process.env.WP_REPORT_DIR ||
      (release ? "bench/runs/verification54" : "bench/runs"),
  );
  const path = (name) => resolve(dir, "sdk54-" + name + ".json");
  const read = (name) => JSON.parse(readFileSync(path(name), "utf8"));
  if (release) {
    const run = read("run");
    const git = (...args) =>
      execFileSync("git", args, { encoding: "utf8" }).trim();
    assert.equal(
      git("rev-parse", "HEAD"),
      run.head,
      "Rerun benchmarks for the current commit",
    );
    assert.equal(
      git(
        "status",
        "--porcelain",
        "--",
        "src",
        "bench",
        "scripts",
        "package.json",
        "package-lock.json",
      ),
      "",
      "Benchmark the committed source",
    );
    assert.deepEqual(run.failures, [], "A required workload failed");
    for (const label of [
      "first",
      "default",
      "libraries",
      "agent",
      "public",
      "actions",
      "repeat",
      "local",
      "cold",
      "phases",
    ]) {
      assert.equal(
        createHash("sha256")
          .update(readFileSync(path(label)))
          .digest("hex"),
        run.digests[label],
        "Changed results " + label,
      );
    }
    const agent = read("agent");
    checkAgentForms(agent);
    assert.equal(
      agent.clients[0].version,
      read("first").meta.versions.candidate,
    );
  }
  for (const script of ["sdk53", "local53", "cold53", "report31"]) {
    const args =
      script === "report31" ? [path("libraries")] : ["--check", "--5.4"];
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL(script + ".mjs", import.meta.url)), ...args],
      {
        env: {
          ...process.env,
          WP_REPORT_DIR: dir,
          RESULTS: "",
          ACTION_RESULTS: "",
        },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
  }
  const reports = Object.fromEntries(
    [
      "first",
      "default",
      "libraries",
      "public",
      "repeat",
      "actions",
      "local",
      "cold",
    ].map((name) => [name, read(name)]),
  );
  const result = evaluate(reports);
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 1;
}
