import { afterAll, beforeAll, test, expect } from "vitest";
import { createServer } from "node:http";
import { once, type EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { Webpilot } from "../../src/sdk.js";
const site = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(`<meta name="viewport" content="width=device-width"><h1>Ready</h1>
 <input aria-label="Name" name="name"><button onclick="document.querySelector('h1').innerText='Done'">Go</button>
 <style>body{margin:0} #target{position:fixed;left:10px;top:150px;width:160px;height:60px}</style>
 <div id="target" ondblclick="this.innerText='double'" oncontextmenu="event.preventDefault();this.innerText='menu'"></div>`);
});
let origin: string;
beforeAll(async () => {
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  origin = "http://127.0.0.1:" + (site.address() as { port: number }).port;
});
afterAll(() => {
  site.closeAllConnections();
  site.close();
});
const engines = process.env.WP_ALL_BROWSERS
  ? (["chromium", "firefox", "webkit"] as const)
  : (["chromium"] as const);
test.each(engines)(
  "real %s snapshot, edit, click and typed Playwright access",
  async (browser) => {
    const app = await Webpilot.launch({
      browser,
      locale: "fr-FR",
      timezoneId: "Asia/Kolkata",
    });
    try {
      const snap = await app.open(origin);
      expect(snap.text).toContain("Ready");
      expect(
        await app.withPage(async (p) =>
          p.context().browser()!.browserType().name(),
        ),
      ).toBe(browser);
      expect(
        await app.withPage((p) =>
          p.evaluate(() => [
            navigator.language,
            new Date("2026-01-01").getTimezoneOffset(),
          ]),
        ),
      ).toEqual(["fr-FR", -330]);
      await app.fillNamed({ name: "Example" });
      expect(
        await app.withPage((p) => p.getByRole("textbox").inputValue()),
      ).toBe("Example");
      expect((await app.click("Go", { expect: "Done" })).status).toBe(
        "verified",
      );
      await app.request({ op: "resize", width: 500, height: 480 });
      await app.request({
        op: "media",
        colorScheme: "dark",
        reducedMotion: "reduce",
      });
      expect(
        await app.withPage((p) =>
          p.evaluate(() => [
            innerWidth,
            matchMedia("(prefers-color-scheme: dark)").matches,
            matchMedia("(prefers-reduced-motion: reduce)").matches,
          ]),
        ),
      ).toEqual([500, true, true]);
    } finally {
      await app.close();
    }
  },
  45000,
);
test("coordinates scoped to the requested origin and mobile preset", async () => {
  const app = await Webpilot.launch({
    device: "Pixel 5",
    geolocation: { latitude: 30, longitude: 70 },
    geolocationOrigin: origin,
  });
  try {
    await app.open(origin);
    const get = () =>
      app.withPage((p) =>
        p.evaluate(
          () =>
            new Promise<number>((resolve, reject) =>
              navigator.geolocation.getCurrentPosition(
                (x) => resolve(x.coords.latitude),
                reject,
                { maximumAge: 0, timeout: 3000 },
              ),
            ),
        ),
      );
    expect(await get()).toBe(30);
    await app.request({
      op: "location",
      geolocation: { latitude: 12, longitude: 1 },
    });
    expect(await get()).toBe(12);
    expect(
      await app.withPage((p) =>
        p.evaluate(() => [
          navigator.maxTouchPoints > 0,
          innerWidth < 600,
          /Android/.test(navigator.userAgent),
        ]),
      ),
    ).toEqual([true, true, true]);
    await app.request({
      op: "pointer",
      events: [{ action: "tap", x: 25, y: 160 }],
    });
  } finally {
    await app.close();
  }
});
test("borrowing a page preserves the caller context, listeners and sibling tab", async () => {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    const a = await ctx.newPage(),
      b = await ctx.newPage();
    await b.goto(origin);
    const before = (b as typeof b & EventEmitter).listenerCount(
      "framenavigated",
    );
    const pilot = Webpilot.fromPage(b);
    await pilot.snapshot();
    await pilot.request({ op: "tab", index: 0 });
    expect(await pilot.withPage(async (p) => p === a)).toBe(true);
    await pilot.close();
    expect((b as typeof b & EventEmitter).listenerCount("framenavigated")).toBe(
      before,
    );
    expect(ctx.pages()).toEqual([a, b]);
    expect(await b.title()).toBe("");
    for (const activated of [false, true]) {
      const borrowed = await ctx.newPage();
      const session = Webpilot.fromPage(borrowed);
      if (activated) await session.snapshot();
      await borrowed.close();
      for (let i = 0; i < 2; i++)
        await expect(session.snapshot()).rejects.toMatchObject({
          code: "FAILED",
        });
      await session.close();
      expect(ctx.pages()).toHaveLength(2);
    }
    await expect(pilot.withPage((p) => p.title())).rejects.toMatchObject({
      code: "CLOSED",
    });
  } finally {
    await browser.close();
  }
});
test("callback ordering, input cleanup, right and double click", async () => {
  const pilot = await Webpilot.launch();
  try {
    await pilot.open(origin);
    const [first, last] = await Promise.all([
      pilot.withPage(async (p) => {
        await p.locator("input").focus();
        return p.url();
      }),
      pilot.request({
        op: "keyboard",
        events: [
          { action: "insert", text: "team" },
          { action: "down", key: "Shift" },
          { action: "press", key: "ArrowLeft" },
          { action: "up", key: "Shift" },
          { action: "insert", text: "!" },
        ],
      }),
    ]);
    expect(first).toBe(origin + "/");
    expect(last.status).toBe("ok");
    expect(await pilot.withPage((p) => p.locator("input").inputValue())).toBe(
      "tea!",
    );
    for (const [button, count, want] of [
      ["right", 1, "menu"],
      ["left", 2, "double"],
    ] as const) {
      await pilot.request({
        op: "pointer",
        events: [{ action: "click", x: 25, y: 165, button, count }],
      });
      expect(
        await pilot.withPage((p) => p.locator("#target").innerText()),
      ).toBe(want);
    }
    await expect(
      pilot.withPage(async () => {
        throw Error("test callback");
      }),
    ).rejects.toThrow("test callback");
    expect((await pilot.snapshot()).status).toBe("ok");
  } finally {
    await pilot.close();
  }
});
test("real video and trace have distinct private files and valid signatures", async () => {
  const root = await mkdtemp(join(tmpdir(), "wp-record-"));
  const pilot = await Webpilot.launch({ artifactsDir: root });
  try {
    for (const op of ["trace", "video"] as const) {
      await pilot.request({ op, action: "start" });
      await expect(
        pilot.request({ op, action: "start" }),
      ).rejects.toMatchObject({ code: "FAILED" });
    }
    await pilot.open(origin);
    await pilot.click("Go", { expect: "Done" });
    await pilot.request({ op: "screenshot" });
    for (const op of ["video", "trace"] as const) {
      const info = JSON.parse(
        (await pilot.request({ op, action: "stop" })).text,
      );
      const path = join(root, info.artifact);
      const data = await readFile(path);
      expect(data.length).toBe(info.bytes);
      expect(data.subarray(0, 4).toString("hex")).toEqual(
        op === "trace" ? "504b0304" : "1a45dfa3",
      );
      expect((await stat(join(path, ".."))).mode & 0o077).toBe(0);
      await expect(pilot.request({ op, action: "stop" })).rejects.toMatchObject(
        { code: "FAILED" },
      );
    }
  } finally {
    await pilot.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
