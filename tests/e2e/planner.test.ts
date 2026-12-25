import { test, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { Engine } from "../../src/core/engine";
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  if (req.url === "/slow") return setTimeout(() => res.end("Slow result"), 500);
  if (req.url === "/404") return res.writeHead(404).end("Missing");
  if (req.url === "/read")
    return res.end(
      (req.headers.cookie ? "Leaked" : "Public") +
        ' <script>document.body.innerText="JS ran"</script>',
    );
  res.end(`<form id="form" data-key="a" onsubmit="throw Error()">
<input aria-label="Country" oninput="window.hits++;setTimeout(()=>{city.value='';receipt.innerText='Cities ready'},120)">
<input aria-label="City" id="city"><label>Ready<input type="checkbox"></label>
<select aria-label="Mode"><option>A</option><option>B</option></select>
<input aria-label="Repeat"><input aria-label="Repeat">
</form><div id="receipt"></div>
<button draggable="true" ondragstart="event.dataTransfer.setData('text/plain','x')">Source</button>
<button ondragover="event.preventDefault()" ondrop="event.preventDefault();receipt.innerText='Moved'">Target</button>
<canvas width="400" height="180" style="display:block;touch-action:none"></canvas>
<script>window.hits=0;document.cookie="seed=1"
const ids=new Set()
document.querySelector('canvas').onpointerup=e=>{ids.add(e.pointerId);receipt.innerText='Pointers '+ids.size}
const mc=document.modelContext||navigator.modelContext;if(mc)mc.registerTool({name:"edit",description:"local fixture",inputSchema:{type:"object",properties:{}},execute:async()=>{receipt.innerText="Applied";return {content:[{type:"text",text:"ok"}]}}})
</script>`);
});
let url = "",
  snap = "",
  engine: Engine;
const run = (op: string, args: object = {}) => engine.request({ op, ...args });
const js = async (expression: string) =>
  (await run("eval", { expression })).text;
const id = (name: string) =>
  Number(
    snap
      .split("\n")
      .find((l) => l.includes(name))!
      .match(/@(\d+)/)![1],
  );
const country = { label: "Country", value: "India" },
  city = { label: "City", value: "Pune" };
const fill = (fields: object[], args: object = {}) =>
  run("fill_form", { groups: [{ fields }], ...args });
