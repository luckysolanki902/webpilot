import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getEncoding } from "js-tiktoken";
const enc = getEncoding("o200k_base"),
  tok = (t) => enc.encode(t, [], []).length;
import { forms, formTrial } from "./forms.mjs";
const tasks = process.env.FORMS
  ? forms
  : [
      ["https://quotes.toscrape.com/", "Login", "login"],
      [
        "https://books.toscrape.com/",
        "Travel",
        "catalogue/category/books/travel_2/index.html",
      ],
      ["https://the-internet.herokuapp.com/", "Checkboxes", "checkboxes"],
      ["https://playwright.dev/", "Get started", "docs/intro"],
    ];
const exe = process.env.WP_CHROMIUM;
if (!exe) throw Error("Set WP_CHROMIUM to the shared Chromium executable");
const dir = mkdtempSync(join(tmpdir(), "wpbench-")),
  sid = "wp" + process.pid;
const bin = (name) =>
  resolve(process.env.BENCH_BIN ?? "bench/node_modules/.bin", name);
const exec = promisify(execFile);
const cli = async (...args) =>
  (
    await exec(bin("playwright-cli"), ["-s=" + sid, ...args], {
      cwd: dir,
      timeout: 45000,
    })
  ).stdout;
const agent = async (...args) =>
  (
    await exec(bin("agent-browser"), ["--session", sid, ...args], {
      cwd: dir,
      timeout: 45000,
    })
  ).stdout;
const clients = {};
const names = ["Webpilot", "Playwright MCP", "Playwright CLI", "Agent Browser"];
if (process.env.WP_BASELINE) names.push("Webpilot 2.1");
const results = [];
const out = process.env.RESULTS ?? "bench/latest.json";
async function connect(name, command, args) {
  const c = new Client({ name: "webpilot-benchmark", version: "2.0" });
  await c.connect(
    new StdioClientTransport({ command, args, env: process.env, cwd: dir }),
  );
  clients[name] = async (tool, params) => {
    const r = await c.callTool({ name: tool, arguments: params });
    const t = r.content.map((i) => i.text).join("\n");
    if (r.isError) throw Error("Tool error " + t.slice(0, 100));
    return t;
  };
  return c;
}
async function trial(name, [url, label, path], round) {
  if (process.env.FORMS) {
    const row = await formTrial(name, [url, label, path], round, {
      clients,
      cli,
      agent,
      tok,
      dir,
    });
    results.push(row);
    console.log(JSON.stringify(row));
    writeFileSync(out, JSON.stringify(results, null, 2) + "\n");
    return;
  }
  const expected = url + path;
  const t = performance.now();
  let calls = 0,
    output = [],
    stage = "navigate",
    openMs,
    pass = false;
  let focusView, focusLine;
  const get = async (promise) => {
    calls++;
    const s = await promise;
    output.push(s);
    return s;
  };
  try {
    const call = clients[name];
    let view, reply;
    if (name.startsWith("Webpilot")) {
      view = await get(
        call("web_navigate", {
          url,
          focus: label,
          budget: 120,
          timeout: 20000,
        }),
      );
    } else if (name === "Agent Browser") {
      await get(agent("open", url));
      view = await get(agent("snapshot", "-i"));
    } else {
      const nav = await get(
        call ? call("browser_navigate", { url }) : cli("goto", url),
      );
      const file = nav.match(/\[Snapshot\]\(([^)]+)\)/)?.[1];
      if (file) {
        const local = resolve(dir, file);
        if (!local.startsWith(dir + "/")) throw Error("Unexpected path");
        view = readFileSync(local, "utf8")
          .split("\n")
          .filter((s) => s.includes('link "' + label + '"'))
          .join("\n");
        output.push(view);
      } else view = nav;
    }
    openMs = Math.round(performance.now() - t);
    stage = "find";
    const line = view
      .split("\n")
      .find(
        (l) =>
          l.includes('link "' + label + '"') || l.includes("link " + label),
      );
    focusView = view;
    focusLine = line;
    const ref =
      line?.match(/\[ref=((?:f\d+)?e\d+)\]/)?.[1] ??
      line?.match(/@(\d+) /)?.[1];
    if (!ref) throw Error("Link missing " + view.slice(0, 140));
    stage = "click";
    if (name.startsWith("Webpilot"))
      reply = await get(
        call("web_click", {
          elementId: Number(ref),
          expect: { url: expected },
          timeout: 20000,
        }),
      );
    else if (name === "Agent Browser") {
      await get(agent("click", "@" + ref));
      reply = await get(agent("get", "url"));
    } else
      reply = await get(
        call
          ? call("browser_click", { target: ref, element: label })
          : cli("click", ref),
      );
    stage = "verify";
    const urlLine = reply
      .split("\n")
      .find(
        (l) =>
          l.startsWith("- Page URL: ") ||
          l.startsWith("verified: ") ||
          l.startsWith("https://"),
      );
    pass =
      urlLine?.replace(/^(?:- Page URL: |verified: )/, "").trim() === expected;
    if (!pass) console.log(name, "verification issue", reply.slice(0, 180));
  } catch (e) {
    console.error(name, stage, String(e).slice(0, 190));
  }
  const ms = Math.round(performance.now() - t);
  const tokens = output.reduce((n, s) => n + tok(s), 0);
  const filteredTokens = output.reduce(
    (n, s) => n + tok(s === focusView && focusLine ? focusLine : s),
    0,
  );
  const row = {
    filteredTokens,
    controlTokens: focusLine ? tok(focusLine.trim()) : undefined,
    name,
    round,
    label,
    pass,
    ms,
    openMs,
    calls,
    tokens,
    stage,
  };
  results.push(row);
  console.log(JSON.stringify(row));
  writeFileSync(out, JSON.stringify(results, null, 2) + "\n");
}
let wp, mcp, baseline;
try {
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      browser: {
        browserName: "chromium",
        launchOptions: { executablePath: exe, headless: true },
      },
      timeouts: { navigation: 20000, action: 20000 },
    }),
  );
  wp = await connect(names[0], process.execPath, [
    resolve("dist/index.js"),
    "--mcp",
    "--timeout",
    "20000",
  ]);
  mcp = await connect(names[1], bin("playwright-mcp"), [
    "--headless",
    "--isolated",
    "--executable-path",
    exe,
    "--timeout-navigation",
    "20000",
    "--timeout-action",
    "20000",
  ]);
  if (process.env.WP_BASELINE) {
    baseline = await connect("Webpilot 2.1", process.execPath, [
      resolve(process.env.WP_BASELINE),
      "--mcp",
      "--timeout",
      "20000",
    ]);
    await clients["Webpilot 2.1"]("web_snapshot", {});
  }
  await cli("open", "about:blank", "--config=config.json");
  await agent("--executable-path", exe, "open", "about:blank");
  await clients[names[0]]("web_snapshot", {});
  await clients[names[1]]("browser_snapshot", {});
  for (let round = 0; round < Number(process.env.ROUNDS ?? 3); round++)
    for (let i = 0; i < tasks.length; i++)
      for (let k = 0; k < names.length; k++)
        await trial(names[(i + round + k) % names.length], tasks[i], round + 1);
} finally {
  await Promise.allSettled([
    wp?.close(),
    baseline?.close(),
    mcp?.close(),
    cli("close"),
    agent("close"),
  ]);
  rmSync(dir, { recursive: true, force: true });
}
if (results.some((r) => !r.pass)) process.exitCode = 1;
