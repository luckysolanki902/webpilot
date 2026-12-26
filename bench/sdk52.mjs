// Public, non-submitting demos only. Reuse the 4.0 burst harness and its offline
// report validator. The "-native" suffix selects a custom driver in that harness.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
process.env.WAVES ??= "6";
process.env.WARM_PAGES ??= "0";
const { runComparison, tree, metrics, writeComparison } =
  await import("./sdk4.mjs");

const fromRoot = createRequire(new URL("../package.json", import.meta.url));
const ms = (v) => Math.round(v * 1000) / 1000;
const now = () => performance.now();

// Deliberately independent of both clients' fill receipts.
function verify({ selector, url, expected, fields = [] }) {
  const matches = document.querySelectorAll(selector);
  return (
    location.href === url &&
    matches.length === 1 &&
    matches[0].innerText.trim() === expected &&
    fields.every(([, name, value]) => {
      const inputs = document.getElementsByName(name);
      return (
        inputs.length === 1 &&
        inputs[0].value === value &&
        inputs[0].validity.valid &&
        inputs[0].getAttribute("aria-invalid") !== "true"
      );
    })
  );
}

// Playwright's fill() has no receipt. Read back the fields before and after
// the same 100 ms used by fillNamed, then run a separate final DOM oracle.
async function fill(page, fields) {
  for (const [, name, value] of fields)
    await page.locator('[name="' + name + '"]').fill(value);
  const check = () =>
    page.evaluate(
      (fields) =>
        fields.every(([, name, value]) => {
          const el = document.getElementsByName(name)[0];
          return (
            el?.value === value &&
            el.validity.valid &&
            el.getAttribute("aria-invalid") !== "true" &&
            !el.closest('[aria-busy="true" i]')
          );
        }),
      fields,
    );
  assert.ok(await check());
  await sleep(100);
  assert.ok(await check());
  return fields.length + "/" + fields.length + " checked (playwright)";
}

function playwright({ targets, capacity, warmPages, timeout }) {
  assert.equal(warmPages, 0, "Use WARM_PAGES=0 for the three-way comparison");
  const { chromium } = fromRoot("playwright");
  let launch;
  async function job(target, start) {
    const begin = now();
    const row = { name: target.name, queueMs: ms(begin - start), pass: false };
    let stage = "acquire";
    try {
      const browser = await (launch ??= chromium.launch({
        chromiumSandbox: true,
      }));
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      try {
        const ready = now();
        row.acquireMs = ms(ready - begin);
        stage = "navigate";
        ctx.setDefaultTimeout(timeout);
        const page = await ctx.newPage();
        await page.goto(target.url, { waitUntil: "domcontentloaded" });
        const open = now();
        row.openMs = ms(open - ready);
        stage = "read";
        const text = (await page.locator(target.selector).innerText()).trim();
        assert.equal(text, target.expected);
        row.output = [text];
        row.readMs = ms(now() - open);
        if (target.fields) {
          stage = "fill";
          const edit = now();
          row.short = await fill(page, target.fields);
          // Only the normalized token metric adds this synthetic receipt.
          row.fillMs = ms(now() - edit);
        }
        stage = "oracle";
        assert.ok(await page.evaluate(verify, target));
        stage = "release";
      } finally {
        await ctx.close();
      }
      row.pass = true;
    } catch {
      row.error = stage;
    }
    const finish = now();
    row.processingMs = ms(finish - begin);
    row.elapsedMs = row.inclusiveMs = ms(finish - start);
    return row;
  }
  return {
    async burst(wave) {
      const afterPrimeMiB = await tree(process.pid);
      const order = targets.map((_, i) => targets[(i + wave) % targets.length]);
      const rows = [];
      let next = 0;
      const start = now();
      await Promise.all(
        Array.from({ length: capacity }, async () => {
          while (next < order.length) {
            const i = next++;
            rows[i] = await job(order[i], start);
          }
        }),
      );
      return { rows, afterPrimeMiB, primeMs: 0 };
    },
    async close() {
      await (await launch)?.close();
    },
  };
}

