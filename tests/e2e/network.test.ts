import {
  vi,
  afterAll,
  beforeAll,
  beforeEach,
  afterEach,
  expect,
  it,
} from "vitest";
import { createServer } from "node:http";
import { once, getEventListeners } from "node:events";
import { chromium, type Browser, type Page } from "playwright";
import { Webpilot } from "../../src/sdk";
import { NetworkActions, type NetworkStep } from "../../src/core/network";

let requests = 0,
  base: string,
  browser: Browser,
  page: Page,
  ops: NetworkActions;
const server = createServer((req, res) => {
  if (req.url === "/") {
    res.setHeader("content-type", "text/html");
    res.end(`<button onclick="console.log('Saved'); console.warn('password: abc'); fetch('/api',{method:'POST',body:'sensitive'})">Save</button>
      <button onclick="fetch('/api',{method:'POST'})">Alternate</button>
      <button onclick="fetch('/api',{method:'POST'})">Alternate</button>
      <button onclick="fetch('/large')">Large</button>
      <button onclick="fetch('/chunked')">Chunked</button>
      <button onclick="fetch('/invalid')">Invalid</button>
      <button onclick="fetch('/plain')">Plain</button>
      <button onclick="fetch('/other')">Other</button>
      <button onclick="fetch('/slow')">Slow</button>
      <button onclick="fetch('/api',{method:'POST'})" disabled>Disabled</button>`);
    return;
  }
  requests++;
  res.setHeader(
    "content-type",
    req.url === "/plain" ? "text/plain" : "application/json",
  );
  if (req.url === "/slow") {
    setTimeout(() => res.end("{}"), 250);
    return;
  }
  if (req.url === "/invalid") return void res.end("{");
  if (req.url === "/large")
    return void res.end(JSON.stringify({ ok: true, n: "X".repeat(40000) }));
  if (req.url === "/chunked") res.write(" ");
  res.statusCode = req.method === "POST" ? 201 : 200;
  res.end(
    JSON.stringify({
      ok: true,
      state: "received",
      code: 123456,
      count: 12,
      nested: { x: 1 },
      data: "password: abc",
      identity: "private field",
      tag: req.headers["x-webpilot-tag"] ?? null,
    }),
  );
});
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  browser = await chromium.launch();
});
beforeEach(async () => {
  ops = new NetworkActions({ allowRoutes: true });
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  page = await ctx.newPage();
  await page.goto(base);
});
afterEach(async () => {
  await ops.close();
  await page.context().close();
});
afterAll(async () => {
  await browser?.close();
  server.close();
});
const run = (s: NetworkStep, signal?: AbortSignal) =>
  ops.run(page, s, 3000, signal);
const wait = () =>
  ({
    op: "wait_response",
    url: base + "/api",
    click: "Save",
    method: "POST",
    status: 201,
  }) as const;
const route = () =>
  ({ op: "route", url: base + "/api", method: "GET" }) as const;
const get = (p: Page, path = "/api") =>
  p.evaluate(async (url) => (await fetch(url)).json(), path);

it("records bounded metadata and returns only explicitly requested scalar response fields", async () => {
  await run({ op: "network", action: "start" });
  await run({ op: "console", action: "start", text: true });
  const result = await run({
    ...wait(),
    project: ["ok", "state", "data", "code", "count"],
  });
  expect(result.status).toBe("verified");
  expect(JSON.parse(result.text)).toEqual({
    method: "POST",
    status: 201,
    fields: {
      ok: true,
      state: "received",
      data: "[redacted]",
      code: "[redacted]",
      count: 12,
    },
  });
  const network = await run({ op: "network", action: "stop" });
  expect(network.text).not.toMatch(/sensitive|\/api|received|private/);
  expect(JSON.parse(network.text).events).toContainEqual(
    expect.objectContaining({
      method: "POST",
      origin: base,
      status: 201,
      outcome: "response",
    }),
  );
  const logs = await run({ op: "console", action: "stop" });
  expect(logs.text).toContain("Saved");
  expect(logs.text).toContain("[redacted]");
  expect(logs.text).not.toContain("abc");
  expect((await run({ op: "console", action: "read" })).status).toBe("failed");
});

it("mocks exact fetch URLs on one tab, refuses false proof and restores normal traffic", async () => {
  const other = await page.context().newPage();
  await other.goto(base);
  const mock = { type: "mock", body: '{"state":"mocked"}' } as const;
  expect((await run({ ...route(), effect: mock })).status).toBe("ok");
  expect(await get(page)).toEqual({ state: "mocked" });
  expect((await get(page, "/api?id=2")).state).toBe("received");
  expect((await get(other)).state).toBe("received");
  expect((await run(wait())).status).toBe("verified");
  await run({ ...route(), method: "POST", effect: mock });
  const count = requests;
  expect((await run(wait())).status).toBe("failed");
  expect(requests).toBe(count);
  await run({ ...route(), effect: { type: "remove" } });
  expect((await get(page)).state).toBe("received");
  expect((await run({ ...route(), effect: { type: "remove" } })).status).toBe(
    "failed",
  );
  await run({ op: "unroute" });
  expect((await run(wait())).status).toBe("verified");
});

it("adds test tags and preserves independent context handlers through cleanup", async () => {
  let matched = 0;
  await page.context().route("**/api", async (r) => {
    matched++;
    await r.fallback();
  });
  await run({
    ...route(),
    effect: { type: "headers", headers: { "x-webpilot-tag": "trial" } },
  });
  expect((await get(page)).tag).toBe("trial");
  expect(matched).toBe(1);
  await ops.close();
  expect((await get(page)).tag).toBeNull();
  expect(matched).toBe(2);
});

