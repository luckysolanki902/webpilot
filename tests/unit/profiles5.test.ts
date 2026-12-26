import { EventEmitter } from "node:events";
import { chromium, type BrowserContext, type Browser } from "playwright";
import { afterEach, expect, it, vi } from "vitest";
import { ProfilePool, type ProfileState } from "../../src/backend/profiles";

const origins = ["https://accounts.example"];
const state: ProfileState = {
  cookies: [
    {
      name: "account",
      value: "demo",
      domain: "accounts.example",
      path: "/",
      sameSite: "Lax",
      expires: -1,
      httpOnly: true,
      secure: true,
    },
  ],
  origins: [],
};
const request = { origins, state, binding: "tenant_subject" };
const verify = async () => true;
const poolList: ProfilePool[] = [];
afterEach(async () => {
  await Promise.all(poolList.splice(0).map((p) => p.close()));
  vi.restoreAllMocks();
});

function fake(
  capacity = 2,
  preparedConcurrency?: number,
  compactForms?: boolean,
) {
  const captures: ReturnType<typeof context>[] = [];
  function context(initial: ProfileState = { cookies: [], origins: [] }) {
    const x = Object.assign(new EventEmitter(), {
      storageState: vi.fn(async () => initial),
      cookies: vi.fn(async () => initial.cookies),
      close: vi.fn(async () => {}),
      isClosed: vi.fn(() => false),
    });
    return x;
  }
  const browser = Object.assign(new EventEmitter(), {
    newContext: vi.fn(
      async ({ storageState }: { storageState: ProfileState }) => {
        const c = context(storageState);
        captures.push(c);
        return c;
      },
    ),
    close: vi.fn(async () => {}),
  });
  const launch = vi
    .spyOn(chromium, "launch")
    .mockResolvedValue(browser as unknown as Browser);
  const pool = new ProfilePool({ capacity, preparedConcurrency, compactForms });
  poolList.push(pool);
  return { pool, captures, browser, launch };
}

it.each([
  { state: undefined },
  { state: "snapshot.json" },
  { origins: ["https://wrong.example"] },
  { binding: "" },
  { binding: "u/1" },
  { binding: "x".repeat(129) },
  { ttlMs: 0 },
  { ttlMs: NaN },
  { ttlMs: 1.5 },
  { ttlMs: 60001 },
  { indexedDB: 1 },
])("rejects invalid preparations before allocating %o", async (patch) => {
  const { pool, launch } = fake();
  await expect(
    pool.prime({ ...request, ...patch } as never),
  ).rejects.toMatchObject({ code: "INVALID" });
  expect(launch).not.toHaveBeenCalled();
  expect(pool.prepared).toBe(0);
});
it("never mixes provider identities and local reserves", async () => {
  const provider = { acquire: vi.fn() };
  const pool = new ProfilePool({ provider });
  poolList.push(pool);
  await expect(pool.prime(request)).rejects.toMatchObject({ code: "INVALID" });
  await expect(
    pool.run({ origins, binding: "x", profileRef: "x", verify }, verify),
  ).rejects.toMatchObject({ code: "INVALID" });
  expect(provider.acquire).not.toHaveBeenCalled();
});

