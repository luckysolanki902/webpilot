import { test, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { PNG } from "pngjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Engine } from "../../src/core/engine";
import { count } from "../../src/core/view";
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(`<style>body{margin:0}canvas{display:block}</style>
<canvas width="120" height="100"></canvas><h1>Before</h1>
<input aria-label="Name" value="PRIVATE_VALUE">
<input aria-label="Ready" type="checkbox">
<button onclick="window.hits++;setTimeout(()=>document.querySelector('h1').innerText='Saved',140)">Save</button>
<button onclick="draw()">Draw</button><select aria-label="Mode"><option>Normal</option><option>Quick</option></select>
<script>window.hits=0;function draw(){document.querySelector('canvas').getContext('2d').fillRect(4,5,8,7)}</script>`);
});
let url = "";
const engine = new Engine({ allowEval: true });
const call = (op: string, args: object = {}) => engine.request({ op, ...args });
const watch = (args: object = {}) => call("observe", args);
const evalPage = (expression: string) => call("eval", { expression });
const cursor = (r: { text: string }) => Number(r.text.match(/^v(\d+)/)?.[1]);
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  if (!a || typeof a === "string") throw Error();
  url = "http://127.0.0.1:" + a.port;
});
beforeEach(async () => {
  expect((await call("navigate", { url })).status).toBe("ok");
});
afterAll(async () => {
  await engine.close();
  server.close();
});
test("budget and redaction persist across the live feed", async () => {
  const r = await watch({ budget: 48 });
  expect(r.text).not.toContain("PRIVATE_VALUE");
  expect(count(r.text)).toBeLessThanOrEqual(48);
  const after = cursor(r);
  expect((await watch({ after, budget: 48 })).text).toContain("idle");
  await evalPage("document.querySelector('h1').textContent='After'");
  const next = await watch({ after, budget: 48 });
  expect(next.text).toContain("After");
  expect(next.text).toContain("Before");
  expect(cursor(next)).toBeGreaterThan(after);
  expect((await watch({ after, budget: 48 })).status).toBe("failed");
});
test("watch during a guarded write, exactly one dispatch", async () => {
  const after = cursor(await watch());
  const pending = watch({ after, waitMs: 3000 });
  const result = call("click", {
    name: "Save",
    role: "button",
    expect: "Saved",
  });
  const update = await pending;
  expect(update.text).toContain("Saved");
  expect((await result).status).toBe("verified");
  expect((await evalPage("hits")).text).toBe("1");
});
test("reject concurrent consumers, release after abort", async () => {
  const after = cursor(await watch());
  const signal = new AbortController();
  const wait = engine.request(
    { op: "observe", after, waitMs: 5000 },
    signal.signal,
  );
  expect((await watch()).status).toBe("failed");
  signal.abort();
  expect((await wait).status).toBe("failed");
  expect((await watch()).status).toBe("ok");
});
test("reject changed focus, tab and navigation cursors", async () => {
  const after = cursor(await watch({ focus: "Save" }));
  expect((await watch({ after, focus: "Ready" })).status).toBe("failed");
  await call("newtab", { url });
  expect((await watch({ after, focus: "Save" })).status).toBe("failed");
  await call("closetab");
  await call("refresh");
  expect((await watch({ after, focus: "Save" })).status).toBe("failed");
});
test("field values never enter the semantic update", async () => {
  const after = cursor(await watch());
  const result = await call("execute", {
    goal: "Fill test",
    fields: { Name: "PRIVATE_EDIT", Ready: true, Mode: { select: "Quick" } },
    submit: false,
  });
  expect(result.status, result.text).toBe("verified");
  const change = await watch({ after });
  expect(change.text).toContain("checked=true");
  expect(change.text + result.text).not.toContain("PRIVATE_EDIT");
  expect(
    (await evalPage("document.querySelector('input').value")).text,
  ).toContain("PRIVATE_EDIT");
});
test("execute fails before edits if any target is missing", async () => {
  const r = await call("execute", {
    goal: "Fill",
    fields: { Name: "X", Absent: "Y" },
  });
  expect(r.status).toBe("failed");
  expect(
    (await evalPage("document.querySelector('input').value")).text,
  ).toContain("PRIVATE_VALUE");
});
test("canvas patches use viewport coordinates, no redundant idle PNG", async () => {
  const args = { visual: true, surface: "canvas" };
  const first = await watch(args);
  expect(first.image).toBeTruthy();
  const image = PNG.sync.read(Buffer.from(first.image!, "base64"));
  expect([image.width, image.height]).toEqual([120, 100]);
  const after = cursor(first);
  expect((await watch({ ...args, after })).image).toBeUndefined();
  await evalPage("draw()");
  const next = await watch({ ...args, after });
  expect(next.text).toContain('"x":4,"y":5');
  const diff = PNG.sync.read(Buffer.from(next.image!, "base64"));
  expect([diff.width, diff.height]).toEqual([8, 7]);
  expect(
    (await watch({ ...args, after: cursor(next), waitMs: 100 })).text,
  ).toContain("idle");
});
test("moving surface forces a full crop", async () => {
  const s = { visual: true, surface: "canvas" };
  const after = cursor(await watch(s));
  await evalPage("document.querySelector('canvas').style.marginLeft='10px'");
  const next = await watch({ ...s, after });
  expect(next.text).toContain('"x":10');
  expect(PNG.sync.read(Buffer.from(next.image!, "base64")).width).toBe(120);
});
test("MCP exposes metadata with patch and typed goals", async () => {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/index.js", "--mcp"],
      env: process.env as Record<string, string>,
    }),
  );
  try {
    const invoke = (name: string, args: object) =>
      c.callTool({ name, arguments: { ...args } });
    await invoke("web_navigate", { url });
    const r = await invoke("web_observe", { visual: true, surface: "canvas" });
    expect(r.content).toMatchObject([{ type: "text" }, { type: "image" }]);
    expect(
      (
        await invoke("web_execute", {
          goal: "Input",
          fields: { Name: "Sample" },
        })
      ).isError,
    ).toBe(false);
  } finally {
    await c.close();
  }
}, 25000);
test("multiplexed stream allows live changes and targeted cancellation", async () => {
  const child = spawn(process.execPath, ["dist/index.js", "--stream"]);
  const reader = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const send = (o: object) => child.stdin.write(JSON.stringify(o) + "\n");
  const read = async () => JSON.parse((await reader.next()).value);
  try {
    send({ id: "nav", op: "navigate", url });
    expect((await read()).status).toBe("ok");
    send({ id: "obs", op: "observe", frames: 2, waitMs: 5000 });
    expect((await read()).event).toBe("update");
    send({
      id: "action",
      op: "click",
      name: "Save",
      role: "button",
      expect: "Saved",
    });
    const events = [await read(), await read()];
    expect(events.find((e) => e.id === "obs").text).toContain("Saved");
    expect(events.find((e) => e.id === "action").status).toBe("verified");
    send({ id: "wait", op: "wait", expect: "Never", timeout: 10000 });
    send({ id: "wait", op: "stats" });
    send({ id: "stop", op: "cancel", target: "wait" });
    const end = [await read(), await read(), await read()];
    expect(end.find((e) => e.id === "stop").status).toBe("ok");
    expect(end.some((e) => e.event === "rejected")).toBe(true);
    expect(
      end.find((e) => e.id === "wait" && e.event === "result").status,
    ).not.toBe("verified");
  } finally {
    child.stdin.end();
    child.kill();
  }
}, 25000);
test("an isolated read can complete while input waits, without changing the active page", async () => {
  const controller = new AbortController();
  const block = engine.request(
    { op: "wait", expect: "DO_NOT_EXIST", timeout: 5000 },
    controller.signal,
  );
  const r = await call("parallel_read", {
    tasks: [{ url, contains: "Before" }],
  });
  controller.abort();
  expect(r.status, r.text).toBe("verified");
  expect((await block).text).toMatch(/ancel|Check state/);
  expect((await call("tabs")).text.split("\n")).toHaveLength(1);
  expect(
    (
      await call("parallel_read", {
        tasks: [{ url: "file:///tmp/no", contains: "x" }],
      })
    ).status,
  ).toBe("failed");
});
test("global cancellation interrupts a watch and leaves the session usable", async () => {
  const after = cursor(await watch());
  const pending = watch({ after, waitMs: 5000 });
  engine.cancel();
  expect((await pending).status).toBe("failed");
  expect((await watch()).status).toBe("ok");
});
test("a visual feed refuses partially offscreen surfaces", async () => {
  await evalPage(
    "document.querySelector('canvas').style.transform='translate(-60px,0)'",
  );
  expect((await watch({ visual: true, surface: "canvas" })).status).toBe(
    "failed",
  );
});
test("observe before launch and malformed observation fail without browser startup", async () => {
  const e = new Engine();
  expect((await e.request({ op: "observe" })).status).toBe("failed");
  expect((await e.request({ op: "observe", after: -2 })).status).toBe("failed");
});
test("rapid mutations collapse to the final accessibility state", async () => {
  const after = cursor(await watch());
  await evalPage(
    "for(let i=0;i<200;i++)document.querySelector('h1').textContent='Count '+i",
  );
  const r = await watch({ after });
  expect(r.text).toContain("Count 199");
  expect(r.text).not.toContain("Count 198");
});
test("repeated baseline refresh expires the old cursor even with identical content", async () => {
  const after = cursor(await watch());
  expect(cursor(await watch())).toBeGreaterThan(after);
  expect((await watch({ after })).status).toBe("failed");
});
test("refuse a visually identical replacement, require a fresh baseline", async () => {
  const opts = { visual: true, surface: "canvas" };
  const after = cursor(await watch(opts));
  await evalPage(
    "document.querySelector('canvas').outerHTML=document.querySelector('canvas').outerHTML",
  );
  expect((await watch({ ...opts, after })).status).toBe("failed");
  expect((await watch(opts)).image).toBeTruthy();
});
test("ambiguous and missing visual regions fail closed", async () => {
  for (const surface of ["button", "missing", "["])
    expect((await watch({ visual: true, surface })).status).toBe("failed");
});
test("a watch cannot release an old page after navigation", async () => {
  const after = cursor(await watch());
  const result = watch({ after, waitMs: 5000 });
  await call("navigate", { url });
  expect((await result).status).toBe("failed");
});
