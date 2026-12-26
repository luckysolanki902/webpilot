// Run from the repository root after building. No submissions or client retries.
import { Webpilot } from "../dist/sdk.js";
import { drivers, order } from "./sdk-drivers.mjs";
import puppeteer from "puppeteer-core";
import { forms } from "./forms.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

// The CLI under bench/ depends on a different Playwright. Compare with the
// same stable release used by the SDK, and record what actually resolved.
const root = createRequire(new URL("../package.json", import.meta.url));
const { chromium } = root("playwright");
const version = (relative) =>
  JSON.parse(readFileSync(new URL(relative, import.meta.url))).version;
const rounds = Number(process.env.ROUNDS ?? 8);
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 12)
  throw Error("Use 1–12 rounds");
const formsOnly = process.env.FORMS_ONLY === "1";
const file = process.env.RESULTS || "bench/sdk-latest.json";
const timeout = 15000;
const viewport = { width: 1440, height: 900 };
const exe = process.env.WP_CHROMIUM || chromium.executablePath();
const tasks = formsOnly
  ? forms
  : [
      ["https://quotes.toscrape.com/", "Login", "login"],
      ["https://the-internet.herokuapp.com/", "Checkboxes", "checkboxes"],
      ...forms,
    ];
const candidateVersion = version("../package.json");
const names = drivers(candidateVersion);
const legacy = names.includes("Webpilot 3.0");
const compare52 = ["Webpilot 5.3", "Webpilot 5.4"].includes(names[0]);
const base = resolve(process.env.WEBPILOT52 || "bench/node_modules/webpilot52");
const baseFile = pathToFileURL(resolve(base, "dist/sdk.js"));
const Baseline = legacy
  ? (await import("webpilot30")).Webpilot
  : compare52
    ? (await import(baseFile.href)).Webpilot
    : undefined;
const postCheckMs = 100;
const meta = {
  date: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  browser: execFileSync(exe, ["--version"], { encoding: "utf8" }).trim(),
  versions: {
    candidate: candidateVersion,
    ...(legacy
      ? {
          baseline: version("node_modules/webpilot30/package.json"),
          baselinePlaywright: createRequire(import.meta.resolve("webpilot30"))(
            "playwright/package.json",
          ).version,
        }
      : compare52
        ? {
            baseline: JSON.parse(readFileSync(resolve(base, "package.json")))
              .version,
            baselinePlaywright: createRequire(baseFile)(
              "playwright/package.json",
            ).version,
          }
        : {}),
    playwright: root("playwright/package.json").version,
    puppeteer: version("node_modules/puppeteer-core/package.json"),
  },
  rounds,
  formsOnly,
  timeout,
  viewport,
  postCheckMs,
};
if (
  legacy &&
  (meta.versions.baseline !== "3.0.0" ||
    meta.versions.baselinePlaywright !== meta.versions.playwright)
)
  throw Error("Expected frozen 3.0.0 baseline on the same Playwright");

if (
  compare52 &&
  (meta.versions.baseline !== "5.2.0" ||
    meta.versions.baselinePlaywright !== meta.versions.playwright)
)
  throw Error("Expected Webpilot 5.2.0 with the same Playwright");
async function client(name) {
  const candidate = name === names[0];
  if (
    candidate ||
    name === "Webpilot 3.0" ||
    (compare52 && name === names[1])
  ) {
    const sdk = await (candidate ? Webpilot : Baseline).launch({
      timeout,
      executablePath: exe,
      viewport,
      ...(compare52 ? { sandbox: true } : {}),
    });
    try {
      await sdk.snapshot();
      // Test-only read access to the initial page for a common DOM oracle.
      // Avoid installing a context hook, which changes service worker policy.
      const page = sdk.engine.current;
      if (!page) throw Error("Missing page for post-check");
      return {
        page,
        close: () => sdk.close(),
        open: (url) => sdk.open(url, { snapshot: false }),
        async navigate(label, expected) {
          const reply = await sdk.click(label, {
            role: "link",
            expect: { url: expected },
          });
          await page.waitForLoadState("domcontentloaded");
          return reply.status === "verified";
        },
        fill: (fields) =>
          !legacy
            ? sdk.fillNamed(
                Object.fromEntries(
                  fields.map(([, key, value]) => [key, value]),
                ),
                { stableMs: 0 },
              )
            : sdk.request({
                op: "fill_form",
                stableMs: 0,
                ...(candidate ? { fast: true } : {}),
                groups: [
                  {
                    fields: fields.map(([, fieldName, value]) => ({
                      fieldName,
                      value,
                    })),
                  },
                ],
              }),
      };
    } catch (e) {
      await sdk.close();
      throw e;
    }
  }
  const pw = name === "Playwright";
  const browser = pw
    ? await chromium.launch({
        executablePath: exe,
        ...(compare52 ? { chromiumSandbox: true } : {}),
      })
    : await puppeteer.launch({
        executablePath: exe,
        headless: "shell",
        defaultViewport: viewport,
      });
  try {
    const page = pw
      ? await browser.newPage({ viewport })
      : await browser.newPage();
    page.setDefaultTimeout(timeout);
    return {
      page,
      close: () => browser.close(),
      open: (url) => page.goto(url, { waitUntil: "domcontentloaded" }),
      async navigate(label, expected) {
        const locator = pw
          ? page.getByRole("link", { name: label, exact: true })
          : page.locator('::-p-aria([name="' + label + '"][role="link"])');
        await Promise.all([
          pw
            ? page.waitForURL(expected, { waitUntil: "domcontentloaded" })
            : page.waitForNavigation({ waitUntil: "domcontentloaded" }),
          locator.click(),
        ]);
        return page.url() === expected;
      },
      async fill(fields) {
        for (const [, key, value] of fields)
          await page.locator('[name="' + key + '"]').fill(value);
        return page.evaluate(
          (fields) =>
            fields.every(
              ([, key, value]) =>
                document.getElementsByName(key)[0]?.value === value,
            ),
          fields,
        );
      },
    };
  } catch (e) {
    await browser.close();
    throw e;
  }
}

