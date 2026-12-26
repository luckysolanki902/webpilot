import { test, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFile, mkdtemp, rm } from "node:fs/promises";
const run = promisify(execFile);
const cli = (...args: string[]) =>
  run(process.execPath, ["dist/index.js", ...args], { timeout: 15000 });
test.each([false, true])(
  "stdio MCP page JavaScript requires explicit opt-in, compact=%s",
  async (compact) => {
    const client = new Client({ name: "browser52", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            "dist/index.js",
            "--mcp",
            "--allow-mcp-eval",
            "--allow-routes",
            ...(compact ? ["--compact"] : []),
          ],
          env: process.env as Record<string, string>,
        }),
      );
      const names = (await client.listTools()).tools.map((t) => t.name);
      if (compact) expect(names).toEqual(["web_step", "web_help"]);
      else {
        expect(names).toEqual(
          expect.arrayContaining([
            "web_eval",
            "web_route",
            "web_upload",
            "web_dialog",
            "web_download",
            "web_network",
            "web_console",
            "web_wait_response",
            "web_pdf",
          ]),
        );
        for (const name of ["web_source", "web_video", "web_trace"])
          expect(names).not.toContain(name);
      }
      const call = (op: string, args: Record<string, unknown>) =>
        client.callTool(
          compact
            ? { name: "web_step", arguments: { op, args } }
            : { name: "web_" + op, arguments: args },
        );
      const reply = await call("eval", {
        expression: "({answer:6*7, node:typeof process})",
      });
      expect(reply.content).toEqual([
        { type: "text", text: '{"answer":42,"node":"undefined"}' },
      ]);
      const bad = await call("run", {
        steps: [{ op: "eval", expression: "document.title='wrong'" }],
      });
      expect(bad.isError).toBe(true);
      expect(
        (await call("eval", { expression: "document.title" })).content,
      ).toEqual([{ type: "text", text: '""' }]);
    } finally {
      await client.close();
    }
  },
  30000,
);
test("local eval opt-in cannot be silently passed to HTTP or a session", async () => {
  for (const flags of [
    ["--mcp-port", "9123"],
    ["--session", "noeval"],
    ["--agent"],
  ])
    await expect(cli("--allow-mcp-eval", ...flags)).rejects.toMatchObject({
      stderr: expect.stringContaining("local --mcp"),
    });
  await expect(
    cli("upload", '{"data":"SecretTestData" broken}'),
  ).rejects.toMatchObject({ stderr: "Invalid JSON arguments\n" });
}, 30000);
test("CLI saves to an explicit path exclusively, without printing payloads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "save52-"));
  const path = join(dir, "invoice.txt");
  const server = createServer((req, res) => {
    if (req.url === "/f") {
      res.setHeader("Content-Disposition", "attachment; filename=invoice.txt");
      return res.end("invoice");
    }
    res.setHeader("content-type", "text/html");
    res.end('<a href="/f" download>File</a>');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const session = (...args: string[]) => cli("--session", name, ...args);
  const name = "s" + randomUUID().slice(0, 12);
  try {
    await session("open", origin);
    const download = await session(
      "download",
      JSON.stringify({ origin, selector: "a" }),
      "--save",
      path,
    );
    expect(download.stdout).toContain("sha256");
    expect(download.stdout).not.toContain("base64");
    expect(await readFile(path, "utf8")).toBe("invoice");
    await expect(
      session("pdf", JSON.stringify({ origin }), "--save", path),
    ).rejects.toMatchObject({
      stderr: expect.stringContaining("Could not save"),
    });
    expect(await readFile(path, "utf8")).toBe("invoice");
  } finally {
    await session("close").catch(() => {});
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);