const old = process.env.WEBPILOT_WEBMCP;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  if (!a || typeof a === "string") throw Error();
  url = "http://127.0.0.1:" + a.port;
  process.env.WEBPILOT_WEBMCP = url;
  engine = new Engine({ allowEval: true, timeout: 6000 });
});
beforeEach(async () => {
  snap = (await run("navigate", { url, full: true })).text;
});
afterAll(async () => {
  await engine.close();
  server.close();
  if (old === undefined) delete process.env.WEBPILOT_WEBMCP;
  else process.env.WEBPILOT_WEBMCP = old;
});
test("dependency barrier, multiple kinds and exactly one dispatch", async () => {
  const r = await run("fill_form", {
    groups: [
      { fields: [country], until: ["Cities ready"] },
      {
        fields: [
          { elementId: id("textbox City"), value: "Pune" },
          { label: "Ready", kind: "checkbox", value: true },
          { label: "Mode", kind: "select", value: "B" },
        ],
      },
    ],
  });
  expect(r.status, r.text).toBe("verified");
  expect(r.text).not.toContain("Pune");
  expect(
    await js(
      "[hits,city.value,form.elements[2].checked,form.elements[3].value]",
    ),
  ).toBe('[1,"Pune",true,"B"]');
});
test("late reset never passes final check", async () => {
  await js("city.oninput=()=>setTimeout(()=>city.value='',90)");
  const r = await fill([country, city], { stableMs: 300, timeout: 3000 });
  expect(r.status).toBe("unconfirmed");
  expect(await js("hits")).toBe("1");
});
test.each(["Missing", "Repeat", "Ready"])(
  "preflight before any edit %s",
  async (label) => {
    expect((await fill([country, { label, value: "x" }])).status).toBe(
      "failed",
    );
    expect(await js("hits")).toBe("0");
  },
);
test("detect alias conflicts", async () => {
  expect(
    (await fill([country, { elementId: id("textbox Country"), value: "y" }]))
      .status,
  ).toBe("failed");
  expect(await js("hits")).toBe("0");
});
test.each([
  "form.dataset.key='b'",
  "city.outerHTML=city.outerHTML",
  "city.setAttribute('aria-label','Other')",
])("stop on identity drift %s", async (expr) => {
  await js("form.elements[0].oninput=()=>{" + expr + "}");
  expect((await fill([country, city])).status).toBe("unconfirmed");
  expect(await js("city.value")).toBe('""');
});
test("failed barrier skips later groups and no secrets in output", async () => {
  const r = await run("fill_form", {
    groups: [{ fields: [country], until: ["Never"] }, { fields: [city] }],
    timeout: 2000,
  });
  expect(r.status).toBe("unconfirmed");
  expect(await js("city.value")).toBe('""');
  expect(await js("hits")).toBe("1");
  expect(r.text + JSON.stringify(await run("history"))).not.toContain("India");
});
const task = (path: string, contains: string) => ({
  url: url + path,
  contains,
});
test("isolated static reads preserve order cookies and active tab", async () => {
  const r = await run("parallel_read", {
    tasks: [task("/slow", "Slow"), task("/read", "Public")],
  });
  expect(r.status, r.text).toBe("verified");
  expect(JSON.parse(r.text)[0].text).toContain("Slow");
  expect(await js("document.cookie")).toContain("seed=1");
});
test("partial read, not found and network errors", async () => {
  const r = await run("parallel_read", {
    tasks: [task("/read", "absent"), task("/404", "Missing")],
  });
  expect(r.status).toBe("unconfirmed");
  expect(JSON.parse(r.text).map((x: { status: string }) => x.status)).toEqual([
    "miss",
    "error",
  ]);
});
test("speculation stops at first successful candidate", async () => {
  const r = await run("parallel_read", {
    tasks: [task("/read", "Public"), task("/slow", "Slow")],
    firstMatch: true,
    concurrency: 1,
  });
  expect(r.status).toBe("verified");
  expect(JSON.parse(r.text)[1].status).toBe("skipped");
});
test("abort parallel reads releases queue", async () => {
  const controller = new AbortController();
  const result = engine.request(
    { op: "parallel_read", tasks: [task("/slow", "Slow")] },
    controller.signal,
  );
  setTimeout(() => controller.abort(), 60);
  expect((await result).status).toBe("unconfirmed");
  expect((await run("snapshot")).status).toBe("ok");
});
test("drag verifies drop", async () => {
  const r = await run("drag", {
    moves: [
      { from: id("button Source"), to: id("button Target"), expect: "Moved" },
    ],
  });
  expect(r.status, r.text).toBe("verified");
});
const path = (x: number) => ({ from: { x, y: 40 }, to: { x: x + 30, y: 80 } });
test.each(["mouse", "touch"])("canvas %s receipt", async (device) => {
  const paths = device === "mouse" ? [path(10)] : [path(10), path(90)];
  const r = await run("gesture", {
    surface: "canvas",
    device,
    paths,
    expect: "Pointers " + paths.length,
  });
  expect(r.status, r.text).toBe("verified");
});
test("prevent gesture outside target", async () => {
  expect(
    (
      await run("gesture", {
        surface: "canvas",
        paths: [path(395)],
        expect: "bad",
      })
    ).status,
  ).toBe("failed");
});
test("WebMCP discovery, origin boundary and verified dispatch", async () => {
  const args = { tool: "edit", input: {}, expect: "Applied" };
  expect(
    (await run("site_call", { ...args, origin: "https://example.org" })).status,
  ).toBe("failed");
  const listing = await run("site_tools");
  expect(listing.text).toContain("edit");
  expect((await run("site_call", { ...args, origin: url })).status).toBe(
    "verified",
  );
  expect((await run("site_call", { ...args, origin: url })).status).toBe(
    "failed",
  );
});
test("recover by supplying only skipped fields, without replaying a previous edit", async () => {
  const r = await run("fill_form", {
    groups: [
      { fields: [country], until: ["Cities ready"] },
      { fields: [city], until: ["No receipt"] },
    ],
    timeout: 3000,
  });
  expect(r.status).toBe("unconfirmed");
  expect(r.text).toContain('"checked","unconfirmed"');
  expect(await js("hits")).toBe("1");
  expect(
    (await fill([{ label: "Ready", kind: "checkbox", value: true }])).status,
  ).toBe("verified");
  expect(await js("hits")).toBe("1");
});
test("reject cross-form edits before dispatch", async () => {
  await js(
    "const other=document.createElement('form');document.body.append(other);other.append(city)",
  );
  expect((await fill([country, city])).status).toBe("failed");
  expect(await js("hits")).toBe("0");
});
test("invalid final field cannot pass", async () => {
  await js("city.pattern='[0-9]+'");
  expect((await fill([city], { timeout: 2000 })).status).toBe("unconfirmed");
});
test("concurrent speculation cleans up losers", async () => {
  const r = await run("parallel_read", {
    tasks: [task("/slow", "Slow"), task("/read", "Public")],
    firstMatch: true,
    concurrency: 2,
  });
  expect(r.status).toBe("verified");
  expect(
    JSON.parse(r.text).filter(
      (x: { status: string }) => x.status === "matched",
    ),
  ).toHaveLength(1);
  expect((await run("tabs")).text.split("\n")).toHaveLength(1);
});
test("intercepted path stops before input", async () => {
  await js(
    "const r=document.querySelector('canvas').getBoundingClientRect();const d=document.createElement('div');d.style='position:fixed;left:'+(r.x+20)+'px;top:'+r.y+'px;width:10px;height:140px';document.body.append(d)",
  );
  expect(
    (
      await run("gesture", {
        surface: "canvas",
        paths: [path(10)],
        expect: "Pointers 1",
      })
    ).status,
  ).toBe("failed");
  expect(await js("ids.size")).toBe("0");
});
test("verify a prior prefix without replaying, then fill remaining fields", async () => {
  const prefix = { fields: [country], until: ["Cities ready"] };
  expect((await run("fill_form", { groups: [prefix] })).status).toBe(
    "verified",
  );
  const resume = () =>
    run("fill_form", {
      groups: [{ ...prefix, verifyOnly: true }, { fields: [city] }],
    });
  expect((await resume()).status).toBe("verified");
  expect(await js("hits")).toBe("1");
  await js("form.elements[0].value='Other';city.value=''");
  expect((await resume()).status).toBe("failed");
  expect(await js("city.value")).toBe('""');
});
test("canvas pixel transition, readback, and refusal of a repeated gesture", async () => {
  await js(
    "document.querySelector('canvas').onpointerup=e=>e.target.getContext('2d').fillRect(12,12,8,8)",
  );
  const args = {
    surface: "canvas",
    paths: [path(10)],
    expect: { pixels: [{ x: 14, y: 14, rgba: [0, 0, 0, 255] }] },
  };
  const r = await run("gesture", args);
  expect(r.status, r.text).toBe("verified");
  expect((await run("gesture", args)).status).toBe("failed");
});
test("overlap async validations that require both edits before either can finish", async () => {
  await js(
    `window.unblock=new Promise(resolve=>window.ready=resolve);form.elements[0].oninput=async()=>{await window.unblock;receipt.innerHTML='<span>First</span><span>Second</span>'};city.oninput=()=>window.ready()`,
  );
  const reply = await run("fill_form", {
    groups: [{ fields: [country, city], until: ["First", "Second"] }],
  });
  expect(reply.status, reply.text).toBe("verified");
});
test("refuse stale drag before dispatch and report missing receipt after dispatch", async () => {
  const move = {
    from: id("button Source"),
    to: id("button Target"),
    expect: "Unobserved",
  };
  expect(
    (await run("drag", { moves: [{ ...move, from: 999999 }] })).status,
  ).toBe("failed");
  const r = await run("drag", { moves: [move], timeout: 1200 });
  expect(r.status).toBe("unconfirmed");
  expect(await js("receipt.innerText")).toBe('"Moved"');
});
test("form edits never accept an earlier receipt", async () => {
  await js("receipt.innerText='Cities ready'");
  expect(
    (
      await run("fill_form", {
        groups: [{ fields: [country], until: ["Cities ready"] }],
      })
    ).status,
  ).toBe("failed");
  expect(await js("hits")).toBe("0");
});
test("disabled WebMCP cannot call tools", async () => {
  delete process.env.WEBPILOT_WEBMCP;
  try {
    expect((await run("site_tools")).status).toBe("failed");
  } finally {
    process.env.WEBPILOT_WEBMCP = url;
  }
  expect(
    (
      await run("site_call", {
        origin: url,
        tool: "missing",
        input: {},
        expect: "x",
      })
    ).status,
  ).toBe("failed");
});
test("read failure cannot poison following search", async () => {
  expect(
    (
      await run("parallel_read", {
        tasks: [task("/slow", "Slow")],
        timeout: 25,
      })
    ).status,
  ).toBe("unconfirmed");
  const r = await run("parallel_read", {
    tasks: [task("/read", "Public")],
    budget: 16,
  });
  expect(r.status).toBe("verified");
});
test("wait for role counts and checked state after changes", async () => {
  const box = id("checkbox Ready");
  expect(
    (await run("check", { elementId: box, expect: { checked: box, is: true } }))
      .status,
  ).toBe("verified");
  expect(
    (await run("wait", { expect: { role: "button", count: 2 } })).status,
  ).toBe("verified");
  expect((await run("hover", { elementId: id("button Source") })).status).toBe(
    "ok",
  );
  expect(
    (
      await run("type", {
        name: "City",
        role: "textbox",
        text: "AB",
        clearFirst: false,
      })
    ).status,
  ).toBe("ok");
  expect((await run("press", { key: "End" })).status).toBe("ok");
  expect((await run("scroll", { direction: "top" })).status).toBe("ok");
});
test("editor navigation and extraction after a fresh tab", async () => {
  expect((await run("newtab", { url })).status).toBe("ok");
  expect((await run("refresh")).status).toBe("ok");
  expect((await run("closetab")).status).toBe("ok");
  expect((await run("closetab")).status).toBe("failed");
  expect((await run("tab", { index: 9 })).status).toBe("failed");
  expect(
    (
      await run("extract", {
        selector: "form",
        type: "forms",
        focus: "input",
        budget: 22,
      })
    ).text,
  ).toContain("INPUT");
});