// The same independent oracle runs on every driver after timing stops.
function verify({ url, fields, label }) {
  if (location.href !== url) return false;
  if (!fields)
    return Boolean(
      document.querySelector(
        label === "Login"
          ? 'input[name="username"]'
          : '#checkboxes input[type="checkbox"]',
      ),
    );
  return fields.every(([, key, value]) => {
    const matches = document.getElementsByName(key),
      el = matches[0];
    return (
      matches.length === 1 &&
      el.value === value &&
      el.validity.valid &&
      el.getAttribute("aria-invalid") !== "true"
    );
  });
}

const ms = (v) => Number(v.toFixed(3));
async function trial(c, name, [url, label, target], round) {
  const form = Array.isArray(target),
    expected = form ? url : url + target;
  const row = {
    name,
    task: label,
    group: form ? "forms" : "navigation",
    round,
    pass: false,
  };
  let stage = "open";
  const start = performance.now();
  try {
    await c.open(url);
    const opened = performance.now();
    stage = "action";
    const result = form
      ? await c.fill(target)
      : await c.navigate(label, expected);
    const end = performance.now();
    row.openMs = ms(opened - start);
    row.actionMs = ms(end - opened);
    row.totalMs = ms(end - start);
    stage = "receipt";
    if (form && (name === names[0] || (compare52 && name === names[1]))) {
      row.path = JSON.parse(result.text).path;
      if (!["cdp", "playwright"].includes(row.path))
        throw Error("Unexpected path");
    }
    if (result !== true && result.status !== "verified")
      throw Error("Unverified action");
    stage = "postcheck";
    await sleep(postCheckMs);
    if (
      !(await c.page.evaluate(verify, {
        url: expected,
        fields: form ? target : null,
        label,
      }))
    )
      throw Error("DOM mismatch");
    row.pass = true;
  } catch (error) {
    row.failure = {
      stage,
      elapsedMs: ms(performance.now() - start),
      code: error.code ?? error.name,
    };
    console.error(name, label, stage, String(error.message).slice(0, 160));
  }
  return row;
}

const rows = [],
  startup = {},
  sessions = {};
function stats(a) {
  if (!a.length) return null;
  a.sort((a, b) => a - b);
  const n = a.length;
  return {
    p50: ms((a[Math.floor(n / 2)] + a[Math.floor((n - 1) / 2)]) / 2),
    p95: a[Math.ceil(n * 0.95) - 1],
    max: a[n - 1],
  };
}
function summary() {
  const result = [];
  for (const name of names)
    for (const group of ["navigation", "forms"]) {
      const attempts = rows.filter((r) => r.name === name && r.group === group);
      if (!attempts.length) continue;
      const passed = attempts.filter((r) => r.pass);
      result.push({
        name,
        group,
        attempts: attempts.length,
        passed: passed.length,
        openMs: stats(passed.map((r) => r.openMs)),
        actionMs: stats(passed.map((r) => r.actionMs)),
        totalMs: stats(passed.map((r) => r.totalMs)),
        ...(group === "forms"
          ? { actionsUnder25ms: passed.filter((r) => r.actionMs < 25).length }
          : {}),
      });
    }
  return result;
}
const save = () =>
  writeFileSync(
    file,
    JSON.stringify({ meta, startup, rows, summary: summary() }, null, 2) + "\n",
  );
try {
  for (const name of names) {
    const t = performance.now();
    sessions[name] = await client(name);
    startup[name] = ms(performance.now() - t);
  }
  for (let r = 0; r < rounds; r++) {
    for (const [i, task] of tasks.entries()) {
      for (const name of order(names, i, r)) {
        const row = await trial(sessions[name], name, task, r + 1);
        rows.push(row);
        console.log(JSON.stringify(row));
        save();
      }
    }
  }
} finally {
  await Promise.allSettled(Object.values(sessions).map((c) => c.close()));
}
for (const item of summary()) console.log(JSON.stringify(item));
if (rows.some((r) => !r.pass)) process.exitCode = 1;