it("consumes one reservation once after checking state, admission and live identity", async () => {
  const { pool, captures, browser } = fake(1);
  const control = new AbortController();
  expect(
    await pool.prime({ ...request, signal: control.signal }),
  ).toBeGreaterThanOrEqual(0);
  expect([pool.prepared, pool.active, pool.mounted]).toEqual([1, 0, 1]);
  await expect(
    pool.prime({ ...request, binding: "someone_else" }),
  ).rejects.toMatchObject({ code: "BUSY" });
  const admit = vi.fn(async () => {
    expect(pool.prepared).toBe(0);
  });
  const auth = vi.fn(async () => {
    control.abort(); // old idle lifecycle must not close a checked-out page
    expect(captures[0].close).not.toHaveBeenCalled();
    expect(captures[0].cookies).toHaveBeenCalledTimes(2);
    return true;
  });
  const work = vi.fn(async () => 12);
  const result = await pool.run(
    { ...request, verify: auth, beforeAcquire: admit },
    work,
  );
  expect(auth.mock.invocationCallOrder[0]).toBeGreaterThan(
    admit.mock.invocationCallOrder[0],
  );
  expect(work.mock.invocationCallOrder[0]).toBeGreaterThan(
    auth.mock.invocationCallOrder[0],
  );
  expect(result).toMatchObject({ value: 12, timings: { primed: true } });
  expect(browser.newContext).toHaveBeenCalledTimes(1);
  expect(captures[0].close).toHaveBeenCalledTimes(1);
  const next = await pool.run({ ...request, verify }, work);
  expect(next.timings.primed).toBeUndefined();
  expect(browser.newContext).toHaveBeenCalledTimes(2);
  expect([pool.prepared, pool.active, pool.mounted]).toEqual([0, 0, 0]);
});

it.each([
  ["another account", { binding: "other" }],
  ["changed origin scope", { origins: [...origins, "https://other.example"] }],
  ["changed IDB mode", { indexedDB: true }],
  [
    "changed checkpoint",
    { state: { cookies: [], origins: [] } as ProfileState },
  ],
  ["no checkpoint", { state: undefined }],
] as const)("discards before checkout with %s", async (_, patch) => {
  const { pool, captures } = fake(1);
  await pool.prime(request);
  let received: BrowserContext | undefined;
  const result = await pool.run(
    {
      ...request,
      ...patch,
      verify: async (_, ctx) => {
        received = ctx;
        expect(captures[0].close).toHaveBeenCalledOnce();
        return true;
      },
    },
    verify,
  );
  expect(result.timings.primed).toBeUndefined();
  expect(received).toBe(captures[1]);
  expect(pool.prepared).toBe(0);
});

it("clones caller state before awaits and refuses cookies lost in the idle interval", async () => {
  const { pool, captures } = fake();
  const copy = structuredClone(request);
  const preflight = pool.prime(copy);
  copy.state.cookies[0].value = "changed";
  copy.origins[0] = "https://other.example";
  await preflight;
  expect(await captures[0].cookies()).toEqual(state.cookies);
  captures[0].cookies.mockResolvedValueOnce([]);
  const run = await pool.run({ ...request, verify }, verify);
  expect(run.timings.primed).toBeUndefined();
  expect(captures[0].close).toHaveBeenCalledOnce();
  expect(captures[1].close).toHaveBeenCalledOnce();
});

it("cancels both pending and idle reservations without retaining slots", async () => {
  const { pool, captures } = fake();
  const c = new AbortController();
  const busy = pool.prime({ ...request, signal: c.signal });
  const blocked = expect(pool.prime(request)).rejects.toMatchObject({
    code: "BUSY",
  });
  const denied = expect(
    pool.run({ ...request, verify }, verify),
  ).rejects.toMatchObject({
    code: "BUSY",
  });
  c.abort();
  await Promise.all([
    blocked,
    denied,
    expect(busy).rejects.toMatchObject({ code: "CANCELLED" }),
  ]);
  const idle = new AbortController();
  await pool.prime({ ...request, signal: idle.signal });
  idle.abort();
  expect(pool.prepared).toBe(0);
  await vi.waitFor(() => expect(pool.active).toBe(0));
  expect(captures.at(-1)!.close).toHaveBeenCalledOnce();
  expect(pool.mounted).toBe(0);
});

it("expires by deadline while queued at the beforeAcquire hook", async () => {
  const { pool, captures } = fake(1);
  await pool.prime({ ...request, ttlMs: 2 });
  const result = await pool.run(
    {
      ...request,
      verify,
      beforeAcquire: async () => {
        await new Promise((r) => setTimeout(r, 10));
      },
    },
    verify,
  );
  expect(result.timings.primed).toBeUndefined();
  expect(captures).toHaveLength(2);
  expect(pool.mounted).toBe(0);
});

