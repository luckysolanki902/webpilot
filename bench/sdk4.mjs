// A burst visits each public demo once. No submissions, accounts or action retries.
// See docs for building WEBPILOT31 from v3.1.0. Run from repository root.
import { fork, execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { once } from "node:events";
import { forms } from "./forms.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const baseline = resolve(
  process.env.WEBPILOT31 || "bench/node_modules/webpilot31",
);
const load = (dir, path) => import(pathToFileURL(join(dir, path)).href);
const pkg = (dir) =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const requireFrom = (dir) => createRequire(join(dir, "package.json"));
const choices = ["3.1-default", "3.1-tuned", "4.0-compact"];
const capacity = Number(process.env.CAPACITY ?? 2);
const waves = Number(process.env.WAVES ?? 4);
const timeout = 15000;
const warmPages = Number(process.env.WARM_PAGES ?? capacity);
const round = (x) => Math.round(x * 1000) / 1000;
const now = () => performance.now();
const targets = [
  {
    name: "Selenium",
    url: forms[0][0],
    selector: "h1",
    expected: "Web form",
    fields: forms[0][2],
  },
  {
    name: "Quotes",
    url: "https://quotes.toscrape.com/",
    selector: "h1",
    expected: "Quotes to Scrape",
  },
  {
    name: "HTTPBin",
    url: forms[1][0],
    selector: "form > p:first-of-type > label",
    expected: "Customer name:",
    fields: forms[1][2],
  },
  {
    name: "The Internet",
    url: "https://the-internet.herokuapp.com/",
    selector: "h1",
    expected: "Welcome to the-internet",
  },
];
const checking = process.argv[2] === "--check";
const isMain =
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain && !checking) {
  assert.equal(
    pkg(baseline).version,
    "3.1.0",
    "Expected WEBPILOT31 built from v3.1.0",
  );
  assert.ok(pkg(root).version.startsWith("4.0."), "Build the candidate first");
  assert.ok(Number.isInteger(waves) && waves >= 1 && waves <= 8);
  assert.ok(Number.isInteger(capacity) && capacity >= 1 && capacity <= 4);
  assert.ok(
    Number.isInteger(warmPages) && warmPages >= 0 && warmPages <= capacity,
  );
}

function oracle({ url, selector, expected, fields = [] }) {
  const matches = document.querySelectorAll(selector);
  return (
    location.href === url &&
    matches.length === 1 &&
    matches[0].innerText.trim() === expected &&
    fields.every(([, key, value]) => {
      const candidates = document.getElementsByName(key);
      return (
        candidates.length === 1 &&
        candidates[0].value === value &&
        candidates[0].validity.valid &&
        candidates[0].getAttribute("aria-invalid") !== "true"
      );
    })
  );
}

