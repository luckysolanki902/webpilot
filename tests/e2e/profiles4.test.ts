import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import type { BrowserContext } from "playwright";
import { ProfilePool, type ProfileState } from "../../src/backend/profiles";
import type { Webpilot } from "../../src/sdk";

// Account IDs are synthetic. All traffic stays on this test server.
let preflightRequests = 0;
const server = createServer((req, res) => {
  if (req.url?.includes("webpilot-local-check")) preflightRequests++;
  const account = req.headers.cookie?.match(/(?:^|; )user=(a|b)(?:;|$)/)?.[1];
  if (req.url === "/seed")
    res.setHeader("Set-Cookie", "user=a; Path=/; HttpOnly; SameSite=Strict");
  res.setHeader("Content-Type", "text/html");
  res.end(
    "<main>" +
      (account ?? "guest") +
      '</main><label>Note <input name="note"></label>',
  );
});
let origin: string;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
});
afterAll(() => {
  server.close();
});
const verify = async (app: Webpilot) => {
  await app.open(origin, { snapshot: false });
  return (await app.extract({ selector: "main" })).text === "a";
};

it("restores only the expected cookie, local storage and optional IndexedDB after browser shutdown", async () => {
  const first = new ProfilePool({ sandbox: false });
  let state: ProfileState;
  try {
    ({ state } = await first.run(
      {
        origins: [origin],
        indexedDB: true,
        verify: async (app) => {
          await app.open(origin + "/seed", { snapshot: false });
          return verify(app);
        },
      },
      async (_, ctx) => {
        await ctx.addCookies([
          { url: "https://other.example", name: "foreign", value: "excluded" },
        ]);
        await ctx.pages()[0].evaluate(async () => {
          localStorage.setItem("label", "Alice");
          sessionStorage.setItem("temp", "never persist");
          const request = indexedDB.open("identity", 1);
          request.onupgradeneeded = () =>
            request.result.createObjectStore("marker");
          await new Promise<void>((resolve, reject) => {
            request.onsuccess = () => resolve();
            request.onerror = reject;
          });
          const tx = request.result.transaction("marker", "readwrite");
          tx.objectStore("marker").put("Alice", "owner");
          await new Promise<void>((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onabort = reject;
          });
          request.result.close();
        });
      },
    ));
    expect(state.cookies.map((c) => c.name)).toEqual(["user"]);
    expect(state.origins.map((o) => o.origin)).toEqual([origin]);
    expect(JSON.stringify(state)).not.toContain("never persist");
  } finally {
    await first.close();
  }
  const next = new ProfilePool({ sandbox: false, restoreConcurrency: 1 });
  try {
    const result = await next.run(
      { origins: [origin], state, indexedDB: true, verify },
      async (app, ctx) => {
        const marker = await ctx.pages()[0].evaluate(async () => {
          const request = indexedDB.open("identity", 1);
          await new Promise<void>((resolve, reject) => {
            request.onsuccess = () => resolve();
            request.onerror = reject;
          });
          const read = request.result
            .transaction("marker")
            .objectStore("marker")
            .get("owner");
          await new Promise<void>((resolve, reject) => {
            read.onsuccess = () => resolve();
            read.onerror = reject;
          });
          request.result.close();
          return [
            read.result,
            localStorage.getItem("label"),
            sessionStorage.getItem("temp"),
          ];
        });
        expect(marker).toEqual(["Alice", "Alice", null]);
        const receipt = await app.fillNamed({ note: "new" }, { stableMs: 0 });
        const page = ctx.pages()[0];
        expect(
          await page.evaluate(() =>
            fetch("/.well-known/webpilot-local-check").then(
              () => false,
              () => true,
            ),
          ),
        ).toBe(true);
        await page.goBack({ waitUntil: "domcontentloaded" }).catch((error) => {
          expect(String(error)).toMatch(/ERR_BLOCKED_BY_CLIENT/);
        });
        return receipt.status;
      },
    );
    expect(result.value).toBe("verified");
    expect(preflightRequests).toBe(0);
    expect(result.timings.totalMs).toBeGreaterThan(result.timings.workMs);
    const unauthorized = vi.fn();
    await expect(
      next.run({ origins: [origin], verify }, unauthorized),
    ).rejects.toMatchObject({ code: "UNCONFIRMED" });
    expect(unauthorized).not.toHaveBeenCalled();
    expect(next.active).toBe(0);
  } finally {
    await next.close();
  }
});

it("makes a bad, expired state fail before account navigation", async () => {
  const pool = new ProfilePool({ sandbox: false });
  const probe = vi.fn(async () => true);
  const state: ProfileState = {
    cookies: [
      {
        name: "user",
        value: "a",
        domain: "127.0.0.1",
        path: "/",
        expires: 10,
        secure: false,
        httpOnly: true,
        sameSite: "Strict",
      },
    ],
    origins: [],
  };
  try {
    await expect(
      pool.run({ origins: [origin], state, verify: probe }, async () => {}),
    ).rejects.toMatchObject({ code: "UNCONFIRMED" });
    expect(probe).not.toHaveBeenCalled();
    expect(pool.active).toBe(0);
  } finally {
    await pool.close();
  }
});

it("isolates simultaneous accounts and keeps the browser reusable after a callback throws", async () => {
  const pool = new ProfilePool({ sandbox: false, capacity: 2 });
  try {
    await expect(
      pool.run({ origins: [origin], verify: async () => true }, async () => {
        throw Error("fixture");
      }),
    ).rejects.toThrow("fixture");
    const results = await Promise.all(
      ["a", "b"].map((id) =>
        pool.run(
          {
            origins: [origin],
            verify: async (app, ctx) => {
              await ctx.addCookies([{ url: origin, name: "user", value: id }]);
              await app.open(origin, { snapshot: false });
              return (await app.extract({ selector: "main" })).text === id;
            },
          },
          async (_app, ctx) => ctx.pages()[0].locator("main").textContent(),
        ),
      ),
    );
    expect(results.map((r) => r.value)).toEqual(["a", "b"]);
    expect(results.map((r) => r.state.cookies[0].value)).toEqual(["a", "b"]);
  } finally {
    await pool.close();
  }
});

it("closes the context during cancellation and releases a provider only once", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.WP_CHROMIUM,
  });
  const release = vi.fn(async () => {});
  const pool = new ProfilePool({
    provider: {
      acquire: async () => ({ context: await browser.newContext(), release }),
    },
  });
  const control = new AbortController();
  try {
    const task = pool.run(
      {
        origins: [origin],
        profileRef: "connected",
        verify: async () => true,
        signal: control.signal,
      },
      async (app) => {
        await app.open(origin, { snapshot: false });
        control.abort();
        return await new Promise<void>(() => {});
      },
    );
    await expect(task).rejects.toMatchObject({ code: "CANCELLED" });
    expect(release).toHaveBeenCalledOnce();
    expect(browser.contexts()).toHaveLength(0);
  } finally {
    await pool.close();
    await browser.close();
  }
});
