import { EventEmitter } from "node:events";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterEach, expect, it, vi } from "vitest";
import {
  ProfilePool,
  browserbaseProvider,
  type ProfileOptions,
  type ProfileState,
} from "../../src/backend/profiles";

afterEach(() => vi.restoreAllMocks());
const origins = ["https://app.example"];
const verify = async () => true;
const request = { origins, verify };
const state: ProfileState = {
  origins: [
    { origin: origins[0], localStorage: [{ name: "id", value: "user-1" }] },
  ],
  cookies: [],
};

function fakeContext() {
  const emitter = new EventEmitter();
  const close = vi.fn(async () => {
    emitter.emit("close");
  });
  const storageState = vi.fn(async () => state);
  return {
    context: Object.assign(emitter, {
      isClosed: () => false,
      close,
      storageState,
    }) as unknown as BrowserContext,
    close,
    storageState,
  };
}

function deferred() {
  let finish!: () => void;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

it.each<ProfileOptions>([
  { capacity: 0 },
  { capacity: 33 },
  { capacity: NaN },
  { restoreConcurrency: 0 },
  { restoreConcurrency: 1.5 },
  { capacity: 1, restoreConcurrency: 2 },
  { timeout: 0 },
  { timeout: 60001 },
  { synchronousFormOrigins: ["*"] },
  { provider: {} as never },
])("rejects invalid options %o", (opts) => {
  expect(() => new ProfilePool(opts)).toThrow(/Invalid profile/);
});

it("rejects malformed or foreign snapshots, virtual credentials, paths and missing verifiers before launch", async () => {
  const launch = vi.spyOn(chromium, "launch");
  const pool = new ProfilePool();
  for (const options of [
    { origins: [] },
    { origins: ["file:///"] },
    { origins: ["https://*.example"] },
    { origins: ["bare-host"] },
    { origins: ["https://app.example/"] },
    { origins: ["http://user@host"] },
    { state: "auth.json" },
    { state: { credentials: [], ...state } },
    { state: { ...state, origins: [{ ...state.origins[0], opfs: [] }] } },
    { state: { ...state, origins: [{ ...state.origins[0], indexedDB: [] }] } },
    {
      state: {
        ...state,
        origins: [{ origin: "https://other.example", localStorage: [] }],
      },
    },
    { state: { ...state, cookies: [{ domain: ".example" }] } },
    { state: { ...state, cookies: [{ domain: "app.example.invalid" }] } },
    { profileRef: "id" },
    { verify: undefined },
    { indexedDB: "true" },
  ]) {
    await expect(
      pool.run({ ...request, ...options } as never, verify),
    ).rejects.toMatchObject({ code: "INVALID" });
  }
  await expect(
    pool.run({ ...request, signal: AbortSignal.abort() }, verify),
  ).rejects.toMatchObject({ code: "CANCELLED" });
  expect(launch).not.toHaveBeenCalled();
  expect(pool.active).toBe(0);
  await pool.close();
});

it("sanitizes startup failures, resets a failed launch and retries only before the verification request", async () => {
  const missing = fakeContext(),
    healthy = fakeContext();
  missing.storageState.mockResolvedValue({ cookies: [], origins: [] });
  const browser = Object.assign(new EventEmitter(), {
    close: vi.fn(async () => {}),
    newContext: vi
      .fn()
      .mockResolvedValueOnce(missing.context)
      .mockResolvedValueOnce(healthy.context),
  });
  const launch = vi
    .spyOn(chromium, "launch")
    .mockRejectedValueOnce(Error("private"))
    .mockResolvedValueOnce(browser as unknown as Browser);
  const pool = new ProfilePool({ sandbox: true });
  const probe = vi.fn(verify),
    work = vi.fn(async () => 7);
  try {
    await expect(pool.run(request, work)).rejects.toThrow(
      "Could not restore browser profile",
    );
    const run = pool.run(
      { ...request, state: structuredClone(state), verify: probe },
      work,
    );
    const result = await run;
    expect(result.timings.rebuilds).toBe(1);
    expect(result.state).toEqual(state);
    expect(result.value).toBe(7);
    expect(probe).toHaveBeenCalledOnce();
    expect(work).toHaveBeenCalledOnce();
    expect(missing.close).toHaveBeenCalledOnce();
    expect(healthy.close).toHaveBeenCalledOnce();
    expect(launch).toHaveBeenCalledWith(
      expect.objectContaining({ chromiumSandbox: true }),
    );
  } finally {
    await pool.close();
  }
  expect(browser.close).toHaveBeenCalledOnce();
});

it("does not race a second writer, retries no callbacks and never exports provider state", async () => {
  const ctx = fakeContext();
  const hold = deferred();
  const release = vi.fn(async () => hold.promise);
  const provider = {
    acquire: vi.fn(async () => ({ context: ctx.context, release })),
  };
  const pool = new ProfilePool({ provider });
  const opts = { ...request, profileRef: "customer-1" };
  expect(pool.capacity).toBe(4);
  for (const invalid of [
    { ...opts, state },
    { ...request },
    { ...opts, profileRef: "ws://host" },
    { ...opts, profileRef: "../owner" },
  ]) {
    await expect(pool.run(invalid, verify)).rejects.toMatchObject({
      code: "INVALID",
    });
  }
  const first = pool.run(opts, async () => 37);
  await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
  await expect(pool.run(opts, verify)).rejects.toMatchObject({ code: "BUSY" });
  expect(pool.active).toBe(1);
  hold.finish();
  await expect(first).resolves.toMatchObject({
    value: 37,
    state: { cookies: [], origins: [] },
  });
  expect(provider.acquire).toHaveBeenCalledWith(
    "customer-1",
    expect.any(AbortSignal),
  );
  expect(ctx.storageState).not.toHaveBeenCalled();
  expect(pool.active).toBe(0);
  await pool.close();
});

it("drains acquisitions racing with close and removes aborted restore waiters", async () => {
  const hold = deferred(),
    opened = deferred();
  const ctx = fakeContext();
  const release = vi.fn(async () => {});
  const acquire = vi.fn(async () => {
    opened.finish();
    await hold.promise;
    return { context: ctx.context, release };
  });
  const pool = new ProfilePool({
    provider: { acquire },
    capacity: 2,
    restoreConcurrency: 1,
  });
  const work = vi.fn(async () => 0);
  const ctrl = new AbortController();
  const first = pool.run({ ...request, profileRef: "first" }, work);
  await opened.promise;
  const second = pool.run(
    { ...request, profileRef: "second", signal: ctrl.signal },
    work,
  );
  await expect(
    pool.run({ ...request, profileRef: "third" }, work),
  ).rejects.toMatchObject({ code: "BUSY" });
  ctrl.abort();
  await expect(second).rejects.toMatchObject({ code: "CANCELLED" });
  const closed = pool.close();
  expect(pool.close()).toBe(closed);
  await expect(
    pool.run({ ...request, profileRef: "fourth" }, work),
  ).rejects.toMatchObject({ code: "CLOSED" });
  hold.finish();
  await expect(first).rejects.toMatchObject({ code: "CANCELLED" });
  await closed;
  expect(pool.active).toBe(0);
  expect(work).not.toHaveBeenCalled();
  expect(acquire).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(ctx.close).toHaveBeenCalledOnce();
});

it("cancels a pending verifier on disconnect and prevents job execution", async () => {
  const ctx = fakeContext();
  const release = vi.fn(async () => {});
  const pool = new ProfilePool({
    provider: { acquire: async () => ({ context: ctx.context, release }) },
  });
  const work = vi.fn(async () => 7);
  try {
    await expect(
      pool.run(
        {
          ...request,
          profileRef: "a",
          verify: async (_app, context, signal) => {
            await context.close();
            expect(signal.aborted).toBe(true);
            return true;
          },
        },
        work,
      ),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(work).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  } finally {
    await pool.close();
  }
});

function remote() {
  const resolveContext = vi.fn(async () => "context-1");
  const onCreated = vi.fn(async () => {});
  const awaitSync = vi.fn(async () => {});
  const sessions = {
    create: vi.fn(async () => ({
      id: "session-1",
      connectUrl: "wss://connect.browserbase.com/?session=private",
    })),
    update: vi.fn(async () => {}),
  };
  const provider = browserbaseProvider({
    resolveContext,
    onCreated,
    awaitSync,
    sessions,
  });
  return { provider, resolveContext, onCreated, awaitSync, sessions };
}

it("persists provider ownership, disables capture and explicitly releases exactly once through the sync barrier", async () => {
  const bb = remote(),
    mock = fakeContext();
  const close = vi.fn(async () => {});
  const connect = vi.spyOn(chromium, "connectOverCDP").mockResolvedValue({
    contexts: () => [mock.context],
    close,
  } as unknown as Browser);
  const lease = await bb.provider.acquire(
    "customer-1",
    new AbortController().signal,
  );
  expect(lease.context).toBe(mock.context);
  expect(bb.resolveContext).toHaveBeenCalledWith("customer-1");
  expect(bb.sessions.create).toHaveBeenCalledWith({
    keepAlive: true,
    timeout: 300,
    browserSettings: {
      context: { id: "context-1", persist: true },
      recordSession: false,
      logSession: false,
      solveCaptchas: false,
    },
  });
  expect(bb.onCreated).toHaveBeenCalledWith("session-1", "customer-1");
  expect(bb.onCreated.mock.invocationCallOrder[0]).toBeLessThan(
    connect.mock.invocationCallOrder[0],
  );
  await Promise.all([lease.release(), lease.release()]);
  expect(close).toHaveBeenCalledOnce();
  expect(bb.sessions.update).toHaveBeenCalledOnce();
  expect(bb.sessions.update).toHaveBeenCalledWith("session-1", {
    status: "REQUEST_RELEASE",
  });
  expect(bb.awaitSync).toHaveBeenCalledWith("session-1", "customer-1");
  expect(bb.awaitSync.mock.invocationCallOrder[0]).toBeGreaterThan(
    bb.sessions.update.mock.invocationCallOrder[0],
  );
});

it.each([
  "https://connect.browserbase.com",
  "wss://example.org",
  "wss://connect.browserbase.com.example.org",
  "wss://user@connect.browserbase.com",
  "wss://connect.browserbase.com:8443",
])("never attaches to a non-provider endpoint %s", async (connectUrl) => {
  const bb = remote();
  bb.sessions.create.mockResolvedValue({ id: "session-1", connectUrl });
  const connect = vi.spyOn(chromium, "connectOverCDP");
  const pool = new ProfilePool({ provider: bb.provider });
  try {
    await expect(
      pool.run({ ...request, profileRef: "id" }, verify),
    ).rejects.toThrow("Provider attachment failed");
    expect(connect).not.toHaveBeenCalled();
    expect(bb.sessions.update).toHaveBeenCalledOnce();
  } finally {
    await pool.close();
  }
});

it("fails closed on provider checkpoint errors, releasing even when attachment cannot start", async () => {
  const bb = remote();
  bb.onCreated.mockRejectedValueOnce(Error("private"));
  bb.sessions.update.mockRejectedValueOnce(Error("secret"));
  const pool = new ProfilePool({ provider: bb.provider });
  try {
    await expect(
      pool.run({ ...request, profileRef: "id" }, verify),
    ).rejects.toThrow("Provider release unconfirmed");
    expect(bb.sessions.update).toHaveBeenCalledOnce();
    expect(bb.awaitSync).not.toHaveBeenCalled();
  } finally {
    await pool.close();
  }
});

it("drains an acquisition that returns after the deadline and fences the profile", async () => {
  const hold = deferred();
  const late = fakeContext();
  const release = vi.fn(async () => {});
  const acquire = vi.fn(async () => {
    await hold.promise;
    return { context: late.context, release };
  });
  const pool = new ProfilePool({ timeout: 20, provider: { acquire } });
  const opts = { ...request, profileRef: "one" };
  try {
    await expect(pool.run(opts, verify)).rejects.toMatchObject({
      code: "UNCONFIRMED",
    });
    hold.finish();
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(late.close).toHaveBeenCalledOnce();
    await expect(pool.run(opts, verify)).rejects.toThrow(
      "requires reconciliation",
    );
    expect(acquire).toHaveBeenCalledOnce();
  } finally {
    await pool.close();
  }
});

it("requests release and prevents reuse when remote context close never acknowledges", async () => {
  const hold = deferred(),
    ctx = fakeContext();
  ctx.close.mockImplementationOnce(async () => hold.promise);
  const release = vi.fn(async () => {});
  const pool = new ProfilePool({
    cleanupTimeoutMs: 20,
    provider: { acquire: async () => ({ context: ctx.context, release }) },
  });
  const opts = { ...request, profileRef: "one" };
  try {
    await expect(pool.run(opts, verify)).rejects.toThrow(
      "Profile cleanup failed",
    );
    await expect(pool.run(opts, verify)).rejects.toMatchObject({
      code: "UNCONFIRMED",
    });
    expect(release).toHaveBeenCalledOnce();
  } finally {
    hold.finish();
    await pool.close();
  }
  expect(release).toHaveBeenCalledOnce();
});

it("releases a queued restore after a previous mount fails", async () => {
  const acquire = vi
    .fn()
    .mockRejectedValueOnce(Error("private"))
    .mockResolvedValueOnce({
      context: fakeContext().context,
      release: async () => {},
    });
  const pool = new ProfilePool({
    restoreConcurrency: 1,
    provider: { acquire },
  });
  try {
    const [first, second] = await Promise.allSettled(
      ["a", "b"].map((profileRef) =>
        pool.run({ ...request, profileRef }, verify),
      ),
    );
    expect(first).toMatchObject({
      status: "rejected",
      reason: { code: "FAILED" },
    });
    expect(second).toMatchObject({
      status: "fulfilled",
      value: { value: true },
    });
    expect(pool.active).toBe(0);
  } finally {
    await pool.close();
  }
});

it("reports queued, launching, mounted and releasing work separately", async () => {
  const permit = deferred(),
    mount = deferred(),
    done = deferred();
  const permitted = deferred(),
    launching = deferred(),
    releasing = deferred();
  const beforeAcquire = vi.fn(async () => {
    permitted.finish();
    await permit.promise;
  });
  const release = vi.fn(async () => {
    releasing.finish();
    await done.promise;
  });
  const acquire = vi.fn(async () => {
    launching.finish();
    await mount.promise;
    return { context: fakeContext().context, release };
  });
  const pool = new ProfilePool({ provider: { acquire } });
  const task = pool.run(
    { ...request, beforeAcquire, profileRef: "first" },
    async () => 42,
  );
  await permitted.promise;
  expect([pool.active, pool.mounting, pool.mounted]).toEqual([1, 0, 0]);
  expect(acquire).not.toHaveBeenCalled();
  permit.finish();
  await launching.promise;
  expect([pool.active, pool.mounting, pool.mounted]).toEqual([1, 1, 0]);
  mount.finish();
  await releasing.promise;
  expect([pool.active, pool.mounting, pool.mounted]).toEqual([1, 0, 1]);
  done.finish();
  const result = await task;
  expect(result.value).toBe(42);
  expect(result.timings.queueMs).toBeGreaterThan(0);
  expect([pool.active, pool.mounting, pool.mounted]).toEqual([0, 0, 0]);
  await pool.close();
});

it("aborts a stalled admission hook without starting a browser or reserving a slot", async () => {
  const acquire = vi.fn();
  const pool = new ProfilePool({ provider: { acquire } });
  const admitted = deferred();
  const task = pool.run(
    {
      ...request,
      profileRef: "first",
      beforeAcquire: async () => {
        admitted.finish();
        await new Promise<void>(() => {});
      },
    },
    verify,
  );
  await admitted.promise;
  const rejected = expect(task).rejects.toMatchObject({ code: "CANCELLED" });
  await pool.close();
  await rejected;
  expect(acquire).not.toHaveBeenCalled();
  expect([pool.active, pool.mounting, pool.mounted]).toEqual([0, 0, 0]);
});
