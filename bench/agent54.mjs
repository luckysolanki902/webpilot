// Warm cross-interface comparison. Start in the repo root after building.
// WP_CHROMIUM=/path/to/chrome-headless-shell node bench/agent54.mjs
// WEBPILOT_BIN may point to an installed webpilot-cli/dist/index.js.
// Use RESULTS to save the report. Use --check FILE for offline verification.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { getEncoding } from "js-tiktoken";
import { forms, formTrial } from "./forms.mjs";

const names = ["Webpilot MCP", "Agent Browser"];
const rounds = 4;
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const exec = promisify(execFile);

function* plan() {
  for (let round = 1; round <= rounds; round++)
    for (const [i, form] of forms.entries())
      for (let position = 0; position < names.length; position++)
        yield {
          name: names[(round - 1 + i + position) % names.length],
          form,
          round,
        };
}

export function checkAgentForms(report) {
  assert.deepEqual(
    report.clients.map((c) => c.name),
    names,
  );
  for (const client of report.clients)
    assert.match(client.version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
  assert.equal(report.rounds, rounds);
  const expected = [...plan()];
  assert.equal(report.rows.length, expected.length, "Incomplete trial matrix");
  for (const [index, row] of report.rows.entries()) {
    const { name, form, round } = expected[index];
    assert.deepEqual([row.name, row.task, row.round], [name, form[1], round]);
    assert.equal(
      row.pass,
      true,
      "Failed trial " + [name, form[1], round].join("/"),
    );
    assert.equal(row.stage, undefined, "Unexpected failure stage");
    for (const n of [row.ms, row.tokens])
      assert(Number.isSafeInteger(n) && n > 0);
  }
}

async function run() {
  assert(
    process.env.WP_CHROMIUM,
    "Set WP_CHROMIUM to the shared browser executable",
  );
  const exe = resolve(process.env.WP_CHROMIUM);
  const entry = resolve(process.env.WEBPILOT_BIN ?? "dist/index.js");
  const pkg = read(resolve(dirname(entry), "../package.json"));
  assert.equal(pkg.name, "webpilot-cli");
  const agentPackage = read("bench/node_modules/agent-browser/package.json");
  const report = {
    clients: [
      { name: names[0], version: pkg.version },
      { name: names[1], version: agentPackage.version },
    ],
    rounds,
    rows: [],
  };
  const target =
    process.env.RESULTS ?? "bench/runs/agent-" + Date.now() + ".json";
  const encoding = getEncoding("o200k_base");
  const tok = (text) => encoding.encode(text, [], []).length;
  const browser = (await exec(exe, ["--version"])).stdout.trim();
  console.log(browser, report.clients, target);
  // Refuse to overwrite an archived run. Save every attempt, even failed ones.
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(report) + "\n", { flag: "wx" });
  const dir = mkdtempSync(join(tmpdir(), "webpilot-forms-"));
  const session = "wpforms" + process.pid;
  const agent = async (...args) =>
    (
      await exec(
        resolve("bench/node_modules/.bin/agent-browser"),
        ["--session", session, ...args],
        { cwd: dir, timeout: 45000 },
      )
    ).stdout;
  const mcp = new Client({ name: "webpilot-forms", version: "1.0.0" });
  const call = async (name, args) => {
    const result = await mcp.callTool({ name, arguments: args });
    if (result.isError) throw Error("MCP failed for " + name);
    return result.content.map((part) => part.text).join("\n");
  };
  try {
    await mcp.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [entry, "--mcp", "--timeout", "20000"],
        env: { ...process.env, WP_CHROMIUM: exe },
        cwd: dir,
      }),
    );
    await call("web_snapshot", {});
    await agent("--executable-path", exe, "open", "about:blank");
    const adapters = { clients: { [names[0]]: call }, agent, tok, dir };
    for (const { name, form, round } of plan()) {
      // Both adapters open the page, discover controls, fill the same values
      // and explicitly read them back. No retries and no form submissions.
      const {
        label: task,
        pass,
        ms,
        tokens,
        stage,
      } = await formTrial(name, form, round, adapters);
      const row = {
        name,
        task,
        round,
        pass,
        ms,
        tokens,
        ...(!pass && { stage }),
      };
      report.rows.push(row);
      writeFileSync(target, JSON.stringify(report, null, 2) + "\n");
      console.log(row);
    }
  } finally {
    await Promise.allSettled([mcp.close(), agent("close")]);
    rmSync(dir, { recursive: true, force: true });
  }
  return report;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  assert(
    process.argv.length === 2 ||
      (process.argv.length === 4 && process.argv[2] === "--check"),
    "Usage: node bench/agent54.mjs [--check report.json]",
  );
  const report =
    process.argv[2] === "--check" ? read(process.argv[3]) : await run();
  checkAgentForms(report);
  console.log("Verified", report.rows.length, "warm form trials.");
}
