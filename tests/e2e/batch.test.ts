import { afterAll, beforeAll, beforeEach, test, expect } from "vitest";
import type { Browser, Page } from "playwright";
import { BrowserPool, type Webpilot } from "../../src/sdk";

const origin = "https://owned.test";
const markup = `<!doctype html><form data-key="one">
<input name="first" id="a"><input type=email name="mail" id="b"><textarea name="memo"></textarea>
</form>
<script>
window.log=[];
for(const type of ["beforeinput","input","change","submit"]){
 document.addEventListener(type,e=>{log.push([e.target.name,type,e.isTrusted])},true)
}
</script>`;
const fields = { first: "Ada", mail: "test@example.org", memo: "Données 🌱" };
let page: Page, session: Webpilot;
const pool = new BrowserPool(
  { synchronousFormOrigins: [origin], capacity: 1 },
  {
    prepare: async (ctx) => {
      ctx.on("page", (p) => (page = p));
      await ctx.route("**/*", (r) =>
        r.fulfill({ contentType: "text/html; charset=utf-8", body: markup }),
      );
    },
  },
);
beforeAll(async () => {
  session = await pool.acquire();
});
beforeEach(async () => {
  await session.open(origin, { snapshot: false });
});
afterAll(async () => {
  await pool.close();
});
const run = (data = fields) =>
  session.fillNamed(data, { stableMs: 0, timeout: 2000 });
const events = () =>
  page.evaluate(
    () => Reflect.get(window, "log") as [string, string, boolean][],
  );
const values = () =>
  page.evaluate(() => Object.fromEntries(new FormData(document.forms[0])));
test("one batch respects input order, cancelable beforeinput and trusted Chromium edits", async () => {
  const result = await run();
  expect(JSON.parse(result.text)).toEqual({
    path: "batch",
    completed: 3,
    attempted: 3,
    fields: ["checked", "checked", "checked"],
    total: 3,
  });
  expect(await values()).toEqual(fields);
  expect(await events()).toEqual([
    ["first", "beforeinput", false],
    ["first", "input", true],
    ["first", "change", true],
    ["mail", "beforeinput", false],
    ["mail", "input", true],
    ["mail", "change", true],
    ["memo", "beforeinput", false],
    ["memo", "input", true],
  ]);
});
test("immediate readback only applies to allowed origins and explicit zero stability", async () => {
  expect(JSON.parse((await session.fillNamed(fields)).text).path).toBe("cdp");
  await session.open("https://owned.test.other/", { snapshot: false });
  expect(JSON.parse((await run()).text).path).toBe("cdp");
  expect((await events())[0]).toEqual(["first", "beforeinput", true]);
  await session.open(origin + "/next", { snapshot: false });
  expect(JSON.parse((await run()).text).path).toBe("batch");
});
test.each([
  "cancel",
  "busy",
  "move",
  "redirect",
  "remove",
  "change",
  "invalid",
])("stops on %s without replay", async (mode) => {
  await page.evaluate((mode) => {
    const n = document.querySelector("input")!;
    n.onbeforeinput = (e) => {
      if (mode === "cancel") e.preventDefault();
      if (mode === "busy") n.ariaBusy = "true";
      if (mode === "move") document.forms[0].dataset.key = "two";
      if (mode === "redirect") document.querySelector("textarea")!.focus();
      if (mode === "remove") n.remove();
    };
    n.oninput = () => {
      if (mode === "change") n.value = "rejected";
      if (mode === "invalid") n.setCustomValidity("invalid");
    };
  }, mode);
  await expect(run()).rejects.toMatchObject({ code: "UNCONFIRMED" });
  expect((await events()).filter((e) => e[1] === "beforeinput")).toEqual([
    ["first", "beforeinput", false],
  ]);
  expect(await values()).toMatchObject({ mail: "", memo: "" });
  expect((await events()).filter((e) => e[1] === "input").length).toBe(
    ["change", "invalid"].includes(mode) ? 1 : 0,
  );
});
test("invalid second input stops the third, and a new request starts clean", async () => {
  await expect(run({ ...fields, mail: "invalid" })).rejects.toMatchObject({
    code: "UNCONFIRMED",
  });
  expect(await values()).toEqual({ ...fields, mail: "invalid", memo: "" });
  expect(JSON.parse((await run()).text).path).toBe("batch");
  expect(await values()).toEqual(fields);
});
test("preflight failures dispatch nothing", async () => {
  await expect(
    session.fillNamed({ ...fields, absent: "x" }, { stableMs: 0 }),
  ).rejects.toMatchObject({ code: "FAILED" });
  expect(await events()).toEqual([]);
});
test("unsupported shapes preserve the Playwright path", async () => {
  expect(JSON.parse((await run({ ...fields, memo: "" })).text).path).toBe(
    "playwright",
  );
});
test("reports the actual fallback after native preflight declines", async () => {
  await page.evaluate(() => {
    document.body.append(document.createElement("iframe"));
  });
  expect(JSON.parse((await run()).text).path).toBe("playwright");
  expect(await values()).toEqual(fields);
});
test("a browser disconnect leaves other processes and their leases usable", async () => {
  const browsers: Browser[] = [];
  const p = new BrowserPool(
    { capacity: 2, browserCount: 2 },
    {
      prepare: async (ctx) => {
        browsers.push(ctx.browser()!);
      },
    },
  );
  try {
    const a = await p.acquire(),
      b = await p.acquire();
    expect(new Set(browsers).size).toBe(2);
    await expect(p.acquire()).rejects.toMatchObject({ code: "BUSY" });
    await browsers[0].close();
    await a.close();
    expect((await b.snapshot()).status).toBe("ok");
    await p.use(async (app) =>
      expect((await app.snapshot()).status).toBe("ok"),
    );
    expect(new Set(browsers).size).toBe(3);
    await b.close();
    expect(p.active).toBe(0);
  } finally {
    await p.close();
  }
  expect(browsers.every((b) => !b.isConnected())).toBe(true);
}, 30000);
