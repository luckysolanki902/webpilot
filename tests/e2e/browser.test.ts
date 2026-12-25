import { beforeAll, afterAll, test, expect, beforeEach } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { Engine } from "../../src/core/engine";
import { count } from "../../src/core/view";
let base = "";
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.url === "/file") {
    res.setHeader("Content-Disposition", "attachment; filename=test.txt");
    return res.end("fixture");
  }
  if (req.url === "/other") return res.end("<title>Other</title><h1>Done</h1>");
  res.end(`<title>Workbench</title>
 <h1>Orders</h1><a href="/other">Next</a>
 <input type="password" value="supersecret" aria-label="Secret"/>
 <input aria-label="Filter" />
 <label><input type="checkbox" id="accept">Accept</label>
 <select aria-label="Color"><option>Blue</option><option>Green</option></select>
 <button onclick="setTimeout(()=>document.getElementById('message').textContent='Updated',350)">Save</button>
 <button onclick="window.runs=(window.runs||0)+1">Count</button>
 <h2 id="message">Waiting</h2>
 <table><tr><td>Alpha</td><td><button onclick="document.title='Alpha'">Edit</button></td></tr>
 <tr><td>Beta</td><td><button onclick="document.title='Beta'">Edit</button></td></tr></table>
 <iframe srcdoc="<button onclick=&quot;this.innerText='FrameOK'&quot;>Inside</button>"></iframe>
 <a href="/file" download>Export</a>`);
});
const e = new Engine({ allowEval: true, timeout: 2500 });
const call = (op: string, args = {}) => e.request({ op, ...args });
const ref = (t: string, q: string) => {
  const line = t.split("\n").find((l) => l.includes(q));
  expect(line).toBeTruthy();
  return Number(line!.match(/@(\d+)/)![1]);
};
let page = "";
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (typeof addr === "string" || !addr) throw Error("fixture missing");
  base = "http://127.0.0.1:" + addr.port;
}, 30000);
beforeEach(async () => {
  page = (await call("navigate", { url: base, full: true })).text;
}, 30000);
afterAll(async () => {
  await e.close();
  server.close();
});
test("sensitive fields, focus and stable refs", async () => {
  expect(page).not.toContain("supersecret");
  const filter = ref(page, "textbox Filter");
  await call("eval", {
    expression: 'document.body.prepend(document.createElement("button"))',
  });
  const view = await call("snapshot", { focus: "Filter", budget: 60 });
  expect(count(view.text)).toBeLessThanOrEqual(60);
  expect(ref(view.text, "textbox Filter")).toBe(filter);
  expect(
    (
      await call("type", {
        elementId: filter,
        text: "private",
        expect: { field: filter, value: "private" },
      })
    ).status,
  ).toBe("verified");
  expect((await call("snapshot", { full: true })).text).not.toContain(
    "private",
  );
  expect((await call("history")).text).not.toContain("private");
});
test("duplicate names reject ambiguity and row refs survive reorder", async () => {
  const id = ref(page, "button Edit · Beta");
  expect((await call("click", { name: "Edit", role: "button" })).status).toBe(
    "failed",
  );
  await call("eval", {
    expression:
      "const t=document.querySelector('tbody'); t.prepend(t.lastElementChild)",
  });
  expect((await call("click", { elementId: id })).text).toContain("Beta");
  expect((await call("eval", { expression: "document.title" })).text).toBe(
    '"Beta"',
  );
});
test("stale refs fail closed after element replacement and navigation", async () => {
  const target = ref(page, "button Count");
  await call("eval", {
    expression:
      "const b=document.querySelectorAll('button')[1]; b.replaceWith(b.cloneNode(true))",
  });
  expect((await call("click", { elementId: target })).text).toContain("Stale");
  expect(
    (
      await call("click", {
        elementId: ref(page, "link Next"),
        expect: { url: base + "/other" },
      })
    ).status,
  ).toBe("verified");
  await call("back");
  expect((await call("click", { elementId: target })).status).toBe("failed");
});
test("delayed verification waits for the real change and rejects preexisting state", async () => {
  expect(
    (await call("click", { name: "Save", expect: { heading: "Updated" } }))
      .status,
  ).toBe("verified");
  expect(
    (await call("click", { name: "Count", expect: "Updated" })).status,
  ).toBe("failed");
  expect((await call("eval", { expression: "window.runs||0" })).text).toBe("0");
});
test("batch stops on uncertainty without repeating a write", async () => {
  const first = { op: "click", name: "Count", expect: "Never", timeout: 250 };
  const r = await call("run", { steps: [first, first] });
  expect(r.status).toBe("unconfirmed");
  expect((await call("eval", { expression: "window.runs" })).text).toBe("1");
});
test("batch verifies checkbox, select, wait and navigation", async () => {
  const id = ref(page, "checkbox Accept");
  const color = ref(page, "combobox Color");
  const r = await call("run", {
    steps: [
      { op: "check", elementId: id, expect: { checked: id, is: true } },
      {
        op: "select",
        elementId: color,
        value: "Green",
        expect: { field: color, value: "Green" },
      },
      { op: "wait", expect: { role: "checkbox", count: 1 } },
      { op: "click", name: "Next", expect: "Done" },
    ],
  });
  expect(r.text).toContain("4 click verified");
});
test("frame controls can be targeted without DOM injection", async () => {
  const id = ref(page, "button Inside");
  expect((await call("click", { elementId: id })).text).toContain("FrameOK");
  expect(
    (
      await call("eval", {
        expression: 'document.querySelectorAll("[data-webpilot-id]").length',
      })
    ).text,
  ).toBe("0");
});
test("tabs keep distinct IDs and reject cross-tab actions", async () => {
  const id = ref(page, "button Count");
  await call("newtab", { url: base });
  expect((await call("click", { elementId: id })).status).toBe("failed");
  await call("closetab");
  expect((await call("click", { elementId: id })).status).toBe("ok");
});
test("cancellation clears queued work and permits recovery", async () => {
  const r = call("wait", { expect: "Never", timeout: 5000 });
  const q = call("click", { name: "Count" });
  await sleep(80);
  e.cancel();
  expect((await r).status).toBe("unconfirmed");
  expect((await q).status).toBe("failed");
  expect((await call("eval", { expression: "window.runs||0" })).text).toBe("0");
});
test("download signal, tables and images", async () => {
  expect(
    (await call("click", { name: "Export", expect: { download: true } }))
      .status,
  ).toBe("verified");
  expect((await call("extract", { type: "tables", focus: "Beta" })).text).toBe(
    "Beta | Edit",
  );
  expect((await call("screenshot")).image).toMatch(/^iVBOR/);
});
test("cached projections invalidate after changes", async () => {
  const first = await call("snapshot", { focus: "Save" });
  expect((await call("snapshot", { focus: "Save" })).text).toBe(first.text);
  expect(JSON.parse((await call("stats")).text).cacheHits).toBeGreaterThan(0);
  await call("eval", {
    expression: "document.querySelector('button').innerText='Other'",
  });
  expect((await call("snapshot", { focus: "Save" })).text).not.toContain(
    "button Save",
  );
});
test("opt in recovery requires a unique equivalent within one document", async () => {
  const id = ref(page, "button Save");
  await call("eval", {
    expression:
      "const b=document.querySelector('button');b.replaceWith(b.cloneNode(true))",
  });
  expect(
    (await call("click", { elementId: id, expect: "Updated", recover: true }))
      .status,
  ).toBe("verified");
  await call("navigate", { url: base });
  expect(
    (await call("click", { elementId: id, expect: "Updated", recover: true }))
      .status,
  ).toBe("failed");
});
test("rapid queued actions are serialized and failure cannot poison next command", async () => {
  const requests = Array.from({ length: 30 }, (_, i) =>
    i % 2 ? call("stats") : call("click", { elementId: 0 }),
  );
  for (const [i, result] of (await Promise.all(requests)).entries())
    expect(result.status).toBe(i % 2 ? "ok" : "failed");
});
test.each(["data-key", "data-row-key", "data-id", "data-row-id"])(
  "blocks a recycled record scoped by %s",
  async (attribute) => {
    await call("eval", {
      expression: `document.querySelector("tbody tr").setAttribute("${attribute}","private-key-A")`,
    });
    const view = (await call("snapshot", { full: true })).text;
    expect(view).not.toContain("private-key-A");
    const id = ref(view, "button Edit · Alpha");
    await call("eval", {
      expression: `document.querySelector("tbody tr").setAttribute("${attribute}","private-key-B")`,
    });
    expect(
      (
        await call("click", {
          elementId: id,
          expect: "Complete",
          recover: true,
        })
      ).text,
    ).toContain("Stale");
    expect((await call("eval", { expression: "document.title" })).text).toBe(
      '"Workbench"',
    );
    const fresh = ref(
      (await call("snapshot", { full: true })).text,
      "button Edit · Alpha",
    );
    expect(fresh).not.toBe(id);
    await call("eval", {
      expression:
        "window.hits=0;document.querySelector('tbody button').addEventListener('click',()=>window.hits++)",
    });
    await call("click", { elementId: fresh });
    expect((await call("eval", { expression: "window.hits" })).text).toBe("1");
  },
);
test("optimistic confirmation that disappears stops the workflow before a second action", async () => {
  await call("eval", {
    expression: `document.querySelector('button').onclick=()=>{message.textContent='Saved';setTimeout(()=>message.textContent='Rejected',250)}`,
  });
  const result = await call("run", {
    steps: [
      { op: "click", name: "Save", expect: "Saved", timeout: 1200 },
      { op: "click", name: "Count", expect: "Done" },
    ],
  });
  expect(result.status).toBe("unconfirmed");
  expect((await call("eval", { expression: "window.runs||0" })).text).toBe("0");
});
test("stable repeated signal succeeds and respects a user-specified interval", async () => {
  const t = performance.now();
  expect(
    (await call("wait", { expect: { heading: "Orders" }, stableMs: 90 }))
      .status,
  ).toBe("verified");
  expect(performance.now() - t).toBeGreaterThanOrEqual(90);
});