if (process.argv[2] !== "--check") {
  assert.equal(process.env.WARM_PAGES, "0", "Set WARM_PAGES=0 before running");
  assert.ok(
    !process.env.WP_CHROMIUM,
    "Use the same bundled Chromium for all three clients",
  );
}
export const suite = {
  choices: ["5.0-compact", "5.2-compact", "Playwright-native"],
  baseline: resolve(process.env.WEBPILOT50 || "bench/node_modules/webpilot50"),
  baselineVersion: "5.0.1",
  candidateVersion: "5.2.",
  note: "Playwright-native is the direct Playwright Node API, no Webpilot or Rust. No blank pages are primed. Webpilot uses compactView and fillNamed. Playwright uses innerText, sequential locator.fill and before/after readback over 100 ms. Compare compactTokens for matching outputs. Playwright returns no fill receipt. Only compactTokens adds an adapter-generated receipt for Playwright.",
  entry: import.meta.url,
  report: "bench/sdk52-public.json",
  output: "bench/runs/sdk52.json",
  createNative: playwright,
};

// New actions have no 5.0.1 equivalents. Check actual effects against the
// underlying Playwright API on public demo pages using only synthetic data.
const uploadBody = "Synthetic draft";
export const scenarios = [
  {
    url: "https://www.selenium.dev/selenium/web/web-form.html",
    step: {
      op: "upload",
      selector: 'input[type="file"]',
      files: [
        {
          name: "draft.txt",
          mimeType: "text/plain",
          base64: Buffer.from(uploadBody).toString("base64"),
        },
      ],
    },
  },
  {
    url: "https://the-internet.herokuapp.com/javascript_alerts",
    step: {
      op: "dialog",
      selector: 'button[onclick="jsPrompt()"]',
      kind: "prompt",
      message: "I am a JS prompt",
      accept: true,
      promptText: "Webpilot demo",
    },
  },
  {
    url: "https://quotes.toscrape.com/",
    step: { op: "pdf", includeBase64: true, format: "Letter" },
  },
];
const clients = ["Webpilot", "Playwright"];
const actionPlan = Array.from({ length: 6 }, (_, round) =>
  scenarios.flatMap((_, i) => {
    const task = scenarios[(round + i) % scenarios.length];
    return clients.map((_, j) => ({
      round,
      client: clients[(round + j) % 2],
      task: task.step.op,
    }));
  }),
).flat();
export async function direct(page, step) {
  if (step.op === "upload") {
    const { name, mimeType, base64 } = step.files[0];
    await page
      .locator(step.selector)
      .setInputFiles({ name, mimeType, buffer: Buffer.from(base64, "base64") });
    return;
  }
  if (step.op === "dialog") {
    await Promise.all([
      page.waitForEvent("dialog").then(async (dialog) => {
        if (dialog.type() !== step.kind || dialog.message() !== step.message) {
          await dialog.dismiss();
          throw Error("Unexpected dialog");
        }
        await dialog.accept(step.promptText);
      }),
      page.locator(step.selector).click(),
    ]);
    return;
  }
  return page.pdf({ format: step.format });
}

