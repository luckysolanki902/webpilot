import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JobStore, type Enqueue } from "../../src/backend/store.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
function setup(maxPending?: number) {
  let clock = 1000;
  const dir = mkdtempSync(join(tmpdir(), "wp-queue-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "queue.db"),
    key = randomBytes(32);
  const open = () => {
    const s = new JobStore({ path, key, maxPending, now: () => clock });
    cleanup.push(() => s.close());
    return s;
  };
  return {
    store: open(),
    dir,
    path,
    key,
    open,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}
function job(k: string, account = "personal", tenant = "blue"): Enqueue {
  return {
    tenant,
    account,
    idempotencyKey: k,
    payload: { fields: ["SYNTHETIC_PERSON"], ref: 17 },
  };
}
const snapshot = {
  cookies: [{ name: "fake", value: "EXAMPLE_SESSION_123" }],
  origins: [{ origin: "https://example.org", localStorage: [] }],
};
function connect(store: JobStore) {
  store.enqueue(job("seed"));
  expect(store.complete(store.claim()!, { ok: true }, snapshot)).toBe(true);
}

describe("durable job storage", () => {
  it("restores encrypted checkpoints across reopen and keeps results and secrets out of SQLite files", () => {
    const { store, path, dir, open } = setup();
    const seeded = store.enqueue(job("EXAMPLE_IDEMPOTENCY"));
    expect(Object.keys(seeded).sort()).toEqual([
      "account",
      "createdAt",
      "deadline",
      "id",
      "status",
      "tenant",
    ]);
    expect(
      store.complete(store.claim()!, { receipt: "EXAMPLE_RECEIPT" }, snapshot),
    ).toBe(true);
    store.enqueue(job("followup"));
    expect(store.fail(store.claim()!, "EXAMPLE_PRIVATE_FAILURE")).toBe(true);
    const unread = store.enqueue(job("pending"));
    const checkFiles = () => {
      for (const file of readdirSync(dir)) {
        const data = readFileSync(join(dir, file));
        for (const secret of [
          "EXAMPLE_SESSION_123",
          "SYNTHETIC_PERSON",
          "EXAMPLE_RECEIPT",
          "EXAMPLE_IDEMPOTENCY",
          "EXAMPLE_PRIVATE_FAILURE",
        ])
          expect(data.includes(secret)).toBe(false);
      }
    };
    checkFiles();
    if (process.platform !== "win32")
      expect(statSync(path).mode & 0o777).toBe(0o600);
    store.close();
    checkFiles();
    expect(() => openWrong(path)).toThrow("authentication");
    const saved = open();
    expect(saved.get("blue", seeded.id)).toMatchObject({
      result: { receipt: "EXAMPLE_RECEIPT" },
      status: "succeeded",
    });
    expect(saved.enqueue(job("followup")).code).toBe("EXAMPLE_PRIVATE_FAILURE");
    const claim = saved.claim()!;
    expect(claim).toMatchObject({
      id: unread.id,
      state: snapshot,
      payload: job("pending").payload,
    });
    expect(saved.get("blue", unread.id)).not.toHaveProperty("payload");
    expect(saved.get("blue", unread.id)).not.toHaveProperty("lease");
    expect(saved.get("green", unread.id)).toBeUndefined();
    expect(saved.cancel("green", unread.id)).toBe(false);
    expect(saved.complete({ ...claim, account: "other" }, null, snapshot)).toBe(
      false,
    );
    expect(saved.complete(claim, null, null)).toBe(true);
    saved.enqueue(job("again"));
    expect(saved.claim()!.state).toBeUndefined();
  });
  it("rejects a wrong key size, shared files, URI paths, invalid capacity and invalid clocks", () => {
    const { store, path, key } = setup();
    store.close();
    if (process.platform !== "win32") {
      chmodSync(path, 0o644);
      expect(() => openWrong(path)).toThrow("private database file");
    }
    expect(
      () => new JobStore({ path: ":memory:", key: randomBytes(31) }),
    ).toThrow();
    expect(() => new JobStore({ path: "file:other", key })).toThrow();
    expect(
      () => new JobStore({ path: ":memory:", key, now: () => NaN }),
    ).toThrow();
    expect(
      () => new JobStore({ path: ":memory:", key, maxPending: 0 }),
    ).toThrow();
    expect(() => store.counts()).toThrow("Closed");
    store.close();
  });
  it("keeps profiles, idempotency and reads scoped by tenant and account", () => {
    const { store } = setup();
    connect(store);
    const second = store.enqueue(job("seed", "personal", "green"));
    const third = store.enqueue(job("other", "work"));
    const active = store.claim(5000, "green")!;
    expect(active.id).toBe(second.id);
    expect(active.state).toBeUndefined();
    expect(store.claim(5000, "green")).toBeUndefined();
    expect(store.counts("blue")).toMatchObject({ running: 0, ready: 1 });
    expect(store.claim()).toMatchObject({ id: third.id });
    store.enqueue(job("useOriginal"));
    expect(store.claim()!.state).toEqual(snapshot);
  });
  it("deduplicates re-ordered JSON across workers even at the queue cap, detects conflicting reuse", () => {
    const { store, open } = setup(1);
    const worker = open();
    const request = job("one");
    const queued = store.enqueue(request);
    expect(
      worker.enqueue({
        ...request,
        payload: { ref: 17, fields: ["SYNTHETIC_PERSON"] },
        deadlineMs: 10,
      }),
    ).toEqual(queued);
    expect(() => worker.enqueue({ ...request, payload: { ref: 18 } })).toThrow(
      "Idempotency conflict",
    );
    expect(() => worker.enqueue({ ...request, account: "second" })).toThrow(
      "Idempotency conflict",
    );
    expect(() => worker.enqueue(job("two"))).toThrow("queue full");
    const claim = store.claim()!;
    expect(() => worker.enqueue(job("two"))).toThrow("queue full");
    expect(store.complete(claim, { id: 4 })).toBe(true);
    expect(worker.enqueue(request)).toMatchObject({
      status: "succeeded",
      id: queued.id,
      result: { id: 4 },
    });
    expect(worker.enqueue(job("two")).status).toBe("queued");
  });
  it.each(["", "  ", "x".repeat(257), "\0", "\ud800", "💡".repeat(65)])(
    "rejects invalid request identifiers %#",
    (bad) => {
      const { store } = setup();
      for (const prop of ["tenant", "account", "idempotencyKey"])
        expect(() => store.enqueue({ ...job("ok"), [prop]: bad })).toThrow(
          "identifier",
        );
      expect(store.counts().queued).toBe(0);
    },
  );
  it("rejects oversized or invalid data without mutating the live checkpoint", () => {
    const { store } = setup();
    connect(store);
    for (const payload of [
      undefined,
      NaN,
      1n,
      new Map(),
      () => {},
      "🧪".repeat(270_000),
    ]) {
      expect(() => store.enqueue({ ...job("new"), payload })).toThrow();
    }
    store.enqueue(job("new"));
    const current = store.claim()!;
    expect(() =>
      store.complete(current, null, { x: "a".repeat(8 << 20) }),
    ).toThrow("size");
    expect(() => store.complete(current, "a".repeat(1 << 20))).toThrow("size");
    expect(() => store.fail(current, "x".repeat(65))).toThrow();
    expect(store.complete(current, true)).toBe(true);
    store.enqueue(job("verify"));
    expect(store.claim()!.state).toEqual(snapshot);
  });
  it.each([0, -1, 1.1, NaN, Infinity, 604_800_001])(
    "rejects invalid time bounds %s",
    (value) => {
      const { store } = setup();
      expect(() =>
        store.enqueue({ ...job("id"), deadlineMs: value }),
      ).toThrow();
      expect(() => store.claim(value)).toThrow();
      expect(() => store.prune(-1)).toThrow();
    },
  );
});
function openWrong(path: string) {
  return new JobStore({ path, key: randomBytes(32) });
}

describe("fenced work and scheduling", () => {
  it("rotates tenants and accounts across two connections, keeps FIFO for each account", () => {
    const { store, open, advance } = setup();
    const other = open();
    const a = store.enqueue(job("a"));
    const b = store.enqueue(job("b"));
    const c = store.enqueue(job("c", "work"));
    advance(10);
    const d = store.enqueue(job("d", "personal", "green"));
    const first = other.claim()!;
    expect(first.id).toBe(a.id);
    expect(store.complete(first, 1)).toBe(true);
    const second = store.claim()!;
    expect(second.id).toBe(d.id);
    expect(other.complete(second, 2)).toBe(true);
    expect(other.claim()?.id).toBe(c.id);
    expect(store.claim()?.id).toBe(b.id);
    expect(store.claim()).toBeUndefined();
  });
  it("claims once across workers and reports separate ready and blocked ages", () => {
    const { store, open, advance } = setup();
    const other = open();
    store.enqueue(job("active"));
    store.enqueue(job("blocked"));
    expect(store.claim()).toBeDefined();
    expect(other.claim()).toBeUndefined();
    advance(15);
    store.enqueue(job("available", "second"));
    store.enqueue(job("also blocked", "second"));
    advance(2);
    expect(other.counts()).toEqual({
      running: 1,
      queued: 3,
      ready: 1,
      oldestQueuedMs: 17,
      oldestReadyMs: 2,
      quarantined: 0,
    });
    expect(other.claim()?.account).toBe("second");
    expect(store.counts()).toMatchObject({
      ready: 0,
      oldestReadyMs: 0,
      running: 2,
    });
  });
  it("does not allow a stream of queued jobs for the same account to overtake other accounts", () => {
    const { store } = setup();
    const users = Array.from({ length: 32 }, (_, n) => "user-" + n);
    for (const account of users)
      for (let i = 0; i < 5; i++)
        store.enqueue(job(account + "-" + i, account));
    for (let i = 0; i < 5; i++) {
      const wave = users.map(() => store.claim()!);
      expect(wave.map((x) => x.account)).toEqual(users);
      expect(store.claim()).toBeUndefined();
      for (const c of wave) expect(store.complete(c, true)).toBe(true);
    }
    expect(store.counts()).toMatchObject({ queued: 0, running: 0 });
  });
  it("reclaims a crashed worker's unmarked job, rejects stale writes and honors renewals", () => {
    const { store, advance, open } = setup();
    connect(store);
    store.enqueue(job("check"));
    const old = store.claim(50)!;
    advance(49);
    expect(store.renew(old, 50)).toBe(true);
    store.close();
    const worker = open();
    advance(1);
    expect(worker.claim()).toBeUndefined();
    advance(49);
    const current = worker.claim()!;
    expect(current.id).toBe(old.id);
    expect(current.lease).not.toBe(old.lease);
    expect(worker.renew(old)).toBe(false);
    expect(worker.markAttempt(old)).toBe(false);
    expect(worker.fail(old, "STALE")).toBe(false);
    expect(worker.complete(old, true, { stale: true })).toBe(false);
    expect(current.state).toEqual(snapshot);
    expect(worker.markAttempt(current)).toBe(true);
    expect(worker.markAttempt(current)).toBe(false);
    expect(worker.complete(current, 42)).toBe(true);
    expect(worker.cancel("blue", current.id)).toBe(false);
    expect(worker.get("blue", current.id)).toMatchObject({
      status: "succeeded",
      result: 42,
    });
  });
  it("never renews beyond the original deadline, including queued jobs", () => {
    const { store, advance } = setup(2);
    const running = store.enqueue({ ...job("now"), deadlineMs: 10 });
    const waiting = store.enqueue({ ...job("later"), deadlineMs: 10 });
    const c = store.claim()!;
    advance(9);
    expect(store.renew(c)).toBe(true);
    advance(1);
    expect(store.complete(c, true)).toBe(false);
    for (const j of [running, waiting])
      expect(store.get(j.tenant, j.id)?.status).toBe("expired");
    expect(store.enqueue(job("next")).status).toBe("queued");
  });
  it("revocation cancels queued and running work and clears only the target checkpoint", () => {
    const { store, open } = setup();
    const worker = open();
    connect(store);
    store.enqueue(job("next"));
    const pending = store.enqueue(job("Pending"));
    const c = worker.claim(10_000, "blue")!;
    const unrelated = store.enqueue(job("new", "work"));
    store.revoke("blue", c.account);
    expect(worker.renew(c)).toBe(false);
    expect(worker.complete(c, true, snapshot)).toBe(false);
    expect(store.get(c.tenant, c.id)?.status).toBe("cancelled");
    expect(store.get(pending.tenant, pending.id)?.status).toBe("cancelled");
    expect(store.claim()?.id).toBe(unrelated.id);
    store.enqueue(job("reconnect", c.account));
    expect(worker.claim()!.state).toBeUndefined();
  });
  it.each(["crash", "deadline", "revoke", "cancel", "fail"])(
    "quarantines uncertain outcomes on %s until explicit reconciliation",
    (reason) => {
      const { store, advance, open } = setup();
      connect(store);
      const worker = open();
      store.enqueue({ ...job("write"), deadlineMs: 100 });
      const c = store.claim(50)!;
      expect(store.markAttempt(c)).toBe(true);
      if (reason === "fail") expect(worker.fail(c, "NETWORK")).toBe(true);
      if (reason === "cancel") expect(worker.cancel(c.tenant, c.id)).toBe(true);
      if (reason === "revoke") worker.revoke(c.tenant, c.account);
      if (reason === "crash") advance(50);
      if (reason === "deadline") advance(100);
      expect(worker.get(c.tenant, c.id)?.status).toBe("outcome_unknown");
      expect(store.complete(c, 1)).toBe(false);
      const next = store.enqueue(job("other"));
      expect(worker.claim()).toBeUndefined();
      expect(worker.counts()).toMatchObject({
        quarantined: 1,
        ready: 0,
        queued: 1,
      });
      expect(worker.resolve("green", c.id)).toBe(false);
      expect(worker.prune(2000)).toBe(1);
      expect(worker.get(c.tenant, c.id)?.status).toBe("outcome_unknown");
      expect(store.resolve(c.tenant, c.id)).toBe(true);
      expect(store.resolve(c.tenant, c.id)).toBe(false);
      expect(worker.get(c.tenant, c.id)?.resolvedAt).toBeDefined();
      const fresh = worker.claim()!;
      expect(fresh.id).toBe(next.id);
      expect(fresh.state).toBeUndefined();
      expect(store.prune(2000)).toBe(1);
      expect(store.counts()).toMatchObject({ quarantined: 0, running: 1 });
    },
  );
});
