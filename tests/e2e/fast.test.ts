import { chromium, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { Engine } from "../../src/core/engine";

const url = "https://forms.test/";
const html = `<!doctype html><meta charset="utf-8">
<form data-key="record-one">
  <input id="first" name="contact.name" aria-label="Name" value="old">
  <textarea id="notes" name="notes">draft</textarea>
  <input type="checkbox" id="ready" name="ready">
  <select id="mode" name="mode"><option>A</option><option>B</option></select>
</form>
<script>
  const events = [];
  for (const type of ["beforeinput", "input", "change", "submit"]) {
    document.addEventListener(type, e => {
      if (type === "submit") e.preventDefault();
      events.push([e.target.id, type, e.isTrusted]);
      document.body.dataset.events = JSON.stringify(events);
    }, true);
  }
</script>`;
const first = { fieldName: "contact.name", value: "Elena" };
const notes = { fieldName: "notes", value: "Second line 世界 🌼" };
const fill = (
  fields: object[] = [first, notes],
  options: object = {},
  signal?: AbortSignal,
) =>
  engine.request(
    {
      op: "fill_form",
      fast: true,
      stableMs: 0,
      groups: [{ fields }],
      ...options,
    },
    signal,
  );
const events = async (): Promise<[string, string, boolean][]> =>
  JSON.parse((await page.locator("body").getAttribute("data-events")) ?? "[]");
const inputs = async () =>
  (await events()).filter(([, type]) => type === "input").map(([id]) => id);

let engine: Engine,
  page: Page,
  browser: Awaited<ReturnType<typeof chromium.launch>>;
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.WP_CHROMIUM });
  const context = await browser.newContext();
  await context.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
  );
  context.on("page", (p) => {
    page = p;
  });
  engine = new Engine({ context, timeout: 4000 });
});
beforeEach(async () => {
  const reply = await engine.request({ op: "navigate", url, snapshot: false });
  expect(reply.status, reply.text).toBe("ok");
});
afterAll(async () => {
  await engine?.close();
  await browser?.close();
});

test("fills exact named controls with ordered trusted edits, one event each and no submission", async () => {
  const result = await fill();
  expect(result.status, result.text).toBe("verified");
  expect(JSON.parse(result.text)).toMatchObject({
    path: "cdp",
    completed: 2,
    attempted: 2,
    fields: ["checked", "checked"],
  });
  expect(await page.inputValue("#first")).toBe(first.value);
  expect(await page.inputValue("#notes")).toBe(notes.value);
  expect(await events()).toEqual([
    ["first", "beforeinput", true],
    ["first", "input", true],
    ["first", "change", true],
    ["notes", "beforeinput", true],
    ["notes", "input", true],
  ]);
  expect(
    result.text + (await engine.request({ op: "history" })).text,
  ).not.toContain(first.value);
});

test("matches native Playwright multiline edit events without replaying an insertion", async () => {
  const value = "First line\nSecond line 世界 🌼";
  await page.fill("#notes", value);
  const native = await events();
  expect(native.filter(([, type]) => type === "beforeinput")).toHaveLength(1);
  expect(
    (await engine.request({ op: "navigate", url, snapshot: false })).status,
  ).toBe("ok");
  const result = await fill([{ ...notes, value }]);
  expect(result.status, result.text).toBe("verified");
  expect(JSON.parse(result.text).path).toBe("cdp");
  expect(await page.inputValue("#notes")).toBe(value);
  expect(await events()).toEqual(native);
});
test("reuses the session across edits without appending, retaining state or sending syntax as code", async () => {
  for (const value of [
    'quotes "<markup>"',
    "  नमस्ते  ",
    "é e\u0301 🌱",
    "abc".repeat(100),
  ]) {
    const reply = await fill([{ ...first, value }]);
    expect(reply.status, reply.text).toBe("verified");
    expect(await page.inputValue("#first")).toBe(value);
  }
  expect(await inputs()).toEqual(Array(4).fill("first"));
});

test.each(["duplicate", "missing", "hidden", "cross-form"])(
  "preflights %s before any dispatch",
  async (mode) => {
    await page.evaluate((mode) => {
      const target = document.querySelector("textarea")!;
      if (mode === "duplicate") target.after(target.cloneNode(true));
      if (mode === "missing") target.remove();
      if (mode === "hidden") target.hidden = true;
      if (mode === "cross-form") document.body.append(target);
    }, mode);
    expect((await fill()).status).toBe("failed");
    expect(await inputs()).toEqual([]);
    expect(await page.inputValue("#first")).toBe("old");
  },
);

test.each(["disabled", "readonly", "inert"])(
  "never edits a %s target",
  async (attribute) => {
    await page
      .locator("#first")
      .evaluate(
        (node, attribute) => node.setAttribute(attribute, ""),
        attribute,
      );
    expect((await fill([first], { timeout: 600 })).status).not.toBe("verified");
    expect(await inputs()).toEqual([]);
    expect(await page.inputValue("#first")).toBe("old");
  },
);