export async function verifyAction(page, url, step, bytes) {
  assert.equal(page.url(), url);
  if (step.op === "upload") {
    const selected = await page
      .locator(step.selector)
      .evaluate(async (input) =>
        Promise.all(
          Array.from(input.files, async (f) => [
            f.name,
            f.type,
            await f.text(),
          ]),
        ),
      );
    assert.deepEqual(selected, [["draft.txt", "text/plain", uploadBody]]);
  } else if (step.op === "dialog") {
    assert.equal(
      (await page.locator("#result").innerText()).trim(),
      "You entered: " + step.promptText,
    );
  } else {
    assert.ok(bytes.length > 1024);
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
    assert.ok(bytes.subarray(-64).includes("%%EOF"));
  }
}
async function actionTrials() {
  const { BrowserPool } = await import("../dist/sdk.js");
  const { chromium } = fromRoot("playwright");
  const version = fromRoot("./package.json").version;
  assert.ok(version.startsWith(suite.candidateVersion));
  const timeout = 15000;
  const pool = new BrowserPool({
    capacity: 1,
    timeout,
    sandbox: true,
    tokenAccounting: "upper-bound",
  });
  const browser = await chromium.launch({ chromiumSandbox: true });
  const rows = [];
  const meta = {
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    browser: browser.version(),
    playwright: fromRoot("playwright/package.json").version,
    candidate: version,
    timeout,
    tasks: scenarios.map(({ url, step }) => ({ url, action: step.op })),
    note: "Paired fresh contexts. Only the action call is timed, after page load. No retries. PDF export includes the SDK payload conversion. No forms submitted. Percentiles cover verified cases.",
  };
  try {
    for (const plan of actionPlan) {
      const row = { ...plan, pass: false };
      let stage = "setup",
        sdk,
        context;
      try {
        const { url, step } = scenarios.find((x) => x.step.op === row.task);
        const command = { ...step, origin: new URL(url).origin };
        let page;
        if (row.client === "Webpilot") {
          sdk = await pool.acquire();
          stage = "open";
          await sdk.open(url, { snapshot: false });
          // Test-only access for the same load barrier and independent verification.
          page = sdk.engine.current;
        } else {
          context = await browser.newContext({
            viewport: { width: 1440, height: 900 },
          });
          context.setDefaultTimeout(timeout);
          page = await context.newPage();
          stage = "open";
          await page.goto(url, { waitUntil: "domcontentloaded" });
        }
        await page.waitForLoadState("load");
        assert.equal(page.url(), url);
        stage = "action";
        const start = now();
        const reply = sdk
          ? await sdk.request(command)
          : await direct(page, command);
        row.actionMs = ms(now() - start);
        stage = "verify";
        let bytes = reply;
        if (sdk) {
          assert.equal(reply.status, "verified");
          if (step.op === "pdf") {
            const { base64, sha256 } = JSON.parse(reply.text);
            bytes = Buffer.from(base64, "base64");
            assert.equal(
              createHash("sha256").update(bytes).digest("hex"),
              sha256,
            );
          }
        }
        await verifyAction(page, url, step, bytes);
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
    await Promise.all([pool.close(), browser.close()]);
  }
  return { meta, rows, summary: actionSummary(rows) };
}
function actionSummary(rows) {
  return scenarios.flatMap(({ step }) =>
    clients.map((client) => {
      const matches = rows.filter(
        (r) => r.task === step.op && r.client === client,
      );
      const verified = matches.filter((r) => r.pass);
      return {
        task: step.op,
        client,
        attempted: matches.length,
        verified: verified.length,
        actionMs: metrics(verified.map((r) => r.actionMs)),
      };
    }),
  );
}
function checkActions(file) {
  const { meta, rows, summary } = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(meta.candidate.startsWith(suite.candidateVersion));
  assert.deepEqual(
    meta.tasks,
    scenarios.map(({ url, step }) => ({ url, action: step.op })),
  );
  assert.equal(rows.length, actionPlan.length);
  rows.forEach(({ pass, error, actionMs, ...plan }, i) => {
    assert.deepEqual(plan, actionPlan[i]);
    assert.equal(typeof pass, "boolean");
    if (pass) assert.ok(!error && Number.isFinite(actionMs) && actionMs > 0);
    else assert.ok(["setup", "open", "action", "verify"].includes(error));
  });
  assert.deepEqual(summary, actionSummary(rows));
  console.log("Checked", rows.length, "action attempts");
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
)
  await run52();
async function run52() {
  const mode = process.argv[2];
  if (!process.send && mode !== "--check")
    mkdirSync("bench/runs", { recursive: true });
  if (mode === "--actions") {
    const file = process.env.ACTION_RESULTS || "bench/runs/sdk52-actions.json";
    const report = await actionTrials();
    writeComparison(file, report);
    checkActions(file);
    if (report.rows.some((row) => !row.pass)) process.exitCode = 1;
  } else if (mode === "--check" && process.argv[3] === "--release") {
    assert.ok(
      !process.env.RESULTS && !process.env.ACTION_RESULTS,
      "Unset RESULTS and ACTION_RESULTS to validate the release reports",
    );
    const common = ["public", "repeat"].map(
      (name) => "bench/sdk52-release-" + name + ".json",
    );
    const actions = "bench/sdk52-release-actions.json";
    for (const report of common) {
      await runComparison({ ...suite, report });
      const { meta } = JSON.parse(readFileSync(report, "utf8"));
      assert.equal(meta.capacity, 2);
      assert.equal(meta.warmWaves, 6);
      assert.equal(meta.warmPages, 0);
      assert.equal(meta.compactReceipts, true);
    }
    checkActions(actions);
    const runs = [...common, actions].map(
      (file) => JSON.parse(readFileSync(file, "utf8")).meta,
    );
    assert.equal(new Set(runs.map((run) => run.date)).size, runs.length);
    for (const key of [
      "candidate",
      "playwright",
      "browser",
      "node",
      "platform",
      "arch",
      "timeout",
    ])
      assert.ok(
        runs.every((run) => run[key] && run[key] === runs[0][key]),
        "Inconsistent " + key,
      );
  } else {
    await runComparison(suite);
    if (mode === "--check") {
      if (!process.env.RESULTS)
        await runComparison({ ...suite, report: "bench/sdk52-repeat.json" });
      checkActions(process.env.ACTION_RESULTS || "bench/sdk52-actions.json");
    }
  }
}
