// Compare the installed, pinned Playwright interfaces offline. Each transport
// is started in a separate process. Never execute arbitrary server tools here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as direct from "playwright";
import * as embedded from "webpilot-cli/playwright";

const env = { ...process.env, NODE_PATH: resolve("bench/node_modules") };
for (const key of Object.keys(direct))
  assert.equal(embedded[key], direct[key], key);
const root = "node_modules/playwright/cli.js";
const entry = "dist/index.js";
const cli = ["bench/node_modules/@playwright/cli/playwright-cli.js"];
const server = ["bench/node_modules/@playwright/mcp/cli.js"];
const help = (args) =>
  execFileSync(process.execPath, [...args, "--help"], {
    env,
    encoding: "utf8",
    timeout: 20000,
  });
const upstream = help(cli);
assert.equal(help([entry, "playwright-cli", "--standalone"]), upstream);
assert.equal(help([entry, "playwright-cli"]), help([root, "cli"]));
assert.equal(help([entry, "playwright-mcp", "--standalone"]), help(server));
assert.equal(help([entry, "playwright-mcp"]), help([root, "mcp"]));
assert.equal(help([entry, "playwright"]), help([root]));
const commands = (text) =>
  text.match(/^  [a-z][-a-z]* /gm).map((s) => s.trim());
assert.deepEqual(commands(upstream), commands(help([entry, "playwright-cli"])));
assert.equal(commands(upstream).length, 100);
console.log("SDK export identity and 100 CLI commands verified");
async function inspect(args) {
  const client = new Client({ name: "parity", version: "5.4.0" });
  try {
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args, env }),
    );
    const { tools } = await client.listTools();
    return tools;
  } finally {
    await client.close();
  }
}
for (const flags of [[], ["--caps=vision,pdf,devtools"]]) {
  const source = await inspect([...server, ...flags]);
  const stable = await inspect([root, "mcp", ...flags]);
  assert.equal(source.length, flags.length ? 45 : 25);
  assert.deepEqual(
    await inspect([entry, "playwright-mcp", "--standalone", ...flags]),
    source,
  );
  assert.deepEqual(await inspect([entry, "playwright-mcp", ...flags]), stable);
  assert.deepEqual(
    source.map((t) => t.name).sort(),
    stable.map((t) => t.name).sort(),
  );
  console.log("Matched", source.length, "MCP tool definitions per runtime");
}
