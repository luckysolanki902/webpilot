// Collect a single independent, reproducible release decision. Never switch
// client settings mid-run. No site receives a submit, retry or login.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

const root = createRequire(new URL("../package.json", import.meta.url));
const { chromium } = root("playwright");
const out = resolve(process.env.WP_REPORT_DIR || "bench/runs/verification54");
const executable = process.env.WP_CHROMIUM || chromium.executablePath();
assert(
  existsSync(executable),
  "Set WP_CHROMIUM to the installed shared Chromium executable",
);
const baseline = resolve(
  process.env.WEBPILOT52 || "bench/node_modules/webpilot52",
);
assert.equal(
  JSON.parse(readFileSync(join(baseline, "package.json"), "utf8")).version,
  "5.2.0",
);
assert.equal(
  createRequire(join(baseline, "package.json"))("playwright/package.json")
    .version,
  root("playwright/package.json").version,
);
mkdirSync(out, { recursive: true });
assert.equal(
  readdirSync(out).length,
  0,
  "Use an empty WP_REPORT_DIR. Retain the previous run.",
);
const env = { ...process.env, WEBPILOT52: baseline, WP_REPORT_DIR: out };
for (const key of [
  "RESULTS",
  "ACTION_RESULTS",
  "FIRST_DEFAULT",
  "FORMS_ONLY",
  "WP_CHROMIUM",
  "WEBPILOT_BIN",
  "ROUNDS",
  "WAVES",
  "WARM_PAGES",
  "CAPACITY",
  "BENCH_BIN",
  "COMPACT_FORMS",
])
  delete env[key];
const file = (label) => join(out, "sdk54-" + label + ".json");
const failures = [];
const digests = {};
const revision = () =>
  execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const clean = () =>
  !execFileSync(
    "git",
    [
      "status",
      "--porcelain",
      "--",
      "src",
      "bench",
      "scripts",
      "package.json",
      "package-lock.json",
    ],
    { encoding: "utf8" },
  ).trim();
assert(clean(), "Commit the candidate before collecting release measurements");
const head = revision();
const node = process.execPath;
function run(label, script, args = [], options = {}, output = false) {
  const started = new Date().toISOString();
  console.log(started, label);
  const result = spawnSync(node, ["bench/" + script + ".mjs", ...args], {
    env: { ...env, ...options },
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const target = output ? file(label) : join(out, label + ".log");
  writeFileSync(target, result.stdout ?? "");
  if (result.status !== 0 || !existsSync(file(label))) failures.push(label);
  if (existsSync(file(label)))
    digests[label] = createHash("sha256")
      .update(readFileSync(file(label)))
      .digest("hex");
  console.log(label, result.status === 0 ? "passed" : "blocked", target);
}
// Client-specific startup and default stability checks use fresh processes.
// Record failures but continue independent workloads. None are retried.
const shared = { WP_CHROMIUM: executable };
run("first", "first54", [], { ...shared, ROUNDS: "6", RESULTS: file("first") });
run("default", "first54", [], {
  ...shared,
  ROUNDS: "6",
  FIRST_DEFAULT: "1",
  RESULTS: file("default"),
});
run("libraries", "sdk31", [], {
  ...shared,
  ROUNDS: "8",
  RESULTS: file("libraries"),
});
run("agent", "agent54", [], { ...shared, RESULTS: file("agent") });
run("public", "sdk53", [], { RESULTS: file("public") });
run("actions", "sdk53", ["--actions"], { ACTION_RESULTS: file("actions") });
run("repeat", "sdk53", [], { RESULTS: file("repeat") });
run("local", "local53", [], { RESULTS: file("local") });
run("cold", "cold53", [], { RESULTS: file("cold") });
run("phases", "phases52", [], {}, true);
if (!clean() || revision() !== head) failures.push("changed-revision");
writeFileSync(
  file("run"),
  JSON.stringify({ head, failures, digests }, null, 2) + "\n",
);
run("gate", "gate54", [], {}, true);
if (failures.length) {
  console.error("Release blocked", failures);
  process.exitCode = 1;
}
