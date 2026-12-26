import { expect, test, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Scheduler } from "../../src/backend/scheduler";
import { capacityFor, containerResources } from "../../src/backend/capacity";
import { compactView } from "../../src/backend/view";
import { BrowserPool, type Webpilot } from "../../src/sdk";

test.each([0, -1, 1.5, NaN, 257, Infinity])(
  "reject invalid width %s",
  (capacity) => {
    expect(() => new Scheduler({ capacity })).toThrow();
  },
);
test.each([-1, 3, NaN, 0.5])("reject invalid warm pages %s", (warmPages) => {
  expect(() => new BrowserPool({ capacity: 2, warmPages })).toThrow();
});
test("reject invalid initial width and accounting mode", () => {
  expect(() => new Scheduler({ capacity: 1, startConcurrency: 2 })).toThrow();
  expect(
    () => new BrowserPool({ tokenAccounting: "silent" as never }),
  ).toThrow();
});
test("a hot account goes to the back after its turn", async () => {
  const q = new Scheduler({ capacity: 1 });
  const order: string[] = [];
  await Promise.all(
    ["a", "a", "a", "b", "b", "c"].map((account) =>
      q.run(account, async () => {
        order.push(account);
      }),
    ),
  );
  expect(order).toEqual(["a", "b", "c", "a", "b", "a"]);
  expect(q.active + q.pending).toBe(0);
});
test("no same-account overlap under pressure and errors release slots", async () => {
  const q = new Scheduler({ capacity: 8 });
  const live = new Set<string>();
  let peak = 0;
  const results = await Promise.allSettled(
    Array.from({ length: 500 }, (_, i) =>
      q.run(String(i % 15), async () => {
        const a = String(i % 15);
        if (live.has(a)) throw Error("overlap");
        live.add(a);
        peak = Math.max(peak, live.size);
        await Promise.resolve();
        live.delete(a);
        if (i % 7 === 0) throw Error("synthetic");
      }),
    ),
  );
  expect(peak).toBe(8);
  const fails = results.filter((r) => r.status === "rejected");
  expect(fails).toHaveLength(72);
  expect(fails.every((f) => f.reason.message === "synthetic")).toBe(true);
});
test("queue caps, aborts, expiry, pausing and shutdown", async () => {
  const q = new Scheduler({ capacity: 2, maxPending: 2 });
  q.resize(0);
  const work = vi.fn(async () => 42);
  const ctrl = new AbortController();
  const cancelled = q.run("one", work, { signal: ctrl.signal });
  const timed = q.run("two", work, { waitMs: 10 });
  await expect(q.run("three", work)).rejects.toMatchObject({ code: "BUSY" });
  ctrl.abort();
  await expect(cancelled).rejects.toMatchObject({ code: "CANCELLED" });
  await expect(timed).rejects.toMatchObject({ code: "BUSY" });
  expect(work).not.toHaveBeenCalled();
  const next = q.run("one", work);
  expect(() => q.resize(3)).toThrow();
  q.resize(1);
  await expect(next).resolves.toBe(42);
  q.resize(0);
  const queued = q.run("four", work);
  q.close();
  await expect(queued).rejects.toMatchObject({ code: "CLOSED" });
  await expect(q.run("abc", work)).rejects.toMatchObject({ code: "CLOSED" });
  expect(q.pending).toBe(0);
});
test("first batch ramps after its timer even if one site is slow", async () => {
  const q = new Scheduler({ capacity: 4, startConcurrency: 1, rampMs: 10 });
  let release!: () => void;
  const a = q.run(
    "a",
    () =>
      new Promise<void>((r) => {
        release = r;
      }),
  );
  const b = q.run("b", async () => "done");
  expect(q.active).toBe(1);
  await expect(b).resolves.toBe("done");
  release();
  await a;
});
test("bounded and targeted output fails if required content drops out", async () => {
  const pilot = (text: string) =>
    ({ extract: async () => ({ text }) }) as unknown as Webpilot;
  const args = { selector: "main", maxTokens: 16 };
  const small = await compactView(pilot("Tiny"), args);
  expect(small.truncated).toBe(false);
  expect(small.tokens).toBeGreaterThan(0);
  const big = "界".repeat(400) + " needle";
  const capped = await compactView(pilot(big), args);
  expect(capped.truncated).toBe(true);
  expect(capped.tokens).toBeLessThanOrEqual(16);
  await expect(
    compactView(pilot(big), { ...args, required: ["needle"] }),
  ).rejects.toMatchObject({ code: "UNCONFIRMED" });
  await expect(compactView(pilot(""), args)).rejects.toThrow();
  await expect(
    compactView(pilot(""), { ...args, maxTokens: 15 }),
  ).rejects.toMatchObject({ code: "INVALID" });
});
const budget = {
  reserveBytes: 100,
  bytesPerSlot: 200,
  reserveTasks: 20,
  tasksPerSlot: 30,
  slotsPerCpu: 2,
};
test("capacity can drop to zero, respects memory, threads, fractional CPU and excludes active reservations", () => {
  const r = { memoryFree: 1800, tasksFree: 1000, cpus: 2 };
  expect(capacityFor(r, budget)).toBe(4);
  expect(capacityFor({ ...r, memoryFree: 290 }, budget)).toBe(0);
  expect(capacityFor({ ...r, memoryFree: 290 }, budget, 2)).toBe(2);
  expect(capacityFor({ ...r, tasksFree: 81 }, budget)).toBe(2);
  expect(capacityFor({ ...r, cpus: 0.5 }, budget)).toBe(1);
  expect(() => capacityFor(r, { ...budget, bytesPerSlot: 0 })).toThrow();
});
test("read cgroup v2 quotas, unlimited controllers and invalid inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "wp-resource-"));
  const set = (k: string, v: string) => writeFileSync(join(dir, k), v);
  try {
    expect(() => containerResources(dir)).toThrow();
    set("memory.max", "2000");
    set("memory.current", "1300");
    set("pids.max", "max");
    set("pids.current", "83");
    set("cpu.max", "50000 100000");
    expect(containerResources(dir)).toEqual({
      memoryFree: 700,
      tasksFree: Infinity,
      cpus: 0.5,
    });
    set("cpu.max", "max 100000");
    set("pids.current", "wrong");
    expect(() => containerResources(dir)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["max 0", "100 200 extra", "foo 1", "", "5.1 2", "0 12"])(
  "malformed CPU controller pauses admission %s",
  (setting) => {
    const dir = mkdtempSync(join(tmpdir(), "wp-malformed-"));
    try {
      writeFileSync(join(dir, "cpu.max"), setting);
      expect(() => containerResources(dir)).toThrow(/controller/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
