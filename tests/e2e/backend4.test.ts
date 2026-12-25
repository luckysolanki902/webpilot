import { test, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { BrowserPool } from "../../src/sdk";
import {
  BrowserWorker,
  compactView,
  ProfilePool,
  JobStore,
  serveJobs,
  type Timing,
} from "../../src/backend/index";

const site = createServer((req, res) => {
  const owner = req.headers.cookie?.match(/user=(u\d+)/)?.[1];
  const seed = req.url?.match(/^\/seed\/(u\d+)$/)?.[1];
  if (seed)
    res.setHeader(
      "set-cookie",
      "user=" + seed + "; Path=/; HttpOnly; SameSite=Strict",
    );
  res.setHeader("content-type", "text/html");
  res.end("<h1>" + (seed ?? owner ?? "guest") + "</h1><input name='alias'>");
});
let origin: string;
beforeAll(async () => {
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const addr = site.address();
  if (!addr || typeof addr === "string") throw Error();
  origin = "http://127.0.0.1:" + addr.port;
});
afterAll(() => {
  site.close();
});

test("explicit blank page reserve is bounded, single-use and does not leak state", async () => {
  const pool = new BrowserPool({
    capacity: 2,
    warmPages: 2,
    tokenAccounting: "upper-bound",
  });
  try {
    await Promise.all([pool.prime(), pool.prime()]);
    expect(pool.active).toBe(0);
    const held = await pool.acquire();
    await held.open(origin + "/seed/u1", { snapshot: false });
    await pool.use(async (s) => {
      await s.open(origin, { snapshot: false });
      expect((await compactView(s, { selector: "h1" })).text).toBe("guest");
      await expect(pool.acquire()).rejects.toMatchObject({ code: "BUSY" });
    });
    await held.close();
    await pool.prime();
    await pool.use(async (s) => {
      await s.open(origin, { snapshot: false });
      expect((await compactView(s, { selector: "h1" })).text).toBe("guest");
    });
  } finally {
    await pool.close();
  }
  await expect(pool.prime()).rejects.toMatchObject({ code: "CLOSED" });
});

test("ten accounts survive browser, controller and database restart with isolated job receipts", async () => {
  const root = mkdtempSync(join(tmpdir(), "wp-backend-")),
    key = randomBytes(32);
  const opt = { path: join(root, "jobs.sqlite"), key };
  const samples: Timing[] = [];
  try {
    for (const wave of [0, 1]) {
      const store = new JobStore(opt),
        pool = new ProfilePool({
          capacity: 4,
          restoreConcurrency: 2,
          sandbox: false,
        });
      const seen = new Set<string>();
      const worker = new BrowserWorker({
        store,
        pool,
        tenant: "shop",
        maxInFlight: 10,
        async plan(job) {
          expect(job).not.toHaveProperty("state");
          expect(job).not.toHaveProperty("lease");
          return "alias-" + job.account;
        },
        profile: (job) => ({
          origins: [origin],
          requireState: wave === 1,
          verify: async (s) => {
            await s.open(wave ? origin : origin + "/seed/" + job.account, {
              snapshot: false,
            });
            return (
              (await compactView(s, { selector: "h1" })).text === job.account
            );
          },
        }),
        async execute(s, value, job, ctx) {
          const receipt = await s.fillNamed({ alias: value }, { stableMs: 0 });
          expect(receipt.status).toBe("verified");
          const page = ctx.pages()[0];
          expect(await page.locator("input").inputValue()).toBe(
            "alias-" + job.account,
          );
          expect(await page.locator("h1").innerText()).toBe(job.account);
          seen.add(job.account);
          return "done";
        },
        onTiming(t) {
          samples.push(t);
        },
      });
      try {
        const jobs = Array.from({ length: 10 }, (_, i) =>
          worker.enqueue({
            tenant: "shop",
            account: "u" + i,
            payload: { wave },
            idempotencyKey: wave + "." + i,
          }),
        );
        await worker.drain();
        for (const j of jobs) {
          const row = store.get("shop", j.id)!;
          expect(row).toMatchObject({
            status: "succeeded",
            result: { value: "done" },
          });
          expect(JSON.stringify(row)).not.toContain("alias-");
          expect(store.get("another", j.id)).toBeUndefined();
        }
        expect(seen.size).toBe(10);
        expect(pool.active).toBe(0);
      } finally {
        await worker.close();
        await pool.close();
        store.close();
      }
    }
    expect(samples).toHaveLength(20);
    for (const t of samples) {
      expect(t.queueMs + t.planningMs + t.processingMs).toBeCloseTo(
        t.totalMs,
        3,
      );
      expect(t.browser?.verifyMs).toBeGreaterThan(0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test("accept a durable job over loopback before the worker starts, then retrieve its receipt", async () => {
  const store = new JobStore({ path: ":memory:", key: randomBytes(32) });
  const token = "X".repeat(40);
  const server = await serveJobs({
    store,
    port: 0,
    tenants: [{ tenant: "opaque", account: "u7", token }],
  });
  const pool = new ProfilePool({ sandbox: false });
  const worker = new BrowserWorker({
    store,
    pool,
    plan: async () => "h1",
    profile: () => ({
      origins: [origin],
      verify: async (app) => {
        await app.open(origin, { snapshot: false });
        return (await compactView(app, { selector: "h1" })).text === "guest";
      },
    }),
    execute: async (app, selector) =>
      (await compactView(app, { selector })).text,
  });
  try {
    const headers = {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    };
    const jobs = "http://127.0.0.1:" + server.port + "/jobs";
    const submitted = await fetch(jobs, {
      method: "POST",
      headers,
      body: JSON.stringify({ idempotencyKey: "one", payload: {} }),
    });
    const job = (await submitted.json()) as { id: string; status: string };
    expect(job.status).toBe("queued");
    await worker.drain();
    expect(
      await (await fetch(jobs + "/" + job.id, { headers })).json(),
    ).toMatchObject({ status: "succeeded", result: { value: "guest" } });
  } finally {
    await worker.close();
    await pool.close();
    await server.close();
    store.close();
  }
});
