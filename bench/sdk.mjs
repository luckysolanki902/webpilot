import { Webpilot } from "../dist/sdk.js";
import { chromium } from "playwright";
import puppeteer from "puppeteer-core";
import { forms } from "./forms.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const rounds = Number(process.env.ROUNDS ?? 6),
  exe = process.env.WP_CHROMIUM || chromium.executablePath();
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 12)
  throw Error("Use 1–12 rounds");
const file = process.env.RESULTS || "bench/sdk-latest.json";
const names = ["Webpilot", "Playwright", "Puppeteer", "Webpilot direct"];
const tasks = [
  ["https://quotes.toscrape.com/", "Login", "login"],
  ["https://the-internet.herokuapp.com/", "Checkboxes", "checkboxes"],
  ...forms,
];
const rows = [],
  startup = {},
  sessions = {};
const pkg = (path) => JSON.parse(readFileSync(path + "/package.json")).version;
const meta = {
  date: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  browser: execFileSync(exe, ["--version"], { encoding: "utf8" }).trim(),
  versions: [
    pkg("."),
    pkg("bench/node_modules/playwright"),
    pkg("bench/node_modules/puppeteer-core"),
  ],
  rounds,
};
const save = () =>
  writeFileSync(file, JSON.stringify({ meta, startup, rows }, null, 2) + "\n");
const timeout = 15000;
async function client(name) {
  if (name.startsWith("Webpilot")) {
    const sdk = await Webpilot.launch({ timeout, executablePath: exe });
    await sdk.snapshot();
    return {
      close: () => sdk.close(),
      async trial([url, label, target], mark) {
        const direct = name === "Webpilot direct";
        const { text } = await sdk.open(
          url,
          direct ? { snapshot: false } : { full: true },
        );
        mark();
        if (typeof target === "string")
          return (
            (
              await sdk.click(label, {
                role: "link",
                expect: { url: url + target },
              })
            ).status === "verified"
          );
        if (direct)
          return (
            (
              await sdk.request({
                op: "fill_form",
                stableMs: 0,
                groups: [
                  {
                    fields: target.map(([, fieldName, value]) => ({
                      fieldName,
                      value,
                    })),
                  },
                ],
              })
            ).status === "verified"
          );
        const fields = target.map(([label, , value]) => {
          const line = text
            .split("\n")
            .find((s) => s.includes("textbox") && s.includes(label));
          return { elementId: Number(line?.match(/@(\d+)/)?.[1]), value };
        });
        return (
          (await sdk.request({ op: "fill_form", groups: [{ fields }] }))
            .status === "verified"
        );
      },
    };
  }
  const pw = name === "Playwright";
  const b = pw
    ? await chromium.launch({ executablePath: exe })
    : await puppeteer.launch({
        executablePath: exe,
        headless: "shell",
        defaultViewport: { width: 1440, height: 900 },
      });
  try {
    const p = pw
      ? await b.newPage({ viewport: { width: 1440, height: 900 } })
      : await b.newPage();
    p.setDefaultTimeout(timeout);
    return {
      close: () => b.close(),
      async trial([url, label, target], mark) {
        await p.goto(url, { waitUntil: "domcontentloaded" });
        mark();
        if (typeof target === "string") {
          const expected = url + target;
          const locator = pw
            ? p.getByRole("link", { name: label, exact: true })
            : p.locator('::-p-aria([name="' + label + '"][role="link"])');
          await Promise.all([
            pw
              ? p.waitForURL(expected, { waitUntil: "domcontentloaded" })
              : p.waitForNavigation({ waitUntil: "domcontentloaded" }),
            locator.click(),
          ]);
          return p.url() === expected;
        }
        for (const [, key, value] of target)
          await p.locator('[name="' + key + '"]').fill(value);
        return p.evaluate(
          (fields) =>
            fields.every(
              ([, key, value]) =>
                document.getElementsByName(key)[0]?.value === value,
            ),
          target,
        );
      },
    };
  } catch (e) {
    await b.close();
    throw e;
  }
}
try {
  for (const name of names) {
    const start = performance.now();
    sessions[name] = await client(name);
    startup[name] = Math.round(performance.now() - start);
  }
  for (let r = 0; r < rounds; r++)
    for (const [i, task] of tasks.entries())
      for (let k = 0; k < names.length; k++) {
        const name = names[(i + r + k) % names.length],
          start = performance.now();
        let pass = false,
          openMs = null;
        try {
          pass = await sessions[name].trial(task, () => {
            openMs = Math.round(performance.now() - start);
          });
        } catch (e) {
          console.error(name, task[1], e.message.slice(0, 160));
        }
        const row = {
          name,
          task: task[1],
          round: r + 1,
          pass,
          openMs,
          ms: Math.round(performance.now() - start),
        };
        rows.push(row);
        console.log(row);
        save();
      }
} finally {
  await Promise.allSettled(Object.values(sessions).map((c) => c.close()));
}
for (const name of names)
  for (const group of [true, false]) {
    const attempts = rows.filter(
      (r) =>
        r.name === name && ["Login", "Checkboxes"].includes(r.task) === group,
    );
    const a = attempts
        .filter((r) => r.pass)
        .map((r) => r.ms)
        .sort((a, b) => a - b),
      n = a.length;
    console.log(
      name,
      group ? "nav" : "forms",
      n + "/" + attempts.length,
      "median",
      (a[Math.floor(n / 2)] + a[Math.floor((n - 1) / 2)]) / 2,
      "p95",
      a[Math.ceil(n * 0.95) - 1],
    );
  }
if (rows.some((r) => !r.pass)) process.exitCode = 1;
