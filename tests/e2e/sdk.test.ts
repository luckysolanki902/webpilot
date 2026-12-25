import { it, expect, beforeAll, afterAll } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { BrowserPool, Webpilot } from "../../src/sdk";
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  res.end(
    '<main>ready</main><label>Name<input></label><button onclick="document.querySelector(\'main\').textContent=document.querySelector(\'input\').value">Save</button><script>if(localStorage.marker)document.querySelector("main").textContent="leak";localStorage.marker="yes"</script>',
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
