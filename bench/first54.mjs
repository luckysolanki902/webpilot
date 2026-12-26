// Every visit starts its own Node process. No tokenizer, blank snapshot or
// browser from a previous task is allowed to warm a measured client.
import { execFileSync } from "node:child_process";
import { writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import assert from "node:assert/strict";
import { forms } from "./forms.mjs";
import { order } from "./sdk-drivers.mjs";

const root = createRequire(new URL("../package.json", import.meta.url));
const base = resolve(process.env.WEBPILOT52 || "bench/node_modules/webpilot52");
const clients = ["Webpilot 5.4", "Webpilot 5.2", "Playwright"];
const ms = (x) => Number(x.toFixed(3));
const viewport = { width: 1440, height: 900 };
const timeout = 15000;
const postCheckMs = 100;
const executablePath = process.env.WP_CHROMIUM;
const stable = process.env.FIRST_DEFAULT === "1";
async function visit(name, task) {
  const [url, , fields] = forms.find((f) => f[1] === task);
  const values = Object.fromEntries(fields.map(([, key, val]) => [key, val]));
  const isSDK = name !== "Playwright";
  const api = isSDK
    ? await import(
        pathToFileURL(resolve(name === clients[0] ? "." : base, "dist/sdk.js"))
          .href
      )
    : root("playwright");
  const start = performance.now();
  const browser = isSDK
    ? await api.Webpilot.launch({
        executablePath,
        timeout,
        sandbox: true,
        viewport,
      })
    : await api.chromium.launch({ executablePath, chromiumSandbox: true });
  try {
    const page = isSDK
      ? await browser.withPage((p) => p)
      : await browser.newPage({ viewport });
    page.setDefaultTimeout(timeout);
    const ready = performance.now();
    if (isSDK) await browser.open(url, { snapshot: false });
    else await page.goto(url, { waitUntil: "domcontentloaded" });
    const opened = performance.now();
    const check = () =>
      page.evaluate(
        ({ url, values }) =>
          location.href === url &&
          Object.entries(values).every(([key, value]) => {
            const els = document.getElementsByName(key);
            return (
              els.length === 1 &&
              els[0].value === value &&
              els[0].validity.valid &&
              els[0].getAttribute("aria-invalid") !== "true"
            );
          }),
        { url, values },
      );
    let receipt;
    if (isSDK) {
      receipt = await browser.fillNamed(values, stable ? {} : { stableMs: 0 });
      assert.equal(receipt.status, "verified");
    } else {
      for (const [key, value] of Object.entries(values))
        await page.locator('[name="' + key + '"]').fill(value);
      assert(await check());
      if (stable) {
        await pause(100);
        assert(await check());
      }
    }
    const end = performance.now();
    await pause(postCheckMs);
    assert(await check(), "fields changed or page moved");
    const result = {
      readyMs: ms(ready - start),
      openMs: ms(opened - ready),
      actionMs: ms(end - opened),
      totalMs: ms(end - ready),
      workflowMs: ms(end - start),
    };
    if (receipt) {
      const report = JSON.parse(receipt.text);
      assert.equal(report.completed, fields.length);
      assert.deepEqual(
        report.fields,
        fields.map(() => "checked"),
      );
      const history = JSON.parse(
        (await browser.request({ op: "history" })).text,
      );
      const last = history.at(-1);
      assert.equal(last.op, "fill_form");
      Object.assign(result, {
        receipt: receipt.text,
        tokens: last.tokens,
        path: report.path,
      });
    }
    return result;
  } finally {
    await browser.close();
  }
}
if (process.argv[2] === "--child") {
  const result = await visit(process.argv[3], process.argv[4]);
  console.log(JSON.stringify(result));
} else {
  const rounds = Number(process.env.ROUNDS ?? 4);
  assert(Number.isInteger(rounds) && rounds >= 4 && rounds <= 12);
  const file =
    process.env.RESULTS ??
    "bench/runs/sdk54-" + (stable ? "default" : "first") + ".json";
  assert(!existsSync(file), "Choose an unused output path");
  const baseline = createRequire(resolve(base, "package.json"));
  const versions = {
    candidate: root("./package.json").version,
    baseline: baseline("./package.json").version,
    playwright: root("playwright/package.json").version,
    baselinePlaywright: baseline("playwright/package.json").version,
  };
  assert.match(versions.candidate, /^5\.4\./);
  assert.equal(versions.baseline, "5.2.0");
  assert.equal(versions.playwright, versions.baselinePlaywright);
  const meta = {
    date: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    rounds,
    versions,
    postCheckMs,
    stableMs: stable ? 100 : 0,
    tokenAccounting: "exact",
    browser: execFileSync(executablePath, ["--version"], {
      encoding: "utf8",
    }).trim(),
  };
  const rows = [];
  // The reference encoder runs in the parent only. Child timing includes
  // all accounting performed by the SDK in its default configuration.
  const encoder = root("js-tiktoken").getEncoding("o200k_base");
  for (let r = 0; r < rounds; r++)
    for (const [i, [, task]] of forms.entries())
      for (const name of order(clients, i, r)) {
        const row = { name, task, round: r + 1, pass: false };
        try {
          const { receipt, ...timing } = JSON.parse(
            execFileSync(
              process.execPath,
              [fileURLToPath(import.meta.url), "--child", name, task],
              {
                encoding: "utf8",
                timeout: 60000,
                stdio: ["ignore", "pipe", "inherit"],
              },
            ),
          );
          Object.assign(row, timing);
          if (name !== "Playwright") {
            row.exact =
              typeof receipt === "string" &&
              encoder.encode(receipt, [], []).length === row.tokens;
            assert(row.exact, "Token count mismatch");
          }
          row.pass = true;
        } catch (err) {
          row.failure = err.code || "failed";
          process.exitCode = 1;
        }
        rows.push(row);
        writeFileSync(file, JSON.stringify({ meta, rows }, null, 2) + "\n");
        console.log(JSON.stringify(row));
      }
}
