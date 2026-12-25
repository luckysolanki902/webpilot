import { it, expect, beforeAll, afterAll } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { BrowserPool, Webpilot } from "../../src/sdk";
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(
    '<main>ready</main><label>Name<input name="contact.name"></label><button onclick="document.querySelector(\'main\').textContent=document.querySelector(\'input\').value">Save</button><script>if(localStorage.marker)document.querySelector("main").textContent="leak";localStorage.marker="yes"</script>',
  );
});
let base: string;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
});
afterAll(() => {
  server.close();
});
it("executes ordered SDK actions, handles errors, and closes exactly once", async () => {
  const app = await Webpilot.launch();
  try {
    const seq = await Promise.all([
      app.open(base),
      app.fill({ Name: "Example" }),
      app.click("Save", { role: "button", expect: "Example" }),
      app.extract({ selector: "main", format: "text" }),
    ]);
    expect(seq.map((s) => s.status)).toEqual([
      "ok",
      "verified",
      "verified",
      "ok",
    ]);
    expect(seq[3].text).toBe("Example");
    expect(seq[2].durationMs).toBeGreaterThan(0);
    await expect(
      // @ts-expect-error verify the runtime guard for JavaScript callers
      app.request({ op: "eval", expression: "1" }),
    ).rejects.toMatchObject({ code: "INVALID" });
    await expect(
      app.request({ op: "stats" }, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    await expect(
      app.request({ op: "wait", expect: "Never", timeout: 120 }),
    ).rejects.toMatchObject({ code: "UNCONFIRMED" });
    expect((await app.snapshot()).text).toContain("Example");
  } finally {
    await Promise.all([app.close(), app.close()]);
  }
  await expect(app.open(base)).rejects.toMatchObject({ code: "CLOSED" });
});
it("rejects overload, reuses slots after exceptions and isolates contexts", async () => {
  const pool = new BrowserPool({ capacity: 2 });
  try {
    const [a, b] = await Promise.all([pool.acquire(), pool.acquire()]);
    await expect(pool.acquire()).rejects.toMatchObject({ code: "BUSY" });
    for (const session of [a, b]) {
      await session.open(base);
      expect((await session.extract({ selector: "main" })).text).toBe("ready");
    }
    await a.close();
    await expect(
      pool.use(async () => {
        throw Error("user exception");
      }),
    ).rejects.toThrow("user exception");
    expect(pool.active).toBe(1);
    await pool.use(async (session) => {
      await session.open(base);
      expect((await session.extract({ selector: "main" })).text).toBe("ready");
    });
    expect((await b.extract({ selector: "main" })).text).toBe("ready");
  } finally {
    await pool.close();
  }
  expect(pool.active).toBe(0);
  await expect(pool.acquire()).rejects.toMatchObject({ code: "CLOSED" });
});
it("releases failed launches and rejects queue overflow", async () => {
  const bad = new BrowserPool({
    executablePath: "/missing-webpilot-test-browser",
  });
  await expect(bad.acquire()).rejects.toMatchObject({ code: "FAILED" });
  expect(bad.active).toBe(0);
  await bad.close();
  const w = await Webpilot.launch();
  try {
    const queued = Array.from({ length: 64 }, () => w.request({ op: "stats" }));
    await expect(w.request({ op: "stats" })).rejects.toMatchObject({
      code: "BUSY",
    });
    await Promise.all(queued);
  } finally {
    await w.close();
  }
});
it("skips only the requested snapshot and validates exact field names", async () => {
  const app = await Webpilot.launch();
  try {
    expect((await app.open(base, { snapshot: false })).text).toBe(
      "DOMContentLoaded",
    );
    const fill = (fieldName: string) =>
      app.request({
        op: "fill_form",
        stableMs: 0,
        groups: [{ fields: [{ fieldName, value: "fast" }] }],
      });
    await expect(fill('bad"]')).rejects.toMatchObject({ code: "INVALID" });
    expect((await fill("contact.name")).status).toBe("verified");
    expect((await app.click("Save", { expect: "fast" })).status).toBe(
      "verified",
    );
    expect((await app.open(base)).text).toContain("Name");
  } finally {
    await app.close();
  }
});
it("reclaims a slot and relaunches after browser disconnection", async () => {
  let first = true;
  const pool = new BrowserPool(
    { capacity: 1 },
    {
      prepare: async (ctx) => {
        if (first) {
          first = false;
          await ctx.browser()!.close();
        }
      },
    },
  );
  try {
    await expect(pool.acquire()).rejects.toThrow();
    expect(pool.active).toBe(0);
    await pool.use(async (app) =>
      expect((await app.open(base)).text).toContain("ready"),
    );
  } finally {
    await pool.close();
  }
});
it("fills named controls with cancellation, argument and timing guards", async () => {
  const app = await Webpilot.launch();
  try {
    const fields = { "contact.name": "Ada" };
    await app.open(base, { snapshot: false });
    await expect(
      app.fillNamed(fields, {}, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    for (const invalid of [
      {},
      { "bad name": "value" },
      ["name"],
      { name: false },
      null,
    ]) {
      await expect(
        app.fillNamed(invalid as Record<string, string>),
      ).rejects.toMatchObject({ code: "INVALID" });
    }
    const result = await app.fillNamed(fields);
    expect(result.durationMs).toBeGreaterThanOrEqual(100);
    expect(JSON.parse(result.text).path).toBe("cdp");
    expect(
      (await app.click("Save", { expect: "Ada", stableMs: 0 })).status,
    ).toBe("verified");
  } finally {
    await app.close();
  }
});
