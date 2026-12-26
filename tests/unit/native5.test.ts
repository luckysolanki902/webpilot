import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { JobStore } from "../../src/backend/store";
import { NativePool } from "../../src/native";

const job = { url: "https://example.org/", selector: "main", account: "a" };
let folder: string;
let options: { workerPath: string; executablePath: string };
let pool: NativePool;

// A deterministic private-pipe peer. No browser, network or native build needed.
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "webpilot-wire-"));
  const peer = join(folder, "peer.cjs");
  options = { workerPath: process.execPath, executablePath: peer };
  writeFileSync(
    peer,
    `
    const emit = value => console.log(JSON.stringify(value));
    emit({ready:true,version:"5.0.0"});
    const lines = require("node:readline").createInterface({input:process.stdin});
    lines.on("line", line => {
      const t = JSON.parse(line);
      if (t.cancel) return emit({id:t.cancel,error:"CANCELLED"});
      if (t.account==="hold") return;
      if (t.account==="fail") return emit({id:t.id,error:"TIMEOUT"});
      if (t.account==="die") return process.exit(11);
      if (t.account==="malformed") return console.log("not-json");
      if (t.account==="unknown") return emit({id:0,result:{text:"other"}});
      setTimeout(()=>emit({id:t.id,result:{text:t.url,checked:t.fields.length,truncated:false,queueMs:0,processingMs:1,acquireMs:0,openMs:0,readMs:0,fillMs:0}}),t.account==="late"?40:0);
    });
  `,
  );
  pool = new NativePool(options);
});
afterEach(async () => {
  await pool.close();
  rmSync(folder, { recursive: true, force: true });
});

it("matches out-of-order receipts and isolates individual job failures", async () => {
  const late = pool.run({ ...job, account: "late" });
  const fast = pool.run({
    ...job,
    url: "HTTPS://EXAMPLE.ORG/two",
    expected: "title",
    fields: { name: "🪷" },
  });
  await expect(pool.run({ ...job, account: "fail" })).rejects.toMatchObject({
    code: "TIMEOUT",
  });
  await expect(fast).resolves.toMatchObject({
    text: "https://example.org/two",
    checked: 1,
  });
  await expect(late).resolves.toMatchObject({ text: job.url, checked: 0 });
  expect(pool.active).toBe(0);
});

it.each(["die", "malformed", "unknown"])(
  "retires a broken peer on %s without replay",
  async (account) => {
    const lost = [
      pool.run({ ...job, account: "hold" }),
      pool.run({ ...job, account }),
    ];
    await Promise.all(
      lost.map((p) => expect(p).rejects.toMatchObject({ code: "UNCONFIRMED" })),
    );
    expect(pool.active).toBe(0);
    await expect(pool.run(job)).rejects.toMatchObject({ code: "CLOSED" });
    await Promise.all([pool.close(), pool.close()]);
  },
);

it("enforces the pending limit, releases cancelled jobs and recovers", async () => {
  const controls = Array.from({ length: 128 }, () => new AbortController());
  const waiting = Promise.all(
    controls.map((c) =>
      expect(
        pool.run({ ...job, account: "hold" }, c.signal),
      ).rejects.toMatchObject({ code: "CANCELLED" }),
    ),
  );
  expect(pool.active).toBe(128);
  await expect(pool.run(job)).rejects.toMatchObject({ code: "BUSY" });
  for (const c of controls) c.abort();
  await waiting;
  await expect(pool.run(job, controls[0].signal)).rejects.toMatchObject({
    code: "CANCELLED",
  });
  await expect(pool.run(job)).resolves.toMatchObject({ text: job.url });
  expect(pool.active).toBe(0);
});

it("bounds UTF-8 payloads and rejects unsafe options without breaking the pool", async () => {
  for (const capacity of [0, 33, 1.1, NaN])
    expect(() => new NativePool({ ...options, capacity })).toThrow(/INVALID/);
  expect(() => new NativePool({ ...options, workerPath: "relative" })).toThrow(
    /INVALID/,
  );
  expect(
    () => new NativePool({ ...options, workerPath: join(folder, "absent") }),
  ).toThrow(/UNAVAILABLE/);
  for (const patch of [
    { account: "a/b" },
    { maxBytes: 65537 },
    { maxBytes: 15 },
    { timeoutMs: -1 },
    { stableMs: 5001 },
    { url: "@@" },
    { url: "file:///etc/" },
    { url: "http://a:b@example.org/" },
    { expected: "" },
    { expected: "\ud800" },
    { selector: "\udc00" },
    { fields: { a: "draft" } },
    { expected: "ok", fields: { a: "" } },
    { expected: "ok", fields: { a: "\ud800" } },
    {
      expected: "ok",
      fields: Object.fromEntries(
        Array.from({ length: 32 }, (_, i) => ["field" + i, "z".repeat(8192)]),
      ),
    },
  ])
    await expect(pool.run({ ...job, ...patch })).rejects.toMatchObject({
      code: "INVALID",
    });
  await expect(pool.run(job)).resolves.toMatchObject({ text: job.url });
});

it("transfers leases once, never extends them on read and checks deadline and owner", () => {
  let now = 5000;
  const store = new JobStore({
    key: Buffer.alloc(32, 1),
    path: ":memory:",
    now: () => now,
  });
  try {
    store.enqueue({
      tenant: "a",
      account: "demo",
      payload: {},
      idempotencyKey: "task",
    });
    const first = store.claim()!;
    const next = store.adopt(first, 100)!;
    expect(store.adopt(first)).toBeUndefined();
    for (const claim of [
      first,
      { ...next, tenant: "b" },
      { ...next, id: "other" },
      { ...next, account: "any" },
    ])
      expect(store.owns(claim)).toBe(false);
    now += 99;
    expect(store.owns(next)).toBe(true);
    now++;
    expect(store.owns(next)).toBe(false);
    expect(store.adopt(next)).toBeUndefined();
    const fresh = store.claim()!;
    expect(store.markAttempt(fresh)).toBe(true);
    expect(store.adopt(fresh)).toBeUndefined();
    store.revoke("a", "demo");
    expect(store.owns(fresh)).toBe(false);
    expect(store.get("a", fresh.id)?.status).toBe("outcome_unknown");
  } finally {
    store.close();
  }
});
