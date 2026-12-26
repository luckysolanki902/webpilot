import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JobStore } from "../../src/backend/store";
import { serveJobs } from "../../src/backend/api";

const token = "x".repeat(32);
const fixed = { token, tenant: "t", account: "u1" };
const peers = [
  { token: "b".repeat(32), tenant: "t", account: "u2" },
  { token: "c".repeat(32), tenant: "second", account: "u1" },
];
let store: JobStore, api: Awaited<ReturnType<typeof serveJobs>>;
beforeEach(async () => {
  store = new JobStore({
    path: ":memory:",
    key: randomBytes(32),
    maxPending: 3,
  });
  api = await serveJobs({
    port: 0,
    store,
    tenants: [
      fixed,
      ...peers,
      {
        tenant: "admin",
        token: "d".repeat(32),
        account: (payload) => {
          if (payload !== "approved") throw Error("sensitive service details");
          return "trusted";
        },
      },
    ],
  });
});
afterEach(async () => {
  await api?.close();
  store.close();
});
const payload = { idempotencyKey: "job:1", payload: { note: "private-input" } };
const headers = (key: string) => ({
  "content-type": "application/json",
  authorization: "Bearer " + key,
});
const enqueue = (input: unknown = payload, key = token) =>
  fetch(api.url + "/jobs", {
    method: "POST",
    headers: headers(key),
    body: JSON.stringify(input),
  });
const lookup = (id: string, method = "GET", key = token) =>
  fetch(api.url + "/jobs/" + id, { headers: headers(key), method });
describe("local durable API", () => {
  it("persists jobs on disconnect, deduplicates concurrent admissions and returns a minimal receipt", async () => {
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => enqueue()),
    );
    const bodies = await Promise.all(
      responses.map(async (r) => {
        expect(r.status).toBe(202);
        expect(r.headers.get("cache-control")).toBe("no-store");
        return r.json();
      }),
    );
    const first = bodies[0];
    expect(Object.keys(first).sort()).toEqual([
      "createdAt",
      "deadline",
      "id",
      "status",
    ]);
    expect(bodies.every((x) => x.id === first.id)).toBe(true);
    expect(store.counts().queued).toBe(1);
    expect((await enqueue({ ...payload, payload: "different" })).status).toBe(
      409,
    );
    const c = store.claim()!;
    expect(c).toMatchObject({
      account: "u1",
      tenant: "t",
      payload: payload.payload,
    });
    expect(await (await lookup(first.id)).json()).toEqual({
      ...first,
      status: "running",
      startedAt: c.startedAt,
    });
    store.complete(c, { receipt: 23 }, { cookies: ["private-cookie"] });
    const completed = await (await lookup(first.id)).json();
    expect(completed).toMatchObject({
      id: c.id,
      status: "succeeded",
      result: { receipt: 23 },
    });
    expect(JSON.stringify(completed)).not.toContain("private");
    expect(await (await lookup(first.id, "DELETE")).json()).toEqual(completed);
    expect(await (await enqueue()).json()).toEqual(completed);
  });
  it("denies cross-account and cross-tenant reads and cancellation", async () => {
    const job = await (await enqueue()).json();
    for (const peer of peers) {
      for (const method of ["GET", "DELETE"]) {
        expect((await lookup(job.id, method, peer.token)).status).toBe(404);
      }
    }
    expect(store.counts().queued).toBe(1);
    expect(await (await lookup(job.id, "DELETE")).json()).toMatchObject({
      status: "cancelled",
    });
    expect(store.claim()).toBeUndefined();
  });
  it("retains unknown outcomes on late cancellation and suppresses sensitive diagnostics", async () => {
    const job = await (await enqueue()).json();
    const c = store.claim()!;
    store.markAttempt(c);
    expect(await (await lookup(job.id, "DELETE")).json()).toMatchObject({
      status: "outcome_unknown",
    });
    expect(store.complete(c, 42)).toBe(false);
    store.resolve(c.tenant, c.id);
    const next = await (
      await enqueue({ ...payload, idempotencyKey: "second" })
    ).json();
    store.fail(store.claim()!, "SECRET_DIAGNOSTIC");
    expect(await (await lookup(next.id)).json()).toMatchObject({
      status: "failed",
      code: "FAILED",
    });
  });
  it("authenticates before parsing and rejects browser origins", async () => {
    const post = (h: Record<string, string>, body = "{") =>
      fetch(api.url + "/jobs", { method: "POST", headers: h, body });
    expect((await post({})).status).toBe(401);
    expect((await post(headers("z".repeat(32)))).status).toBe(401);
    expect((await post({ ...headers(token), origin: api.url })).status).toBe(
      401,
    );
    expect(
      (await post({ ...headers(token), "content-type": "image/png" })).status,
    ).toBe(415);
    expect((await post(headers(token))).status).toBe(400);
    expect((await post(headers(token), "x".repeat(65537))).status).toBe(413);
    expect((await lookup("nope")).status).toBe(404);
    expect(store.counts().queued).toBe(0);
  });
  it("validates opaque routing and prevents overriding the caller's account", async () => {
    for (const input of [
      null,
      {},
      { idempotencyKey: "missing" },
      { ...payload, deadlineMs: 0 },
      { ...payload, tenant: "other" },
      { ...payload, account: "other" },
      { ...payload, lease: "fake" },
    ])
      expect((await enqueue(input)).status).toBe(400);
    const denied = await enqueue(payload, "d".repeat(32));
    expect(await denied.json()).toEqual({ error: "INVALID" });
    expect(
      (await enqueue({ ...payload, payload: "approved" }, "d".repeat(32)))
        .status,
    ).toBe(202);
    expect(store.claim()).toMatchObject({
      tenant: "admin",
      account: "trusted",
    });
  });
  it("bounds output and returns backpressure instead of dropping jobs", async () => {
    const accepted = await (await enqueue()).json();
    store.complete(store.claim()!, "x".repeat((1 << 20) - 2));
    const result = await (await lookup(accepted.id)).json();
    expect(result.resultOmitted).toBe(true);
    expect(result).not.toHaveProperty("result");
    for (let i = 0; i < 3; i++)
      expect(
        (await enqueue({ ...payload, idempotencyKey: String(i) })).status,
      ).toBe(202);
    expect(
      (await enqueue({ ...payload, idempotencyKey: "overflow" })).status,
    ).toBe(429);
    expect((await lookup(accepted.id)).status).toBe(200);
  });
  it("rejects invalid server configuration and redacts storage failure", async () => {
    for (const tenants of [
      [],
      [fixed, fixed],
      [{ ...fixed, account: "" }],
      [{ ...fixed, token: "" }],
    ])
      await expect(serveJobs({ store, tenants, port: 0 })).rejects.toThrow();
    store.close();
    const response = await enqueue();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "UNCONFIRMED" });
  });
  it("supports the Python client over the loopback listener", async () => {
    const { stdout } = await promisify(execFile)("python3", [
      "-c",
      `
import sys
sys.path.insert(0,"python")
from webpilot import Webpilot
client = Webpilot("x"*32,port=${api.port})
job = client.enqueue({"field":"Ω"},idempotency_key="roundtrip", deadline_ms=15000)
assert client.get_job(job["id"]) == job
print(client.cancel_job(job["id"])["status"])
`,
    ]);
    expect(stdout.trim()).toBe("cancelled");
  });
});