// Each variant is an isolated process. Keep tokenizer and ps sampling in the parent.
async function worker(variant) {
  const candidate = variant === choices[2],
    full = variant === choices[0];
  const dir = candidate ? root : baseline;
  const { BrowserPool } = await load(dir, "dist/sdk.js");
  const { Scheduler } = candidate
    ? await load(root, "dist/backend/scheduler.js")
    : {};
  const { compactView, compactReceipt } = candidate
    ? await load(root, "dist/backend/view.js")
    : {};
  const pool = new BrowserPool({
    capacity,
    timeout,
    sandbox: true,
    ...(candidate ? { warmPages, tokenAccounting: "upper-bound" } : {}),
  });
  const scheduler = candidate
    ? new Scheduler({ capacity, maxPending: 16 })
    : null;
  async function burst(wave) {
    const order = targets.map((_, ix) => targets[(ix + wave) % targets.length]);
    const prep = now();
    if (candidate && wave > 0 && warmPages) await pool.prime();
    const primeMs = round(now() - prep);
    const afterPrimeMiB = await tree(process.pid);
    const start = now();
    const jobs = async (target) => {
      const begin = now();
      let stage = "acquire";
      const row = {
        name: target.name,
        queueMs: round(begin - start),
        pass: false,
      };
      try {
        await pool.use(async (s) => {
          const ready = now();
          row.acquireMs = round(ready - begin);
          stage = "navigate";
          const opened = await s.open(target.url, { snapshot: full });
          const navigated = now();
          row.openMs = round(navigated - ready);
          stage = "read";
          const view = full
            ? opened
            : candidate
              ? await compactView(s, {
                  selector: target.selector,
                  maxTokens: 96,
                })
              : await s.extract({ selector: target.selector, full: true });
          if (
            full
              ? !view.text.includes(target.expected)
              : view.text.trim() !== target.expected
          )
            throw Error("Read mismatch");
          if (view.truncated) throw Error("Truncated response");
          row.output = [view.text];
          row.readMs = round(now() - navigated);
          if (target.fields) {
            stage = "fill";
            const editing = now();
            const receipt = await s.fillNamed(
              Object.fromEntries(
                target.fields.map(([, key, value]) => [key, value]),
              ),
              { stableMs: 100 },
            );
            if (receipt.status !== "verified") throw Error("Unverified edit");
            row.fillMs = round(now() - editing);
            row.output.push(receipt.text);
            if (candidate) row.short = compactReceipt(receipt);
          }
          stage = "oracle";
          // Test-only access, independently read page state in every variant.
          if (!(await s.engine.current.evaluate(oracle, target)))
            throw Error("DOM mismatch");
          stage = "release";
        });
        row.pass = true;
      } catch (e) {
        row.error = stage;
      }
      const finish = now();
      row.processingMs = round(finish - begin);
      row.elapsedMs = round(finish - start);
      row.inclusiveMs = round(finish - start + primeMs);
      return row;
    };
    let results;
    if (scheduler) {
      results = await Promise.all(
        order.map((target) =>
          scheduler.run(target.name.replaceAll(" ", ""), () => jobs(target)),
        ),
      );
    } else {
      // 3.1 rejects excess work. Supply a bounded work-conserving FIFO in the caller.
      results = [];
      let cursor = 0;
      await Promise.all(
        Array.from({ length: capacity }, async () => {
          while (cursor < order.length) {
            const i = cursor++;
            results[i] = await jobs(order[i]);
          }
        }),
      );
    }
    assert.equal(pool.active, 0);
    return { variant, wave, primeMs, afterPrimeMiB, rows: results };
  }
  process.on("message", async (msg) => {
    try {
      if (msg === "close") {
        await pool.close();
        process.disconnect();
      } else process.send(await burst(msg));
    } catch (e) {
      console.error(variant, e.name, e.code);
      await pool.close();
      process.exit(1);
    }
  });
  process.send("ready");
}
const ps = promisify(execFile);
export async function tree(pid) {
  const { stdout } = await ps("ps", ["-axo", "pid=,ppid=,rss="], {
    maxBuffer: 4 * 1024 * 1024,
  });
  const nodes = stdout
    .trim()
    .split("\n")
    .map((x) => x.trim().split(/\s+/).map(Number));
  const pending = [pid];
  let kib = nodes.find((n) => n[0] === pid)?.[2] ?? 0;
  for (const parent of pending) {
    for (const [child, ppid, rss] of nodes)
      if (ppid === parent && child !== parent) {
        pending.push(child);
        kib += rss;
      }
  }
  return round(kib / 1024);
}

