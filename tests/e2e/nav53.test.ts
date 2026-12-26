import { test, expect, beforeAll, afterAll, vi } from "vitest";
import { BrowserPool } from "../../src/sdk.js";
import { mountedText } from "../../src/core/fast.js";
import { createServer } from "node:http";
import { once, type EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

const server = createServer(async (req, res) => {
  if (req.url === "/defer.js") {
    res.setHeader("Content-Type", "application/javascript");
    await sleep(60);
    res.end("document.title='done'");
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(`<script defer src="/defer.js"></script>
    <main>
    <a href="#part">Hash</a>
    <a href="/start">Reload</a>
    <a href="/other">Other</a>
    <p data-ref="draft 1">First</p><p data-ref="draft 2">Second</p>
    <button onclick="history.pushState(null, '', '/done?secret=demo#end')">Done</button>
    <button onclick="history.pushState(null,'','/transient');setTimeout(()=>{history.replaceState(null,'','/other');history.replaceState(null,'','/transient')},120)">Temporary</button>
    </main>`);
});
let base: string;
const pool = new BrowserPool({ capacity: 2, tokenAccounting: "upper-bound" });
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
});
afterAll(async () => {
  await pool.close();
  server.closeAllConnections();
  server.close();
});
test("exact open and delayed URL waits need no DOM observer and preserve lifecycle checks", async () => {
  await pool.use(async (pilot) => {
    const page = await pilot.withPage(async (p) => p);
    const observer = vi.spyOn(page, "evaluateHandle");
    const expected = base + "/start?token=redacted#here";
    const opened = await pilot.open(expected, { expect: { url: expected } });
    expect(opened).toMatchObject({ status: "verified", text: base + "/start" });
    expect(await page.title()).toBe("done");
    await page.evaluate(() =>
      setTimeout(() => history.pushState(null, "", "/spa#changed"), 80),
    );
    const result = await pilot.request({
      op: "wait",
      expect: { url: base + "/spa#changed" },
      timeout: 2000,
    });
    expect(result).toMatchObject({ status: "verified", text: base + "/spa" });
    expect(observer).not.toHaveBeenCalled();
    observer.mockRestore();
  });
});
test("detect transient URL changes even when history returns in the same JS turn", async () => {
  await pool.use(async (pilot) => {
    await pilot.open(base, { snapshot: false });
    const page = await pilot.withPage(async (p) => p);
    const before = (page as typeof page & EventEmitter).listenerCount(
      "framenavigated",
    );
    await expect(
      pilot.click("Temporary", {
        expect: { url: base + "/transient" },
        stableMs: 350,
      }),
    ).rejects.toMatchObject({ code: "UNCONFIRMED" });
    expect(
      (page as typeof page & EventEmitter).listenerCount("framenavigated"),
    ).toBe(before);
  });
});
test("stable URL receipts hide sensitive components and release listeners on abort", async () => {
  await pool.use(async (pilot) => {
    await pilot.open(base, { snapshot: false });
    const target = base + "/done?secret=demo#end";
    const page = await pilot.withPage(async (p) => p);
    const listeners = () =>
      ["framenavigated", "close", "crash", "domcontentloaded"].map((event) =>
        (page as typeof page & EventEmitter).listenerCount(event),
      );
    const initial = listeners();
    const start = performance.now();
    const done = await pilot.click("Done", {
      expect: { url: target },
      stableMs: 100,
    });
    expect(done).toMatchObject({ status: "verified", text: base + "/done" });
    expect(performance.now() - start).toBeGreaterThanOrEqual(100);
    expect(listeners()).toEqual(initial);
    const abort = new AbortController();
    const task = pilot.request(
      { op: "wait", expect: { url: target }, stableMs: 3000 },
      abort.signal,
    );
    await expect
      .poll(() =>
        (page as typeof page & EventEmitter).listenerCount("framenavigated"),
      )
      .toBe(initial[0] + 1);
    abort.abort();
    await expect(task).rejects.toMatchObject({ code: "UNCONFIRMED" });
    expect(listeners()).toEqual(initial);
    await expect(
      pilot.request({
        op: "wait",
        expect: { url: target },
        stableMs: 200,
        timeout: 30,
      }),
    ).rejects.toMatchObject({ code: "INVALID" });
    expect(listeners()).toEqual(initial);
  });
});
test("native selectors match Playwright exactly and ambiguous selectors still fail", async () => {
  await pool.use(async (pilot) => {
    await pilot.open(base, { snapshot: false });
    const page = await pilot.withPage(async (p) => p);
    const read = (selector: string) =>
      mountedText(page, selector, new AbortController().signal);
    await expect.poll(() => read("p:first-of-type")).toEqual(["First"]);
    for (const selector of [
      "p:first-of-type",
      "p:last-of-type",
      "p:nth-of-type(2)",
      "p:nth-last-of-type(2)",
      "main:only-of-type > p[data-ref='draft 2']",
      '[data-ref="draft 1"]',
    ]) {
      expect(await read(selector)).toEqual([
        await page.locator(selector).innerText(),
      ]);
    }
    for (const selector of [
      "p",
      "p[data-ref]",
      "p:visible",
      "p >> text=First",
      "p:nth-of-type(3)",
      "p:nth-of-type(2n+1)",
      "p:has-text('First')",
    ]) {
      expect(await read(selector)).toBeUndefined();
    }
    await expect(
      pilot.extract({ selector: "p[data-ref]", full: true }),
    ).rejects.toMatchObject({ code: "FAILED" });
    const other = await pilot.extract({
      selector: "p:has-text('First')",
      full: true,
    });
    expect(other.text).toBe("First");
  });
});
test("same-document anchors, reloads and history moves respect the destination and lifecycle", async () => {
  await pool.use(async (pilot) => {
    const url = base + "/start";
    await pilot.open(url, { snapshot: false });
    const page = await pilot.withPage(async (p) => p);
    const loaded = vi.fn();
    page.on("domcontentloaded", loaded);
    try {
      // Guard against replaying a write when its URL condition is already true.
      await expect(
        pilot.click("Reload", { expect: { url } }),
      ).rejects.toMatchObject({ code: "FAILED" });
      await expect(
        pilot.click("Hash", {
          role: "link",
          expect: { url: url + "#part" },
          stableMs: 50,
        }),
      ).resolves.toMatchObject({ status: "verified", text: url });
      expect(page.url()).toBe(url + "#part");
      expect(loaded).not.toHaveBeenCalled();
      await expect(
        pilot.request({ op: "refresh", expect: { url: url + "#part" } }),
      ).resolves.toMatchObject({ status: "verified", text: url });
      expect(loaded).toHaveBeenCalledOnce();
      expect(await page.title()).toBe("done");
      await expect(
        pilot.click("Other", {
          role: "link",
          expect: { url: base + "/other" },
          stableMs: 50,
        }),
      ).resolves.toMatchObject({ status: "verified", text: base + "/other" });
      await expect(
        pilot.request({ op: "back", expect: { url: url + "#part" } }),
      ).resolves.toMatchObject({ status: "verified", text: url });
      await expect(
        pilot.request({ op: "forward", expect: { url: base + "/other" } }),
      ).resolves.toMatchObject({ status: "verified", text: base + "/other" });
    } finally {
      page.off("domcontentloaded", loaded);
    }
  });
});