test.each(["replace", "rename", "recycle", "label", "revert", "duplicate"])(
  "stops after the first input on %s without replaying or editing another node",
  async (mode) => {
    await page.evaluate((mode) => {
      const node = document.querySelector("textarea")!;
      document.querySelector("input")!.oninput = function () {
        if (mode === "replace") node.replaceWith(node.cloneNode(true));
        if (mode === "rename") node.name = "another-record";
        if (mode === "recycle") document.forms[0].dataset.key = "record-two";
        if (mode === "label") node.setAttribute("aria-label", "Different");
        if (mode === "revert") document.querySelector("input")!.value = "";
        if (mode === "duplicate") node.after(node.cloneNode(true));
      };
    }, mode);
    const reply = await fill(undefined, { timeout: 600 });
    expect(reply.status, reply.text).toBe("unconfirmed");
    expect(reply.text).not.toContain(first.value);
    expect(await inputs()).toEqual(["first"]);
    expect(await page.locator("textarea").first().inputValue()).toBe("draft");
  },
);

test.each(["prevent", "truncate", "pattern", "invalid", "aria"])(
  "refuses false success for %s and never replays the write",
  async (mode) => {
    await page.evaluate((mode) => {
      const node = document.querySelector("input")!;
      if (mode === "prevent") node.onbeforeinput = (e) => e.preventDefault();
      if (mode === "truncate") node.maxLength = 2;
      if (mode === "pattern") node.pattern = "[0-9]+";
      if (mode === "invalid")
        node.oninput = () => node.setCustomValidity("Bad input");
      if (mode === "aria")
        node.oninput = () => node.setAttribute("aria-invalid", "true");
    }, mode);
    const reply = await fill([first], { timeout: 600 });
    expect(reply.status, reply.text).toBe("unconfirmed");
    expect(
      (await events()).filter(([, event]) => event === "beforeinput"),
    ).toHaveLength(1);
    expect(await inputs()).toEqual(mode === "prevent" ? [] : ["first"]);
    expect(reply.text).not.toContain(first.value);
  },
);

test.each([undefined, 200])(
  "honors stability window %s and detects delayed edits",
  async (stableMs) => {
    await page.evaluate(() => {
      const node = document.querySelector("input")!;
      node.oninput = () =>
        setTimeout(() => {
          node.value = "reverted";
        }, 30);
    });
    const reply = await fill([first], { stableMs, timeout: 1000 });
    expect(reply.status, reply.text).toBe("unconfirmed");
    expect(await page.inputValue("#first")).toBe("reverted");
    expect(await inputs()).toEqual(["first"]);
  },
);

