import { test, expect } from "vitest";
import { workflow } from "../../src/service.js";
import { parse } from "../../src/cli/parser.js";
import { batch, validate } from "../../src/core/commands.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Engine } from "../../src/core/engine.js";
import { tools } from "../../src/mcp/server.js";
const origin = "https://example.org";
const extra = [
  {
    op: "upload",
    origin,
    selector: "#file",
    files: [{ name: "draft.txt", mimeType: "text/plain", base64: "YQ==" }],
  },
  {
    op: "dialog",
    origin,
    selector: "#btn",
    kind: "prompt",
    message: "Name?",
    accept: true,
    promptText: "test",
  },
  { op: "download", origin, selector: "#get" },
  { op: "pdf", origin },
  { op: "keyboard", events: [{ action: "press", key: "a" }] },
  { op: "pointer", events: [{ action: "move", x: 1, y: 2 }] },
  { op: "network", action: "start" },
  { op: "console", action: "start", text: true },
  {
    op: "wait_response",
    method: "GET",
    url: origin + "/",
    click: "Get",
    status: 200,
  },
  { op: "route", method: "GET", url: origin + "/", effect: { type: "block" } },
  { op: "unroute" },
  { op: "trace", action: "start" },
  { op: "video", action: "start" },
  { op: "location", geolocation: null },
  { op: "resize", width: 700, height: 600 },
  { op: "media", media: "print" },
];
test.each(extra)(
  "tenant policy denies valid $op before opening a page",
  (s) => {
    expect(validate(s).op).toBe(s.op);
    expect(() =>
      workflow(
        { steps: [{ op: "navigate", url: origin }, s] },
        new Set(["example.org"]),
      ),
    ).toThrow();
  },
);
test.each([
  "playwright",
  "playwright-cli",
  "playwright-mcp",
  "test",
  "show-trace",
  "show-report",
])("no trusted %s process command can be sent via a browser session", (op) => {
  expect(() => validate(parse([op]))).toThrow();
  expect(() => batch([{ op }])).toThrow();
});
test.each([true, false])(
  "default Webpilot tool discovery with compact=%s hides operator grants",
  async (compact) => {
    const engine = new Engine();
    const mcp = tools(engine, compact);
    const c = new Client({ name: "compat", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(a);
      await c.connect(b);
      const { tools: available } = await c.listTools();
      const ops = compact
        ? (available[0].inputSchema.properties!.op as { enum: string[] }).enum
        : available.map((t) => t.name.replace(/^web_/, ""));
      expect(ops).toHaveLength(43);
      for (const op of [
        "source",
        "eval",
        "route",
        "unroute",
        "video",
        "trace",
        "playwright",
        "playwright-mcp",
        "playwright-cli",
      ])
        expect(ops).not.toContain(op);
    } finally {
      await c.close();
      await mcp.close();
      await engine.close();
    }
  },
);

test("site call owns all nested inputs before dispatch", () => {
  const draft = { fields: [{ value: "original" }] };
  const step = validate({
    op: "site_call",
    tool: "draft",
    origin,
    expect: "Drafted",
    input: { draft },
  });
  draft.fields[0].value = "changed";
  expect(step).toMatchObject({
    input: { draft: { fields: [{ value: "original" }] } },
  });
});
