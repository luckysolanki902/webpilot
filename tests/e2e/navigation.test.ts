import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { Engine } from "../../src/core/engine";
import { setTimeout as sleep } from "node:timers/promises";

const base = "https://routes.test/";
let browser: Browser, page: Page, engine: Engine;
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.WP_CHROMIUM });
  const context = await browser.newContext();
  context.on("page", (p) => {
    page = p;
  });
  await context.route("**/*", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/gate.js") {
      await sleep(120);
      return route.fulfill({
        contentType: "text/javascript",
        body: "document.title='ready'",
      });
    }
    const body =
      path === "/"
        ? `
   <a href="/result?token=private#part" onclick="sessionStorage.trusted=event.isTrusted">Go</a>
   <a href="/result" onclick="event.preventDefault();setTimeout(()=>history.pushState(null,'','/late'),75)">Late</a>
   <a href="/other">Wrong</a>
   <a href="/dup">Duplicate</a><a href="/dup">Duplicate</a>
   <a hidden href="/result">Hidden</a>
   <a href="/stay" onclick="event.preventDefault();window.clicked=true">Stay</a>
   <a href="/transient" onclick="event.preventDefault();history.pushState(null,'','/transient');setTimeout(()=>history.replaceState(null,'','/gone'),60)">Transient</a>
  `
        : '<script defer src="/gate.js"></script><h1>Destination</h1>';
    await route.fulfill({ contentType: "text/html", body });
  });
  engine = new Engine({ context, timeout: 3000 });
});
beforeEach(async () => {
  const opened = await engine.request({
    op: "navigate",
    url: base,
    snapshot: false,
  });
  expect(opened.status).toBe("ok");
});
afterAll(async () => {
  await engine?.close();
  await browser?.close();
});
const click = (
  name: string,
  path: string,
  timeout = 1500,
  stableMs = 0,
  signal?: AbortSignal,
) =>
  engine.request(
    {
      op: "click",
      role: "link",
      name,
      expect: { url: base + path },
      timeout,
      stableMs,
    },
    signal,
  );
test("exact navigation verifies a trusted click after DOMContentLoaded without a renderer observer", async () => {
  const monitor = vi.spyOn(page, "evaluateHandle");
  const onLoaded = vi.fn();
  page.on("domcontentloaded", onLoaded);
  try {
    const result = await click("Go", "result?token=private#part");
    expect(result).toEqual({ status: "verified", text: base + "result" });
    expect(onLoaded).toHaveBeenCalledOnce();
    expect(monitor).not.toHaveBeenCalled();
    expect(
      await page.evaluate(() => [document.title, sessionStorage.trusted]),
    ).toEqual(["ready", "true"]);
  } finally {
    page.off("domcontentloaded", onLoaded);
    monitor.mockRestore();
  }
});
test("delayed pushState succeeds without DOM mutations", async () => {
  expect((await click("Late", "late")).status).toBe("verified");
});
test.each([
  "result?token=incorrect#part",
  "result?token=private#other",
  "res*?token=private#part",
])("never matches a different URL %s", async (path) => {
  expect((await click("Go", path, 500)).status).toBe("unconfirmed");
});
test("skips an already satisfied action and preserves strict target selection", async () => {
  expect((await click("Stay", "")).status).toBe("failed");
  expect(await page.evaluate(() => Reflect.has(window, "clicked"))).toBe(false);
  expect((await click("Duplicate", "dup")).status).toBe("failed");
  expect((await click("Hidden", "result", 200)).status).not.toBe("verified");
  expect(page.url()).toBe(base);
});
test("explicit stability still detects a temporary URL", async () => {
  expect((await click("Transient", "transient", 1500, 200)).status).toBe(
    "unconfirmed",
  );
});
test("cancellation after dispatch interrupts navigation verification", async () => {
  const stop = new AbortController();
  const pending = click("Stay", "stay", 10000, 0, stop.signal);
  await page.waitForFunction(() => Reflect.has(window, "clicked"), undefined, {
    timeout: 1500,
  });
  stop.abort();
  expect((await pending).status).toBe("unconfirmed");
  expect((await click("Late", "late")).status).toBe("verified");
}, 5000);