test("mixed controls fall back as one plan before writing any text", async () => {
  const reply = await fill([
    first,
    { fieldName: "ready", kind: "checkbox", value: true },
    { fieldName: "mode", kind: "select", value: "B" },
  ]);
  expect(reply.status, reply.text).toBe("verified");
  expect(JSON.parse(reply.text)).toMatchObject({
    path: "playwright",
    completed: 3,
  });
  expect(await inputs()).toEqual(["first", "ready", "mode"]);
  expect(await page.inputValue("#first")).toBe(first.value);
  expect(await page.isChecked("#ready")).toBe(true);
  expect(await page.inputValue("#mode")).toBe("B");
});
test("clearing a nonempty field falls back once", async () => {
  const reply = await fill([first, { ...notes, value: "" }]);
  expect(reply.status, reply.text).toBe("verified");
  expect(JSON.parse(reply.text).path).toBe("playwright");
  expect(await page.inputValue("#notes")).toBe("");
  expect(await inputs()).toEqual(["first", "notes"]);
});
test("a verified prefix is never dispatched again", async () => {
  const reply = await fill(undefined, {
    groups: [
      { verifyOnly: true, fields: [{ ...first, value: "old" }] },
      { fields: [notes] },
    ],
  });
  expect(reply.status, reply.text).toBe("verified");
  expect(JSON.parse(reply.text).path).toBe("playwright");
  expect(await inputs()).toEqual(["notes"]);
});
test("cancellation before dispatch makes no edits", async () => {
  const abort = new AbortController();
  abort.abort();
  expect((await fill(undefined, {}, abort.signal)).status).toBe("failed");
  expect(await inputs()).toEqual([]);
});
test("cancellation during verification releases the queue with no repeat input", async () => {
  const abort = new AbortController();
  await page.exposeFunction("abortEdit", () => abort.abort());
  await page.evaluate(() => {
    document.querySelector("input")!.oninput = () =>
      Reflect.get(window, "abortEdit")();
  });
  const reply = await fill([first], { stableMs: 2500 }, abort.signal);
  expect(abort.signal.aborted).toBe(true);
  expect(reply.status, reply.text).toBe("unconfirmed");
  expect((await fill([notes])).status).toBe("verified");
  expect(await inputs()).toEqual(["first", "notes"]);
});
test("does not insert into another control when focus is redirected", async () => {
  await page.evaluate(() => {
    document.querySelector("input")!.onfocus = () =>
      document.querySelector("textarea")!.focus();
  });
  const result = await fill([first], { timeout: 600 });
  expect(result.status).not.toBe("verified");
  expect(await inputs()).toEqual([]);
  expect(await page.inputValue("#first")).toBe("old");
  expect(await page.inputValue("#notes")).toBe("draft");
});
test("checks the entire form again after the last input", async () => {
  await page.evaluate(() => {
    document.querySelector("textarea")!.oninput = () => {
      document.querySelector("input")!.value = "reset";
    };
  });
  const result = await fill(undefined, { timeout: 600 });
  expect(result.status, result.text).toBe("unconfirmed");
  expect(await inputs()).toEqual(["first", "notes"]);
  expect(await page.inputValue("#first")).toBe("reset");
});
test("does not trust a replaced field with the same value during stabilization", async () => {
  await page.evaluate(() => {
    const node = document.querySelector("input")!;
    node.oninput = () =>
      setTimeout(() => {
        const copy = node.cloneNode(true) as HTMLInputElement;
        copy.value = node.value;
        node.replaceWith(copy);
      }, 30);
  });
  const result = await fill([first], { stableMs: 200, timeout: 1000 });
  expect(result.status, result.text).toBe("unconfirmed");
  expect(await inputs()).toEqual(["first"]);
  expect(await page.inputValue("#first")).toBe(first.value);
});
test("queueing two form operations retains their boundaries and order", async () => {
  const replies = await Promise.all([
    fill(),
    fill([
      { ...first, value: "Ava" },
      { ...notes, value: "done" },
    ]),
  ]);
  expect(replies.map((r) => r.status)).toEqual(["verified", "verified"]);
  expect(await inputs()).toEqual(["first", "notes", "first", "notes"]);
  expect(await page.inputValue("#first")).toBe("Ava");
  expect(await page.inputValue("#notes")).toBe("done");
});
test("Playwright fallback rejects redirected focus before native typing", async () => {
  await page.evaluate(() => {
    document.querySelector("input")!.onfocus = () =>
      document.querySelector("textarea")!.focus();
  });
  const result = await fill([{ label: "Name", value: "secret" }]);
  expect(result.status).not.toBe("verified");
  expect(await inputs()).toEqual([]);
  expect(await page.inputValue("#notes")).toBe("draft");
});
test("a rejected insertion cannot verify just because the initial value matches", async () => {
  await page.evaluate(() => {
    document.querySelector("input")!.onbeforeinput = (e) => e.preventDefault();
  });
  const result = await fill([{ ...first, value: "old" }], { timeout: 600 });
  expect(result.status).toBe("unconfirmed");
  expect(await inputs()).toEqual([]);
});
test("recreates the driver after navigation and handles supported fallback types", async () => {
  expect((await fill()).status).toBe("verified");
  await engine.request({ op: "navigate", url: url + "next", snapshot: false });
  await page.evaluate(() => (document.querySelector("input")!.type = "number"));
  const result = await fill([{ ...first, value: "42" }]);
  expect(result.status, result.text).toBe("verified");
  expect(JSON.parse(result.text).path).toBe("playwright");
  expect(await page.inputValue("#first")).toBe("42");
});

test("stops when the same control moves to an existing different keyed row", async () => {
  await page.evaluate(() => {
    const form = document.forms[0],
      a = document.createElement("div"),
      b = document.createElement("div");
    a.dataset.rowKey = "A";
    b.dataset.rowKey = "B";
    form.append(a, b);
    const n = document.querySelector("textarea")!;
    a.append(n);
    document.querySelector("input")!.oninput = () => b.append(n);
  });
  expect((await fill()).status).toBe("unconfirmed");
  expect(await inputs()).toEqual(["first"]);
});
test("immediate verification honors explicit busy state before and between fields", async () => {
  await page.evaluate(() => {
    const form = document.forms[0];
    function pending() {
      form.ariaBusy = "true";
      setTimeout(() => (form.ariaBusy = "false"), 70);
    }
    pending();
    form.oninput = () => {
      if (form.ariaBusy === "true") form.setAttribute("data-premature", "yes");
      pending();
    };
  });
  const reply = await fill();
  expect(reply.status, reply.text).toBe("verified");
  expect(await page.locator("form").getAttribute("aria-busy")).toBe("false");
  expect(await page.locator("form").getAttribute("data-premature")).toBeNull();
  expect(await inputs()).toEqual(["first", "notes"]);
});
test("cannot report success before a busy validator rejects the field", async () => {
  await page.evaluate(() => {
    const node = document.querySelector("input")!;
    node.oninput = () => {
      node.ariaBusy = "true";
      setTimeout(() => {
        node.setCustomValidity("rejected");
        node.ariaBusy = "false";
      }, 40);
    };
  });
  expect((await fill([first], { timeout: 500 })).status).toBe("unconfirmed");
  expect(await inputs()).toEqual(["first"]);
});