it("aborts blocked calls and rejects off-origin requests before dispatch", async () => {
  await run({ op: "network", action: "start" });
  await run({ ...route(), effect: { type: "block" } });
  const pending = page.waitForEvent("requestfailed");
  await expect(get(page)).rejects.toThrow();
  await pending;
  expect((await run({ op: "network", action: "stop" })).text).toContain(
    "failed",
  );
  const count = requests;
  const url = "https://fixture.invalid/api";
  expect(
    (await run({ ...route(), url, effect: { type: "block" } })).status,
  ).toBe("failed");
  expect((await run({ ...wait(), url })).status).toBe("failed");
  expect((await run(wait(), AbortSignal.abort())).status).toBe("failed");
  expect(requests).toBe(count);
});

it("fails closed for missing, nested, and unbounded fields, wrong status or ambiguous clicks", async () => {
  for (const s of [
    { ...wait(), project: ["nested"] },
    { ...wait(), project: ["missing"] },
    { ...wait(), status: 200 },
    { ...wait(), click: "Alternate" },
    ...["Chunked", "Large", "Plain", "Invalid"].map((click) => ({
      ...wait(),
      click,
      method: "GET" as const,
      url: base + "/" + click.toLowerCase(),
      status: 200,
      project: ["ok"],
    })),
  ])
    expect((await run(s)).status).toBe("unconfirmed");
});

it("does not reuse in-flight requests and removes listeners on abort or timeout", async () => {
  const before = ["request", "response", "requestfailed", "close"].map(
    (e) => getEventListeners(page as unknown as EventTarget, e).length,
  );
  const slow = {
    ...wait(),
    click: "Other",
    url: base + "/slow",
    method: "GET" as const,
    status: 200,
  };
  const started = page.waitForRequest(slow.url);
  await page.evaluate(() => {
    void fetch("/slow");
  });
  await started;
  expect((await run({ ...slow, timeout: 450 })).status).toBe("unconfirmed");
  const abort = new AbortController();
  const request = page.waitForRequest(slow.url).then(() => abort.abort());
  expect((await run({ ...slow, click: "Slow" }, abort.signal)).status).toBe(
    "unconfirmed",
  );
  await request;
  expect(
    ["request", "response", "requestfailed", "close"].map(
      (e) => getEventListeners(page as unknown as EventTarget, e).length,
    ),
  ).toEqual(before);
});

it("checks launch permissions on the public SDK, with metadata enabled by default", async () => {
  for (const allowRoutes of [false, true]) {
    const app = await Webpilot.launch({
      allowRoutes,
      tokenAccounting: "upper-bound",
    });
    try {
      await app.open(base, { snapshot: false });
      const cmd = { ...route(), effect: { type: "block" as const } };
      if (allowRoutes) {
        await app.request(cmd);
        await app.request({ op: "unroute" });
      } else {
        await expect(app.request(cmd)).rejects.toMatchObject({
          code: "FAILED",
        });
      }
      await app.request({ op: "network", action: "start" });
      const result = await app.request(wait());
      expect(result.status).toBe("verified");
      const log = await app.request({ op: "network", action: "stop" });
      expect(log.text).toContain('"status":201');
    } finally {
      await app.close();
    }
  }
});

it("never forwards additional headers on explicitly credentialled requests", async () => {
  await run({
    ...route(),
    effect: { type: "headers", headers: { "x-webpilot-tag": "safe" } },
  });
  const count = requests;
  const result = await page.evaluate(async () => {
    try {
      await fetch("/api", { headers: { authorization: "local test" } });
      return "sent";
    } catch {
      return "blocked";
    }
  });
  expect(result).toBe("blocked");
  expect(requests).toBe(count);
});

it("ignores background traffic during actionability checks", async () => {
  await page.evaluate(() => {
    const disabled =
      document.querySelector<HTMLButtonElement>("button:disabled")!;
    disabled.onclick = null;
    setTimeout(() => {
      void fetch("/api", { method: "POST" }).then(() => {
        disabled.disabled = false;
      });
    }, 30);
  });
  expect(
    (await run({ ...wait(), click: "Disabled", timeout: 500 })).status,
  ).toBe("unconfirmed");
});

it("cancels blocked actionability checks and never clicks a replacement", async () => {
  const count = requests;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100);
  try {
    expect(
      (await run({ ...wait(), click: "Disabled" }, controller.signal)).status,
    ).toBe("unconfirmed");
  } finally {
    clearTimeout(timer);
  }
  // A DOM replacement enabled during the trial must not receive the real click.
  // Substitute the DOM node immediately after Playwright pins it.
  const locator = page.getByRole("button", { name: "Disabled", exact: true });
  const resolve = locator.elementHandle.bind(locator);
  vi.spyOn(page, "getByRole").mockReturnValueOnce(locator);
  vi.spyOn(locator, "elementHandle").mockImplementationOnce(async (opts) => {
    const handle = await resolve(opts);
    await handle.evaluate((disabled) => {
      const other = disabled.cloneNode(true) as HTMLButtonElement;
      other.disabled = false;
      disabled.replaceWith(other);
    });
    return handle;
  });
  expect(
    (await run({ ...wait(), click: "Disabled", timeout: 1000 })).status,
  ).toBe("unconfirmed");
  expect(await page.locator("button:disabled").count()).toBe(0);
  expect(requests).toBe(count);
});