it("keeps checkpoints ordered across four independent SQLite worker processes", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "webpilot-workers-"));
  const path = join(dir, "jobs.db");
  const disk = new JobStore({ path, key: Buffer.alloc(32, 9) });
  try {
    const requests = [];
    for (let sequence = 0; sequence < 8; sequence++) {
      for (let i = 0; i < 10; i++) {
        const request = disk.enqueue({
          tenant: "load",
          account: "u" + i,
          idempotencyKey: "job-" + i + "-" + sequence,
          payload: { sequence },
        });
        requests.push({ request, sequence });
      }
    }
    // Each child checks the previous checkpoint before committing its own.
    // The short pause holds an active claim across other workers' transactions.
    const program = `
      import { JobStore } from "./src/backend/store.ts";
      import { setTimeout as pause } from "node:timers/promises";
      import assert from "node:assert/strict";
      const jobs = new JobStore({path:process.argv[1],key:Buffer.alloc(32,9)});
      try {
        while (true) {
          const c = jobs.claim();
          if (!c) break;
          assert.equal(c.state?.next ?? 0, c.payload.sequence);
          if (c.state) assert.equal(c.account,c.state.owner);
          await pause(5);
          assert(jobs.complete(c,c.payload.sequence,{owner:c.account,next:c.payload.sequence+1}));
        }
      } finally {
        jobs.close();
      }
    `;
    const workers = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        promisify(execFile)(
          process.execPath,
          [
            "--experimental-strip-types",
            "--input-type=module",
            "-e",
            program,
            path,
          ],
          { timeout: 10000 },
        ),
      ),
    );
    for (const result of workers)
      if (result.status === "rejected") throw result.reason;
    expect(disk.counts()).toMatchObject({
      running: 0,
      queued: 0,
      quarantined: 0,
    });
    for (const { request, sequence } of requests)
      expect(disk.get("load", request.id)).toMatchObject({
        status: "succeeded",
        result: sequence,
      });
  } finally {
    disk.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