export function metrics(nums) {
  if (!nums.length) return null;
  const s = nums.toSorted((a, b) => a - b);
  const rank = (q) => s[Math.ceil(s.length * q) - 1];
  return {
    n: s.length,
    p50: round(
      (s[Math.floor((s.length - 1) / 2)] + s[Math.floor(s.length / 2)]) / 2,
    ),
    p95: rank(0.95),
    p99: rank(0.99),
    max: rank(1),
  };
}
function summarize(bursts, variant, phase) {
  const batches = bursts.filter(
    (b) =>
      b.variant === variant &&
      (phase === "all" || (phase === "cold") === (b.wave === 0)),
  );
  const rows = batches.flatMap((b) => b.rows);
  const good = rows.filter((r) => r.pass);
  const out = {
    variant,
    phase,
    attempted: rows.length,
    verified: good.length,
    failed: rows.length - good.length,
    completeBursts: batches.filter((b) => b.rows.every((r) => r.pass)).length,
  };
  for (const key of [
    "queueMs",
    "processingMs",
    "elapsedMs",
    "inclusiveMs",
    "acquireMs",
    "openMs",
    "readMs",
    "fillMs",
    "tokens",
  ]) {
    out[key] = metrics(
      (key === "tokens" ? good : rows)
        .map((r) => r[key])
        .filter(Number.isFinite),
    );
  }
  for (const key of [
    "primeMs",
    "firstVerifiedMs",
    "allSettledMs",
    "peakMiB",
    "afterPrimeMiB",
  ]) {
    out[key] = metrics(batches.map((b) => b[key]).filter(Number.isFinite));
  }
  if (batches[0].firstVerifiedInclusiveMs !== undefined) {
    out.firstVerifiedInclusiveMs = metrics(
      batches.map((b) => b.firstVerifiedInclusiveMs).filter(Number.isFinite),
    );
    out.allSettledInclusiveMs = metrics(
      batches.map((b) => round(b.allSettledMs + b.primeMs)),
    );
    if (variant === choices[2]) {
      out.compactTokens = metrics(good.map((r) => r.compactTokens));
      out.totalCompactTokens = good.reduce((n, r) => n + r.compactTokens, 0);
    }
  }
  out.jobsPerSec = round(
    (good.length * 1000) / batches.reduce((v, b) => v + b.allSettledMs, 0),
  );
  out.inclusiveJobsPerSec = round(
    (good.length * 1000) /
      batches.reduce((v, b) => v + b.allSettledMs + b.primeMs, 0),
  );
  out.totalTokens = good.reduce((v, r) => v + r.tokens, 0);
  return out;
}
function receive(child) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      child.off("exit", exit);
      child.off("message", done);
    }
    function exit(code) {
      cleanup();
      reject(Error("Client exited " + code));
    }
    function done(msg) {
      cleanup();
      resolve(msg);
    }
    child.once("exit", exit);
    child.once("message", done);
  });
}
async function main() {
  const require = requireFrom(root);
  const playwright = require("playwright/package.json").version;
  assert.equal(
    requireFrom(baseline)("playwright/package.json").version,
    playwright,
  );
  const tokenizer = require("js-tiktoken").getEncoding("o200k_base");
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ chromiumSandbox: true });
  const version = browser.version();
  await browser.close();
  const meta = {
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    playwright,
    browser: version,
    baseline: pkg(baseline).version,
    candidate: pkg(root).version,
    capacity,
    warmPages,
    warmWaves: waves,
    compactReceipts: true,
    timeout,
    tasks: targets.map((t) => ({
      site: t.name,
      url: t.url,
      selector: t.selector,
      fields: t.fields?.length ?? 0,
    })),
    notes: [
      "Separate processes, one Chromium each. Wave 0 launches browser, later bursts rotate site and client order. No network or action retries.",
      "3.1 default opens with snapshot. 3.1 tuned uses snapshot:false and full selector extract. 4.0 uses compactView, scheduler and optional priming before warm waves.",
      "Read expected text, additionally edit demo fields with 100 ms stability, independent DOM verification. No submission. Fresh context per job.",
      "Timing includes capture, action, oracle and close. Inclusive times include pre-burst priming. Percentiles include failed attempts, token totals include successful outputs only.",
      "Output tokens via o200k_base on returned task text and form receipts, no protocol or model billing. Keyed by site. Raw website text discarded. Compact tokens count the same heading with the 4.0 compact receipt instead of full form JSON. First inclusive times add per-burst priming.",
      "RSS includes one worker and descendants, sampled roughly every 100 ms. Shared memory can double count. Sampling can miss peaks.",
    ],
  };
  const bursts = [];
  const processes = new Map();
  const file = process.env.RESULTS || "bench/sdk4-latest.json";
  try {
    for (const name of choices) {
      const child = fork(fileURLToPath(import.meta.url), [name], {
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
      processes.set(name, child);
      assert.equal(await receive(child), "ready");
    }
    for (let wave = 0; wave <= waves; wave++) {
      for (let offset = 0; offset < choices.length; offset++) {
        const variant = choices[(offset + wave) % choices.length];
        const child = processes.get(variant);
        const samples = [await tree(child.pid)];
        let running = true;
        const sampling = (async () => {
          while (running) {
            await sleep(100);
            if (running) samples.push(await tree(child.pid));
          }
        })();
        const reply = receive(child);
        child.send(wave);
        let b;
        try {
          b = await reply;
        } finally {
          running = false;
          await sampling;
        }
        const endMiB = await tree(child.pid);
        samples.push(endMiB);
        b.peakMiB = Math.max(...samples, b.afterPrimeMiB);
        b.endMiB = endMiB;
        b.samples = samples.length;
        for (const r of b.rows) {
          if (r.output)
            r.tokens = r.output.reduce(
              (n, line) => n + tokenizer.encode(line, [], []).length,
              0,
            );
          if (variant === choices[2] && r.pass) {
            r.compactTokens = r.short
              ? tokenizer.encode(r.output[0], [], []).length +
                tokenizer.encode(r.short, [], []).length
              : r.tokens;
          }
          delete r.short;
          delete r.output;
        }
        const good = b.rows.filter((r) => r.pass);
        b.firstVerifiedMs = good.length
          ? Math.min(...good.map((x) => x.elapsedMs))
          : null;
        b.firstVerifiedInclusiveMs =
          b.firstVerifiedMs === null
            ? null
            : round(b.firstVerifiedMs + b.primeMs);
        b.allSettledMs = Math.max(...b.rows.map((x) => x.elapsedMs));
        bursts.push(b);
        console.log(
          wave,
          variant,
          good.length,
          b.firstVerifiedMs,
          b.allSettledMs,
          b.peakMiB,
        );
        writeFileSync(file, JSON.stringify({ meta, bursts }, null, 2) + "\n");
        await sleep(300);
      }
    }
  } finally {
    await Promise.allSettled(
      Array.from(processes.values(), async (child) => {
        if (child.connected) {
          const exited = once(child, "exit");
          child.send("close");
          await exited;
        }
      }),
    );
  }
  const summary = ["cold", "warm", "all"].flatMap((p) =>
    choices.map((v) => summarize(bursts, v, p)),
  );
  writeFileSync(
    file,
    JSON.stringify({ meta, summary, bursts }, null, 2) + "\n",
  );
  if (bursts.some((b) => b.rows.some((r) => !r.pass))) process.exitCode = 1;
}
function checkReport(file) {
  const { meta, summary, bursts } = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(meta.baseline, "3.1.0");
  assert.match(meta.candidate, /^4\.0\./);
  assert.ok(Number.isInteger(meta.warmWaves) && meta.warmWaves > 0);
  assert.equal(bursts.length, choices.length * (meta.warmWaves + 1));
  assert.deepEqual(
    meta.tasks.map((t) => t.url),
    targets.map((t) => t.url),
  );
  for (const [index, b] of bursts.entries()) {
    assert.equal(b.wave, Math.floor(index / choices.length));
    assert.equal(b.variant, choices[(index + b.wave) % choices.length]);
    assert.ok(
      b.peakMiB >= b.afterPrimeMiB &&
        b.peakMiB >= b.endMiB &&
        b.endMiB > 0 &&
        b.samples >= 2,
    );
    assert.equal(b.rows.length, targets.length);
    for (const [i, r] of b.rows.entries()) {
      const task = targets[(i + b.wave) % targets.length];
      assert.equal(r.name, task.name);
      assert.equal(typeof r.pass, "boolean");
      assert.ok(!("output" in r) && !("short" in r));
      for (const v of [
        r.queueMs,
        r.processingMs,
        r.elapsedMs,
        r.inclusiveMs,
        b.primeMs,
      ])
        assert.ok(Number.isFinite(v) && v >= 0);
      assert.ok(Math.abs(r.queueMs + r.processingMs - r.elapsedMs) < 0.003);
      assert.ok(Math.abs(r.elapsedMs + b.primeMs - r.inclusiveMs) < 0.003);
      if (r.pass) {
        assert.ok(Number.isSafeInteger(r.tokens) && r.tokens > 0);
        assert.ok(r.acquireMs >= 0 && r.openMs > 0 && r.readMs >= 0);
        if (task.fields) assert.ok(r.fillMs > 0);
      } else assert.ok(r.error);
    }
    const good = b.rows.filter((r) => r.pass);
    assert.equal(
      b.firstVerifiedMs,
      good.length ? Math.min(...good.map((r) => r.elapsedMs)) : null,
    );
    if (meta.compactReceipts) {
      assert.equal(
        b.firstVerifiedInclusiveMs,
        b.firstVerifiedMs === null
          ? null
          : round(b.firstVerifiedMs + b.primeMs),
      );
      if (b.variant === choices[2])
        for (const r of good)
          assert.ok(
            Number.isSafeInteger(r.compactTokens) && r.compactTokens > 0,
          );
    }
    assert.equal(b.allSettledMs, Math.max(...b.rows.map((r) => r.elapsedMs)));
  }
  assert.deepEqual(
    summary,
    ["cold", "warm", "all"].flatMap((p) =>
      choices.map((v) => summarize(bursts, v, p)),
    ),
  );
  console.log(
    "Validated",
    bursts.length,
    "bursts and",
    summary.length,
    "paired summaries.",
  );
}
if (isMain) {
  if (checking) checkReport(process.env.RESULTS || "bench/sdk4-public.json");
  else if (process.send) await worker(process.argv[2]);
  else await main();
}
