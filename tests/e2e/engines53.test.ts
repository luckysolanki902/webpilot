import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Scheduler } from "../../src/backend/scheduler.js";
import { BrowserPool, Webpilot } from "../../src/sdk.js";

vi.setConfig({ testTimeout: 45000 });

// Chromium has faster paths for these actions. Every engine must return the
// same outcome, including the refusals. Run with WP_ALL_BROWSERS=1.
const engines = process.env.WP_ALL_BROWSERS
  ? (["chromium", "firefox", "webkit"] as const)
  : (["chromium"] as const);
let origin: string;
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(`<!doctype html><title>${req.url}</title><h1>Ready</h1>
  <input name="owner"><input type="file" id="keep"><input type="file" id="reset">
  <button id="ask" onclick="window.answer=prompt('Name?')">Ask</button>
  <button id="off" disabled onclick="window.answer=prompt('Name?')">Off</button>
  <a href="/next">Next</a><a href="#part">Hash</a>
  <button onclick="setTimeout(()=>history.pushState(null,'','/spa'),60)">Route</button>
  <button onclick="history.pushState(null,'','/gone');setTimeout(()=>history.replaceState(null,'','/back'),60)">Bounce</button>
  <button onclick="history.pushState(null,'','/again');setTimeout(()=>location.reload(),60)">Reload</button>
  <script>document.querySelector("#reset").onchange=(e)=>
    Promise.resolve().then(()=>{e.target.value=""})</script>`);
});
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
const files = [{ name: "a.txt", mimeType: "text/plain", base64: "YWJj" }];
const prompt = {
  op: "dialog",
  selector: "#ask",
  kind: "prompt",
  message: "Name?",
  accept: true,
  promptText: "demo",
} as const;

test.each(engines)(
  "%s confirms destinations and rejects transient ones",
  async (browser) => {
    const app = await Webpilot.launch({ browser, timeout: 9000 });
    try {
      const url = origin + "/start";
      const opened = await app.open(url, { expect: { url } });
      expect(opened).toMatchObject({ status: "verified", text: url });
      for (const [name, role, path, stableMs] of [
        ["Hash", "link", "/start#part", 50],
        ["Route", "button", "/spa", 80],
        ["Next", "link", "/next", 0],
      ] as const) {
        const reply = await app.click(name, {
          role,
          stableMs,
          expect: { url: origin + path },
        });
        expect(reply.status).toBe("verified");
        expect(await app.withPage(async (p) => p.url())).toBe(origin + path);
      }
      await expect(
        app.click("Bounce", {
          expect: { url: origin + "/gone" },
          stableMs: 300,
        }),
      ).rejects.toMatchObject({ code: "UNCONFIRMED" });
      await expect(
        app.click("Reload", {
          expect: { url: origin + "/again" },
          stableMs: 600,
        }),
      ).rejects.toMatchObject({ code: "UNCONFIRMED" });
      await app.open(url, { snapshot: false });
      await expect(
        app.click("Next", {
          role: "link",
          expect: { url: origin + "/elsewhere" },
          timeout: 700,
        }),
      ).rejects.toMatchObject({ code: "UNCONFIRMED" });
    } finally {
      await app.close();
    }
  },
);

test.each(engines)(
  "%s keeps upload and prompt outcomes identical",
  async (browser) => {
    const app = await Webpilot.launch({ browser, timeout: 9000 });
    try {
      await app.open(origin, { snapshot: false });
      const upload = (selector: string) =>
        app.request({
          op: "upload",
          origin,
          selector,
          files,
          // Only the absent target should wait for its limit.
          ...(selector === "#missing" && { timeout: 1500 }),
        });
      expect(JSON.parse((await upload("#keep")).text).selected).toEqual([
        { name: "a.txt", size: 3 },
      ]);
      await expect(upload("#reset")).rejects.toMatchObject({
        code: "UNCONFIRMED",
      });
      for (const selector of ["#missing", "input[", 'input[type="file"]'])
        await expect(upload(selector)).rejects.toMatchObject({
          code: "FAILED",
        });
      expect((await app.request({ ...prompt, origin })).status).toBe(
        "verified",
      );
      await expect(
        app.request({ ...prompt, origin, selector: "#off", timeout: 600 }),
      ).rejects.toMatchObject({ code: "FAILED" });
      await expect(
        app.request({ ...prompt, origin, message: "Other?" }),
      ).rejects.toMatchObject({ code: "UNCONFIRMED" });
      expect(
        await app.withPage((p) =>
          p.evaluate(async () => [
            await document
              .querySelector<HTMLInputElement>("#keep")!
              .files![0].text(),
            Reflect.get(window, "answer"),
          ]),
        ),
      ).toEqual(["abc", null]);
    } finally {
      await app.close();
    }
  },
);

test.each(engines)(
  "%s queues six isolated drafts on two slots without mixing data",
  async (browser) => {
    const pool = new BrowserPool({ browser, capacity: 2, timeout: 12000 });
    const queue = new Scheduler({ capacity: 2, maxPending: 8 });
    let peak = 0;
    try {
      const owners = Array.from({ length: 6 }, (_, i) => "user-" + i);
      const seen = await Promise.all(
        owners.map((owner) =>
          queue.run(owner, () =>
            pool.use(async (app) => {
              peak = Math.max(peak, pool.active);
              await app.open(origin, { snapshot: false });
              await app.fillNamed({ owner });
              await app.request({
                op: "upload",
                origin,
                selector: "#keep",
                files: [
                  {
                    ...files[0],
                    base64: Buffer.from(owner).toString("base64"),
                  },
                ],
              });
              await app.request({ ...prompt, origin, promptText: owner });
              const [heading, state] = [
                await app.extract({ selector: "h1", full: true }),
                await app.withPage((p) =>
                  p.evaluate(async () => [
                    document.querySelector<HTMLInputElement>("[name=owner]")!
                      .value,
                    await document
                      .querySelector<HTMLInputElement>("#keep")!
                      .files![0].text(),
                    Reflect.get(window, "answer"),
                  ]),
                ),
              ];
              expect(heading.text).toBe("Ready");
              return state;
            }),
          ),
        ),
      );
      expect(seen).toEqual(owners.map((o) => [o, o, o]));
      expect(peak).toBe(2);
      expect(pool.active).toBe(0);
    } finally {
      queue.close();
      await pool.close();
    }
  },
  45000,
);