it("disposes reservations on timeout and closes remaining reserves on shutdown", async () => {
  const { pool, captures, browser } = fake();
  await pool.prime({ ...request, ttlMs: 5 });
  await vi.waitFor(() =>
    expect([pool.active, pool.prepared, pool.mounted]).toEqual([0, 0, 0]),
  );
  await pool.prime(request);
  await expect(pool.prime(request)).rejects.toMatchObject({ code: "BUSY" });
  await pool.close();
  await expect(pool.prime(request)).rejects.toMatchObject({ code: "CLOSED" });
  expect(captures.every((c) => c.close.mock.calls.length === 1)).toBe(true);
  expect(browser.close).toHaveBeenCalledOnce();
  expect(pool.mounted).toBe(0);
});

it("aborting a reserved job before admission immediately relinquishes the context", async () => {
  const { pool, captures } = fake();
  await pool.prime(request);
  const control = new AbortController();
  const denied = vi.fn(verify);
  await expect(
    pool.run(
      {
        ...request,
        signal: control.signal,
        verify: denied,
        beforeAcquire: async () => control.abort(),
      },
      verify,
    ),
  ).rejects.toMatchObject({ code: "CANCELLED" });
  expect(denied).not.toHaveBeenCalled();
  expect(captures[0].close).toHaveBeenCalledOnce();
  expect(pool.mounted).toBe(0);
});
it("aborting inside creation does not leave an idle checkpoint", async () => {
  const { pool, browser, captures } = fake();
  const control = new AbortController();
  const existing = browser.newContext.getMockImplementation()!;
  browser.newContext.mockImplementationOnce(async (opts) => {
    const created = await existing(opts);
    control.abort();
    return created;
  });
  await expect(
    pool.prime({ ...request, signal: control.signal }),
  ).rejects.toMatchObject({ code: "CANCELLED" });
  expect(captures[0].close).toHaveBeenCalledOnce();
  expect([pool.active, pool.prepared, pool.mounted]).toEqual([0, 0, 0]);
});

it("a failed reserved-context teardown retires the browser", async () => {
  const { pool, captures, browser } = fake(1);
  await pool.prime(request);
  captures[0].close.mockRejectedValueOnce(Error("private"));
  await expect(
    pool.run({ ...request, binding: "other", verify }, verify),
  ).rejects.toMatchObject({ code: "UNCONFIRMED" });
  expect(browser.close).toHaveBeenCalledOnce();
  expect(pool.mounted).toBe(0);
});

it.each([0, -1, 2.5, 5, NaN])(
  "rejects out-of-range prepared concurrency %s",
  (preparedConcurrency) => {
    expect(() => new ProfilePool({ preparedConcurrency })).toThrow(
      "Invalid profile configuration",
    );
  },
);

it("charges the queue for staggered activation, survives cancellation and releases after verifier failure", async () => {
  const { pool, captures } = fake(3, 1);
  const b = { ...request, binding: "b" };
  const c = { ...request, binding: "c" };
  await Promise.all([pool.prime(request), pool.prime(b), pool.prime(c)]);
  let release!: () => void;
  const blocked = new Promise<void>((r) => {
    release = r;
  });
  let entered!: () => void;
  const ready = new Promise<void>((r) => {
    entered = r;
  });
  const failed = pool.run(
    {
      ...request,
      verify: async () => {
        entered();
        await blocked;
        return false;
      },
    },
    verify,
  );
  await ready;
  const control = new AbortController();
  const admission = vi.fn(async () => {});
  const cancelled = pool.run(
    { ...b, signal: control.signal, verify, beforeAcquire: admission },
    verify,
  );
  const last = pool.run({ ...c, verify, beforeAcquire: admission }, verify);
  control.abort();
  await expect(cancelled).rejects.toMatchObject({ code: "CANCELLED" });
  await new Promise((r) => setTimeout(r, 20));
  expect(admission).not.toHaveBeenCalled();
  expect(pool.prepared).toBe(0);
  release();
  await expect(failed).rejects.toMatchObject({ code: "UNCONFIRMED" });
  const out = await last;
  expect(out.timings.queueMs).toBeGreaterThan(10);
  expect(out.timings.primed).toBe(true);
  expect(admission).toHaveBeenCalledOnce();
  expect(captures.every((c) => c.close.mock.calls.length === 1)).toBe(true);
  expect([pool.active, pool.mounted, pool.mounting]).toEqual([0, 0, 0]);
});

