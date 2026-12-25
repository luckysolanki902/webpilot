import { test, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { once } from "node:events";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { http } from "../../src/mcp/server";
const client = () => new Client({ name: "test", version: "1.0.0" });
const run = promisify(execFile);
test("HTTP boundary, no shared browser or history between clients", async () => {
  const secret = "test-only-token-do-not-use-in-production";
  const server = http(secret);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  const url = new URL("http://127.0.0.1:" + addr.port + "/mcp");
  const headers = { authorization: "Bearer " + secret };
  const sessions = [client(), client()];
  const transports = sessions.map(
    () => new StreamableHTTPClientTransport(url, { requestInit: { headers } }),
  );
  try {
    expect((await fetch(url)).status).toBe(401);
    expect(
      (
        await fetch(url, {
          headers: { ...headers, origin: "https://example.org" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(url, {
          headers: { ...headers, "mcp-session-id": "unknown" },
        })
      ).status,
    ).toBe(404);
    await Promise.all(sessions.map((s, i) => s.connect(transports[i])));
    expect(transports[0].sessionId).not.toBe(transports[1].sessionId);
    await sessions[0].callTool({ name: "web_newtab", arguments: {} });
    const a = await sessions[0].callTool({ name: "web_tabs", arguments: {} });
    const b = await sessions[1].callTool({ name: "web_tabs", arguments: {} });
    expect(JSON.stringify(a.content)).toContain("*1 ");
    expect(JSON.stringify(b.content)).not.toContain("*1 ");
  } finally {
    await Promise.allSettled(transports.map((t) => t.terminateSession()));
    await Promise.allSettled(sessions.map((c) => c.close()));
    server.closeAllConnections();
    server.close();
  }
}, 30000);
test("stdio tool contracts and error handling", async () => {
  const c = client();
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js", "--mcp"],
      env: process.env as Record<string, string>,
    }),
  );
  try {
    const tools = (await c.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("web_run");
    for (const name of [
      "fill_form",
      "parallel_read",
      "gesture",
      "site_call",
      "site_tools",
      "drag",
    ])
      expect(tools).toContain("web_" + name);
    expect(
      (await c.callTool({ name: "web_fill_form", arguments: { groups: [] } }))
        .isError,
    ).toBe(true);
    expect(tools).not.toContain("web_eval");
    expect(
      (await c.callTool({ name: "web_click", arguments: { elementId: -1 } }))
        .isError,
    ).toBe(true);
    expect(
      JSON.stringify(await c.callTool({ name: "web_stats", arguments: {} })),
    ).toContain("p95ms");
  } finally {
    await c.close();
  }
}, 20000);
test("JSON lines flush without EOF and preserve split input", async () => {
  const p = spawn(process.execPath, ["dist/index.js", "--agent"]);
  const reader = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  try {
    p.stdin.write('{"op":"sta');
    p.stdin.write('ts"}\n');
    expect(JSON.parse((await reader.next()).value).text).toContain("actions");
    p.stdin.write("stats\nhistory\n");
    expect(JSON.parse((await reader.next()).value).text).toContain("tokens");
    expect(JSON.parse((await reader.next()).value).text).toContain("stats");
  } finally {
    p.stdin.end();
    p.kill();
  }
}, 15000);
test("named CLI session survives processes and closes cleanly", async () => {
  const args = ["dist/index.js", "--session", "vitest" + process.pid];
  const invoke = (...a: string[]) =>
    run(process.execPath, [...args, ...a], { timeout: 15000 });
  try {
    await invoke("newtab");
    expect((await invoke("tabs")).stdout).toContain("*1 ");
    await invoke("closetab");
    expect((await invoke("tabs")).stdout).not.toContain("*1 ");
  } finally {
    await invoke("close");
  }
}, 30000);
test("compact tool discovery stays under budget with the same validation", async () => {
  const { count } = await import("../../src/core/view");
  const c = client();
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js", "--mcp", "--compact"],
      env: process.env as Record<string, string>,
    }),
  );
  try {
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["web_help", "web_step"]);
    const tokens = count(
      JSON.stringify(
        tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        })),
      ),
    );
    console.log("Compact schema tokens", tokens);
    expect(tokens).toBeLessThan(600);
    const invoke = (op: string, args = {}) =>
      c.callTool({ name: "web_step", arguments: { op, args } });
    expect(
      JSON.stringify(
        (await c.callTool({ name: "web_help", arguments: { op: "click" } }))
          .content,
      ),
    ).toContain("elementId");
    expect((await invoke("eval", { expression: "1" })).isError).toBe(true);
    expect((await invoke("click", { elementId: -1 })).isError).toBe(true);
    expect((await invoke("run", { steps: [{ op: "stats" }] })).isError).toBe(
      false,
    );
    expect((await invoke("stats", { op: "eval" })).isError).toBe(false);
  } finally {
    await c.close();
  }
}, 20000);
