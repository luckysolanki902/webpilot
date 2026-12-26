import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, test, vi, expect } from "vitest";
import type { BrowserContext } from "playwright";
import {
  BrowserWorker,
  ProfilePool,
  JobStore,
  compactReceipt,
  type WorkerOptions,
  type Execution,
} from "../../src/backend/index";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});
function harness(overrides: Partial<WorkerOptions<string>> = {}) {
  const store = new JobStore({ path: ":memory:", key: randomBytes(32) });
  const starts: number[] = [];
  const pool = new ProfilePool({
    capacity: 3,
    restoreConcurrency: 2,
    provider: {
      async acquire() {
        starts.push(performance.now());
        const context = Object.assign(new EventEmitter(), {
          isClosed: () => false,
          close: async () => {},
        });
        return {
          context: context as unknown as BrowserContext,
          release: async () => {},
        };
      },
    },
  });
  const worker = new BrowserWorker<string>({
    store,
    pool,
    profile: (job) => ({
      origins: ["https://example.org"],
      profileRef: job.account,
      verify: async () => true,
    }),
    plan: async (job) => job.account,
    execute: async (_, plan) => plan,
    ...overrides,
  });
  cleanup.push(async () => {
    await worker.close();
    await pool.close();
    store.close();
  });
  const submit = (i = 0, deadlineMs = 30000) =>
    worker.enqueue({
      tenant: "app",
      account: "owner" + i,
      idempotencyKey: "job" + i,
      payload: { i },
      deadlineMs,
    });
  const read = (id: string) => store.get("app", id)!;
  return { worker, pool, store, submit, read, starts };
}
test("planner runs outside browser slots and is denied credential state", async () => {
  const samples = vi.fn();
  const { worker, pool, read, submit, starts } = harness({
    plan: async (job) => {
      expect(job).not.toHaveProperty("state");
      expect(pool.active).toBe(0);
      await sleep(20);
      return job.account;
    },
    onTiming: samples,
  });
  const job = submit();
  await worker.drain();
  expect(samples).toHaveBeenCalledTimes(1);
  expect(starts).toHaveLength(1);
  expect(read(job.id)).toMatchObject({
    status: "succeeded",
    result: { value: "owner0" },
  });
  expect(samples.mock.calls[0][0].planningMs).toBeGreaterThan(10);
});
test("remote starts observe a rolling limit even if planning bursts", async () => {
  const { worker, submit, starts } = harness({
    rate: { starts: 1, windowMs: 30 },
  });
  for (let i = 0; i < 4; i++) submit(i);
  await worker.drain();
  expect(starts.length).toBe(4);
  expect(starts[3] - starts[0]).toBeGreaterThanOrEqual(86);
});
test("capacity probe errors pause admission and are observable", async () => {
  let available = false;
  const onError = vi.fn();
  const { worker, read, submit, starts } = harness({
    capacity: () => {
      if (!available) throw Error();
      return 1;
    },
    onError,
  });
  const job = submit();
  worker.start(10);
  await sleep(25);
  expect(starts).toHaveLength(0);
  expect(onError).toHaveBeenCalledWith("CAPACITY");
  available = true;
  await worker.drain();
  expect(read(job.id).status).toBe("succeeded");
});
test("cancellation of blocked planning and queue timeout do not open Chromium", async () => {
  const { worker, submit, read, starts } = harness({
    plan: () => new Promise(() => {}),
  });
  const a = submit(),
    b = submit(1, 50);
  worker.start(10);
  await sleep(10);
  expect(worker.cancel("other", a.id)).toBe(false);
  expect(worker.cancel("app", a.id)).toBe(true);
  await worker.drain();
  expect(read(a.id).status).toBe("cancelled");
  expect(read(b.id).status).toBe("expired");
  expect(starts).toHaveLength(0);
});
test("revocation aborts current user callbacks and cancels pending work", async () => {
  let entered!: () => void;
  const ready = new Promise<void>((r) => (entered = r));
  const { worker, submit, read } = harness({
    execute: async () => {
      entered();
      return new Promise(() => {});
    },
  });
  const job = submit();
  worker.start();
  await ready;
  worker.revoke("app", "owner0");
  await worker.drain();
  expect(read(job.id).status).toBe("cancelled");
});
test("authorize commit is mandatory, even with a valid browser", async () => {
  const send = vi.fn(async () => 1);
  const { worker, submit, read } = harness({
    execute: async (_, __, job) => job.commit(send),
  });
  const job = submit();
  await worker.drain();
  expect(send).not.toHaveBeenCalled();
  expect(read(job.id)).toMatchObject({ status: "failed", code: "INVALID" });
});
test("a swallowed missing receipt still quarantines the account and blocks replay", async () => {
  const send = vi.fn(async () => {
    throw Error("sensitive downstream failure");
  });
  const { worker, submit, read, store } = harness({
    authorizeCommit: async () => true,
    execute: async (_, __, job) => {
      try {
        await job.commit(send);
      } catch {}
      return "incorrect";
    },
  });
  const job = submit();
  await worker.drain();
  expect(read(job.id).status).toBe("outcome_unknown");
  expect(JSON.stringify(read(job.id))).not.toContain("sensitive");
  expect(store.counts().quarantined).toBe(1);
  expect(submit().id).toBe(job.id);
  await worker.drain();
  expect(send).toHaveBeenCalledTimes(1);
});
test("a job can commit once, and retained callbacks lose authority", async () => {
  let saved!: Execution;
  const send = vi.fn(async () => "ok");
  const { worker, submit, read } = harness({
    authorizeCommit: async () => true,
    execute: async (_, __, job) => {
      saved = job;
      const receipt = await job.commit(send);
      await expect(job.commit(send)).rejects.toThrow();
      return receipt;
    },
  });
  const job = submit();
  await worker.drain();
  expect(read(job.id).status).toBe("succeeded");
  await expect(saved.commit(send)).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
test("requireState prevents silent anonymous fallback", async () => {
  const { worker, submit, read, starts } = harness({
    profile: () => ({
      origins: ["https://example.org"],
      verify: async () => true,
      requireState: true,
    }),
  });
  const job = submit();
  await worker.drain();
  expect(read(job.id)).toMatchObject({ status: "failed", code: "UNCONFIRMED" });
  expect(starts).toHaveLength(0);
});
test("error responses omit callback text and telemetry exceptions cannot revoke success", async () => {
  const { worker, submit, read } = harness({
    execute: async (_, p) => {
      if (p === "owner1") throw Error("a private fact");
      return p;
    },
    onTiming: () => {
      throw Error();
    },
  });
  const a = submit(),
    b = submit(1);
  await worker.drain();
  expect(read(a.id).status).toBe("succeeded");
  expect(read(b.id).code).toBe("FAILED");
  expect(JSON.stringify(read(b.id))).not.toContain("private");
});
test("long plan survives lease renewal and a second worker cannot steal it", async () => {
  const { worker, submit, read, store } = harness({
    leaseMs: 450,
    plan: async () => {
      await sleep(700);
      return "ready";
    },
  });
  const j = submit();
  worker.start(100);
  await sleep(540);
  expect(store.claim()).toBeUndefined();
  await worker.drain();
  expect(read(j.id).status).toBe("succeeded");
});
test.each([
  "",
  "{}",
  "null",
  '{"total":1,"attempted":1,"completed":1,"fields":["skipped"],"path":"cdp"}',
])("compact receipts keep uncertain writes out of the success path", (text) => {
  expect(() => compactReceipt({ status: "verified", text })).toThrow();
});
test("a complete receipt preserves counts and path", () => {
  const text = JSON.stringify({
    total: 2,
    completed: 2,
    attempted: 2,
    fields: ["checked", "checked"],
    path: "cdp",
  });
  expect(compactReceipt({ status: "verified", text })).toBe(
    "2/2 checked (cdp)",
  );
  expect(() => compactReceipt({ status: "ok", text })).toThrow();
});

test("remote jobs reject local checkpoints without losing them", async () => {
  const { worker, store, submit, starts, read } = harness();
  const enrollment = {
    tenant: "app",
    account: "owner0",
    payload: {},
    idempotencyKey: "enroll",
  };
  store.enqueue(enrollment);
  const saved = { cookies: [], origins: [] };
  expect(store.complete(store.claim()!, {}, saved)).toBe(true);
  const job = submit();
  await worker.drain();
  expect(read(job.id)).toMatchObject({ status: "failed", code: "INVALID" });
  expect(starts).toHaveLength(0);
  store.enqueue({ ...enrollment, idempotencyKey: "next" });
  expect(store.claim()?.state).toEqual(saved);
});
test("remote identity cannot rely on requireState", async () => {
  const { worker, read, submit, starts } = harness({
    profile: () => ({
      origins: ["https://example.org"],
      verify: async () => true,
      profileRef: "a",
      requireState: true,
    }),
  });
  const job = submit();
  await worker.drain();
  expect(read(job.id)).toMatchObject({ status: "failed", code: "INVALID" });
  expect(starts).toHaveLength(0);
});
test("a rate-limited job counts unserved wait as queue time even on expiry", async () => {
  const onTiming = vi.fn();
  const { worker, submit, starts } = harness({
    rate: { starts: 1, windowMs: 2000 },
    onTiming,
  });
  submit();
  await worker.drain();
  submit(1, 90);
  await worker.drain();
  expect(starts).toHaveLength(1);
  const timing = onTiming.mock.calls[1][0];
  expect(timing.queueMs).toBeGreaterThan(50);
  expect(timing.processingMs).toBeLessThan(10);
});

test("direct store admissions wake a started worker before the next poll", async () => {
  const { worker, store, read } = harness();
  const listener = vi.fn(() => {
    throw Error("observer failure");
  });
  const off = store.onEnqueue(listener);
  worker.start(60000);
  const admit = (id: string) =>
    store.enqueue({
      tenant: "app",
      account: id,
      payload: {},
      idempotencyKey: id,
    });
  const a = admit("a"),
    b = admit("b");
  await vi.waitFor(() =>
    expect([read(a.id).status, read(b.id).status]).toEqual([
      "succeeded",
      "succeeded",
    ]),
  );
  expect(listener).toHaveBeenCalledTimes(1);
  admit("a");
  await Promise.resolve();
  expect(listener).toHaveBeenCalledTimes(1);
  off();
  await worker.close();
  const c = admit("c");
  await Promise.resolve();
  expect(read(c.id).status).toBe("queued");
  expect(listener).toHaveBeenCalledTimes(1);
});

test("early timer wakeup rechecks the persisted deadline before aborting", async () => {
  vi.useFakeTimers();
  try {
    const start = Date.now();
    const { worker, submit, read, starts } = harness({
      plan: () => new Promise(() => {}),
    });
    const job = submit(1, 50);
    const done = worker.drain();
    await vi.advanceTimersByTimeAsync(0);
    // Leave the timer monotonic but move the wall clock back by 1 ms.
    vi.setSystemTime(start - 1);
    await vi.advanceTimersByTimeAsync(50);
    expect(read(job.id).status).toBe("running");
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(read(job.id).status).toBe("expired");
    expect(starts).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});