it("cleanup after a rejected prime leaves space for a later caller", async () => {
  const { pool, browser } = fake(1);
  browser.newContext.mockRejectedValueOnce(Error("private"));
  await expect(pool.prime(request)).rejects.toThrow(
    "Could not restore browser profile",
  );
  expect([pool.active, pool.mounted, pool.prepared]).toEqual([0, 0, 0]);
  await pool.prime(request);
  expect(pool.prepared).toBe(1);
});

it("a reserved context that closed is replaced and checked before work", async () => {
  const { pool, captures } = fake(1);
  await pool.prime(request);
  captures[0].isClosed.mockReturnValue(true);
  const result = await pool.run({ ...request, verify }, verify);
  expect(result.timings.primed).toBeUndefined();
  expect(captures).toHaveLength(2);
  expect([pool.active, pool.mounted, pool.prepared]).toEqual([0, 0, 0]);
});

it("compact forms reject incompatible options and keep Chromium sandboxed", async () => {
  expect(() => new ProfilePool({ compactForms: "yes" as never })).toThrow(
    "Invalid profile configuration",
  );
  expect(
    () =>
      new ProfilePool({ compactForms: true, provider: { acquire: vi.fn() } }),
  ).toThrow("Invalid profile configuration");
  const { pool, browser, launch } = fake(3, undefined, true);
  await expect(pool.prime(request)).rejects.toMatchObject({ code: "INVALID" });
  await pool.run({ origins, verify }, verify);
  expect(launch).toHaveBeenCalledWith(
    expect.objectContaining({ chromiumSandbox: true }),
  );
  expect(browser.newContext).toHaveBeenCalledWith(
    expect.objectContaining({ viewport: { width: 800, height: 600 } }),
  );
});

it("compact forms limit the entire context lifetime and time every queued job", async () => {
  const { pool, captures } = fake(5, undefined, true);
  const stop = new AbortController();
  let release!: () => void;
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  let started = 0;
  const block = async () => {
    started++;
    await barrier;
    return true;
  };
  const first = pool.run({ origins, verify: block }, verify);
  const second = pool.run({ origins, verify: block }, verify);
  await vi.waitFor(() => expect(started).toBe(2));
  const enter = vi.fn(async () => {});
  const third = pool.run(
    { origins, verify, beforeAcquire: enter, signal: stop.signal },
    verify,
  );
  const options = {
    origins: [...origins],
    state,
    verify,
    beforeAcquire: enter,
  };
  const final = pool.run(options, verify);
  options.origins[0] = "https://untrusted.invalid";
  options.beforeAcquire = vi.fn(async () => {
    throw Error("mutated");
  });
  stop.abort();
  await expect(third).rejects.toMatchObject({ code: "CANCELLED" });
  await new Promise((r) => setTimeout(r, 20));
  expect(enter).not.toHaveBeenCalled();
  expect(pool.mounted).toBe(2);
  expect(captures).toHaveLength(2);
  release();
  const out = await Promise.all([first, second, final]);
  expect(out[2].timings.queueMs).toBeGreaterThan(10);
  expect(enter).toHaveBeenCalledOnce();
  expect(captures).toHaveLength(3);
  expect(captures.every((c) => c.close.mock.calls.length === 1)).toBe(true);
  expect(pool.mounted).toBe(0);
});
