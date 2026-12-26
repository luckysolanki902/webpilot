import { isDeepStrictEqual } from "node:util";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
import { blockProbe, warm } from "../core/fast.js";
import { Webpilot, WebpilotError } from "../sdk.js";

// Only fresh local contexts enter this map, never a provider or recycled account.
// Intercept all requests on the empty page. This lets Playwright read storage
// from its live origin and avoids creating another renderer for verification.
const probes = new WeakMap<BrowserContext, Page>();
async function prepareProbe(
  ctx: BrowserContext,
  origin: string,
  timeout: number,
  seed?: Seed,
) {
  const page = await ctx.newPage();
  const url = origin + "/.well-known/webpilot-local-check";
  let served = false;
  await page.route("**/*", async (route) => {
    if (route.request().url() !== url || served) return route.abort();
    served = true;
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      headers: {
        "Content-Security-Policy": "default-src 'none'",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
      body: "<!doctype html><title></title>",
    });
  });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout });
  if (!served || page.url() !== url) throw unconfirmed();
  await Promise.all([
    seed && bounded(page.evaluate(populate, seed), timeout),
    blockProbe(page, url),
    page.unrouteAll({ behavior: "wait" }),
  ]);
  probes.set(ctx, page);
}

type Seed = {
  localStorage: { name: string; value: string }[];
  indexedDB?: {
    name: string;
    version: number;
    stores: {
      name: string;
      autoIncrement: boolean;
      keyPath?: string;
      keyPathArray?: string[];
      records: { key?: IDBValidKey; value: unknown }[];
      indexes: {
        name: string;
        keyPath?: string;
        keyPathArray?: string[];
        unique: boolean;
        multiEntry: boolean;
      }[];
    }[];
  }[];
};

// Only restore ordinary Playwright records directly. Its full serializer
// handles encoded keys/values (e.g. typed arrays), and multi-origin snapshots.
function directSeed(state: ProfileState | undefined, indexedDB: boolean) {
  if (!indexedDB || state?.origins.length !== 1) return;
  const seed = state.origins[0] as Seed;
  if (
    seed.indexedDB?.some((db) =>
      db.stores.some((store) =>
        store.records.some(
          (record) =>
            !("value" in record) ||
            "valueEncoded" in record ||
            "keyEncoded" in record,
        ),
      ),
    )
  )
    return;
  return seed;
}

// Executed only on an inert, intercepted document in a brand-new context.
// Write schema and records in the same upgrade transaction. Open success
// signals that the transaction committed. Readback still uses Playwright.
async function populate(seed: Seed) {
  for (const entry of seed.localStorage)
    localStorage.setItem(entry.name, entry.value);
  await Promise.all(
    (seed.indexedDB ?? []).map(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open(db.name, db.version);
          request.onupgradeneeded = () => {
            for (const store of db.stores) {
              const target = request.result.createObjectStore(store.name, {
                keyPath: store.keyPathArray ?? store.keyPath,
                autoIncrement: store.autoIncrement,
              });
              for (const index of store.indexes)
                target.createIndex(
                  index.name,
                  index.keyPathArray ?? index.keyPath!,
                  {
                    unique: index.unique,
                    multiEntry: index.multiEntry,
                  },
                );
              for (const row of store.records) target.add(row.value, row.key);
            }
          };
          request.onsuccess = () => {
            request.result.close();
            resolve();
          };
          request.onerror = () => reject(Error("Storage restore failed"));
        }),
    ),
  );
}

/** A credential. Keep this inside trusted encrypted backend storage. */
export type ProfileState = Awaited<ReturnType<BrowserContext["storageState"]>>;
export type ProfileLease = {
  context: BrowserContext;
  /** Resolve only after the provider has ended the session and synced state. */
  release(): Promise<void>;
};
export type ProfileProvider = {
  acquire(profileRef: string, signal: AbortSignal): Promise<ProfileLease>;
};
export type ProfileOptions = {
  capacity?: number;
  restoreConcurrency?: number;
  /** Limit simultaneous use of prepared renderers. Defaults to restoreConcurrency. */
  preparedConcurrency?: number;
  /** Local HTML forms only. Limit live contexts to two, use an 800x600 viewport
   * and software compositing without WebGL. Incompatible with idle preparation. */
  compactForms?: boolean;
  sandbox?: boolean;
  timeout?: number;
  /** Maximum time to wait for teardown including remote checkpoint confirmation. */
  cleanupTimeoutMs?: number;
  executablePath?: string;
  synchronousFormOrigins?: readonly string[];
  provider?: ProfileProvider;
};
type Operation<T> = (
  app: Webpilot,
  ctx: BrowserContext,
  signal: AbortSignal,
) => Promise<T>;
export type ProfileRequest = {
  /** Storage scope. The worker must enforce its own network egress policy. */
  origins: readonly string[];
  state?: ProfileState;
  /** Opaque tenant/account key for single-use local preflight only. */
  binding?: string;
  /** Trusted server-side reference, for provider-owned state only. */
  profileRef?: string;
  indexedDB?: boolean;
  signal?: AbortSignal;
  /** Runs once after restore admission, immediately before acquiring a context. */
  beforeAcquire?: (signal: AbortSignal) => Promise<void>;
  /** Check a stable signed-in account ID before performing any sensitive work. */
  verify: Operation<boolean>;
};
export type ProfilePrime = Pick<
  ProfileRequest,
  "origins" | "indexedDB" | "signal"
> & {
  binding: string;
  state: ProfileState;
  /** Idle lifetime in milliseconds (1–60000, default 15000). */
  ttlMs?: number;
};
type Prepared = {
  binding: string;
  origins: readonly string[];
  indexedDB: boolean;
  state: ProfileState;
  lease: ProfileLease;
  deadline: number;
  stop: () => void;
};
export type ProfileTimings = {
  /** A fresh context was prepared during an explicit idle window. */
  primed?: boolean;
  queueMs: number;
  restoreMs: number;
  verifyMs: number;
  workMs: number;
  saveMs: number;
  closeMs: number;
  totalMs: number;
  rebuilds: number;
};

function emptyTimings(): ProfileTimings {
  return {
    queueMs: 0,
    restoreMs: 0,
    verifyMs: 0,
    workMs: 0,
    saveMs: 0,
    closeMs: 0,
    totalMs: 0,
    rebuilds: 0,
  };
}

const invalid = () =>
  new WebpilotError("INVALID", "Invalid profile configuration");
const cancelled = () => new WebpilotError("CANCELLED", "Profile cancelled");
const unconfirmed = () =>
  new WebpilotError("UNCONFIRMED", "Profile verification failed");
const check = (signal: AbortSignal) => {
  if (signal.aborted) throw cancelled();
};
const opaque = (s: unknown): s is string =>
  typeof s === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(s);

async function bounded<T>(task: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new WebpilotError("UNCONFIRMED", "Profile lifecycle timed out"),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function scope(origins: readonly string[]) {
  if (!Array.isArray(origins) || origins.length < 1 || origins.length > 64)
    throw invalid();
  const hosts = new Set<string>();
  for (const origin of origins) {
    let u: URL;
    try {
      u = new URL(origin);
    } catch {
      throw invalid();
    }
    if (
      !/^https?:$/.test(u.protocol) ||
      u.origin !== origin ||
      u.hostname.includes("*")
    )
      throw invalid();
    hosts.add(u.hostname);
  }
  return { hosts, origins: new Set(origins) };
}
type Origin = ProfileState["origins"][number] & { indexedDB?: unknown[] };
/** Retain only site state supported here. Exclude virtual credentials and OPFS. */
function scoped(
  state: ProfileState,
  allowed: ReturnType<typeof scope>,
  indexedDB: boolean,
): ProfileState {
  return {
    cookies: state.cookies.filter(
      (c) =>
        allowed.hosts.has(c.domain) &&
        !("url" in c) &&
        (!("partitionKey" in c) ||
          (typeof c.partitionKey === "string" &&
            allowed.origins.has(c.partitionKey))),
    ),
    origins: state.origins
      .filter((o) => allowed.origins.has(o.origin))
      .map((o: Origin) => ({
        origin: o.origin,
        localStorage: o.localStorage,
        ...(indexedDB && o.indexedDB ? { indexedDB: o.indexedDB } : {}),
      })),
  };
}

function snapshot(
  state: ProfileState,
  allowed: ReturnType<typeof scope>,
  indexedDB: boolean,
) {
  try {
    const copy = structuredClone(state);
    // Never pass a caller-supplied path, extra origins or unsupported state to Playwright.
    if (!isDeepStrictEqual(scoped(copy, allowed, indexedDB), copy))
      throw invalid();
    return copy;
  } catch {
    throw invalid();
  }
}

function matches(expected: ProfileState, actual: ProfileState) {
  const key = (c: ProfileState["cookies"][number]) =>
    JSON.stringify([
      c.domain,
      c.path,
      c.name,
      "partitionKey" in c ? c.partitionKey : null,
    ]);
  const cookies = new Map(actual.cookies.map((c) => [key(c), c.value]));
  if (!expected.cookies.every((c) => cookies.get(key(c)) === c.value))
    return false;
  const rows = new Map<string, Origin>(
    actual.origins.map((o) => [o.origin, o]),
  );
  return expected.origins.every((o: Origin) => {
    const found = rows.get(o.origin);
    const values = new Map(found?.localStorage.map((r) => [r.name, r.value]));
    return (
      o.localStorage.every((r) => values.get(r.name) === r.value) &&
      isDeepStrictEqual(o.indexedDB ?? [], found?.indexedDB ?? [])
    );
  });
}

async function restored(
  context: BrowserContext,
  state: ProfileState,
  indexedDB: boolean,
) {
  if (!state.origins.length && !state.cookies.length) return true;
  return matches(
    state,
    state.origins.length
      ? await context.storageState({ indexedDB })
      : { cookies: await context.cookies(), origins: [] },
  );
}

/** Bounded FIFO restore gate. ProfilePool bounds both waiters and running jobs. */
class RestoreGate {
  private waiters = new Set<() => void>();
  constructor(private free: number) {}
  async take(signal: AbortSignal) {
    check(signal);
    if (this.free) {
      this.free--;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const enter = () => {
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        this.waiters.delete(enter);
        reject(cancelled());
      };
      this.waiters.add(enter);
      signal.addEventListener("abort", abort, { once: true });
    });
  }
  leave() {
    const next = this.waiters.values().next().value;
    if (next) {
      this.waiters.delete(next);
      next();
    } else this.free++;
  }
}

/** Trusted SDK. Use one isolated worker per security boundary. */
export class ProfilePool {
  private readonly options: ProfileOptions;
  private readonly gate: RestoreGate;
  private readonly activation: RestoreGate;
  private readonly live?: RestoreGate;
  private readonly jobs = new Map<AbortController, Promise<unknown>>();
  private held = 0;
  private starting = 0;
  private readonly refs = new Set<string>();
  private readonly idle = new Map<string, Prepared>();
  // A timed-out provider can still autosave after a lease expires. Never
  // reuse this reference in the pool until the operator reconciles it.
  private readonly quarantined = new Set<string>();
  private browser?: Promise<Browser>;
  private closing?: Promise<void>;
  private readonly limit: number;
  constructor(options: ProfileOptions = {}) {
    this.limit = options.capacity ?? 4;
    const restores = options.restoreConcurrency ?? Math.min(this.limit, 2);
    const checkouts = options.preparedConcurrency ?? restores;
    const timeout = options.timeout ?? 10000;
    const cleanup = options.cleanupTimeoutMs ?? 15000;
    if (
      (options.compactForms !== undefined &&
        (typeof options.compactForms !== "boolean" ||
          (options.compactForms && !!options.provider))) ||
      !Number.isInteger(this.limit) ||
      this.limit < 1 ||
      this.limit > 32 ||
      !Number.isInteger(restores) ||
      restores < 1 ||
      restores > this.limit ||
      !Number.isInteger(checkouts) ||
      checkouts < 1 ||
      checkouts > this.limit ||
      !Number.isInteger(cleanup) ||
      cleanup < 1 ||
      cleanup > 120000 ||
      !Number.isInteger(timeout) ||
      timeout < 1 ||
      timeout > 60000 ||
      (options.provider !== undefined &&
        typeof options.provider?.acquire !== "function")
    )
      throw invalid();
    if (options.synchronousFormOrigins?.length)
      scope(options.synchronousFormOrigins);
    this.options = {
      ...options,
      synchronousFormOrigins: options.synchronousFormOrigins?.slice(),
      timeout,
      cleanupTimeoutMs: cleanup,
    };
    this.gate = new RestoreGate(restores);
    this.activation = new RestoreGate(checkouts);
    if (options.compactForms)
      this.live = new RestoreGate(Math.min(2, this.limit));
  }
  get active() {
    return this.jobs.size;
  }
  /** Successfully mounted contexts, including verification and cleanup. */
  get mounted() {
    return this.held;
  }
  /** Reserved launches, excluding jobs still awaiting admission. */
  get mounting() {
    return this.starting;
  }
  get capacity() {
    return this.limit;
  }

  get prepared() {
    return this.idle.size;
  }

  /** Preflight one fresh local checkpoint during idle time. No application
   * request runs here. The next matching job still verifies live identity. */
  async prime({
    binding,
    origins,
    state,
    indexedDB = false,
    ttlMs = 15000,
    signal,
  }: ProfilePrime) {
    if (this.closing) throw new WebpilotError("CLOSED", "Profile pool closed");
    if (
      this.options.provider ||
      this.live ||
      !opaque(binding) ||
      typeof indexedDB !== "boolean" ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs < 1 ||
      ttlMs > 60000
    )
      throw invalid();
    if (
      this.active + this.prepared >= this.capacity ||
      this.refs.has(binding) ||
      this.idle.has(binding)
    )
      throw new WebpilotError("BUSY", "Profile slot unavailable");
    const checkpoint = snapshot(state, scope(origins), indexedDB);
    const controller = new AbortController();
    const live = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    check(live);
    this.refs.add(binding);
    const request = {
      origins: [...origins],
      binding,
      state: checkpoint,
      indexedDB,
    };
    const start = performance.now();
    const job = this.mount(request, live, emptyTimings()).then(
      async (lease) => {
        if (live.aborted || this.closing) {
          await this.dispose(lease);
          throw cancelled();
        }
        const expire = () => {
          // Delete synchronously before release, so an expired entry can never
          // be checked out. Count its cleanup against the pool's capacity.
          this.idle.delete(binding);
          stop();
          const pending = this.dispose(lease)
            .catch(() => {})
            .finally(() => this.jobs.delete(controller));
          this.jobs.set(controller, pending);
        };
        const timer = setTimeout(expire, ttlMs);
        timer.unref();
        live.addEventListener("abort", expire, { once: true });
        const stop = () => {
          clearTimeout(timer);
          live.removeEventListener("abort", expire);
        };
        this.idle.set(binding, {
          ...request,
          lease,
          deadline: performance.now() + ttlMs,
          stop,
        });
        return performance.now() - start;
      },
    );
    this.jobs.set(controller, job);
    try {
      return await job;
    } finally {
      this.refs.delete(binding);
      if (this.jobs.get(controller) === job) this.jobs.delete(controller);
    }
  }

  private async dispose(lease: ProfileLease) {
    const local = this.browser;
    try {
      await bounded(lease.context.close(), this.options.cleanupTimeoutMs!);
    } catch {
      if (this.browser === local) this.browser = undefined;
      void local?.then((b) => b.close()).catch(() => {});
      throw new WebpilotError("UNCONFIRMED", "Profile cleanup failed");
    } finally {
      this.held--;
    }
  }

  private take(binding?: string) {
    const item =
      (binding ? this.idle.get(binding) : undefined) ??
      (this.active + this.prepared >= this.capacity
        ? this.idle.values().next().value
        : undefined);
    if (item) {
      this.idle.delete(item.binding);
      item.stop();
    }
    return item;
  }

  private launch() {
    if (!this.browser) {
      const starting = chromium.launch({
        chromiumSandbox: this.options.sandbox ?? true,
        ...(this.options.compactForms
          ? {
              args: [
                "--disable-gpu",
                "--disable-software-rasterizer",
                "--disable-gpu-compositing",
              ],
            }
          : {}),
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) =>
            [
              "PATH",
              "HOME",
              "SYSTEMROOT",
              "LANG",
              "TMP",
              "TMPDIR",
              "TEMP",
              "USERPROFILE",
              "LOCALAPPDATA",
            ].includes(key.toUpperCase()),
          ),
        ),
        executablePath: this.options.executablePath ?? process.env.WP_CHROMIUM,
        timeout: this.options.timeout,
      });
      const reset = () => {
        if (this.browser === starting) this.browser = undefined;
      };
      this.browser = starting;
      starting.then((b) => b.once("disconnected", reset), reset);
    }
    return this.browser;
  }

  private async mount(
    opts: Omit<ProfileRequest, "verify">,
    signal: AbortSignal,
    timings: ProfileTimings,
    prepared?: Prepared,
  ): Promise<ProfileLease> {
    const { state, profileRef, indexedDB = false } = opts;
    const queued = performance.now();
    let gated = false;
    let activated = false;
    let start: number | undefined;
    try {
      if (prepared) {
        // Avoid a simultaneous navigation storm when several profiles are ready.
        // Charge this wait to queue time, before the worker consumes a start.
        await this.activation.take(signal);
        activated = true;
      }
      await this.gate.take(signal);
      gated = true;
      check(signal);
      if (opts.beforeAcquire) {
        let stop!: () => void;
        const interrupted = new Promise<never>((_, reject) => {
          stop = () => reject(cancelled());
        });
        signal.addEventListener("abort", stop, { once: true });
        try {
          await Promise.race([
            interrupted,
            Promise.resolve().then(() => {
              check(signal);
              return opts.beforeAcquire!(signal);
            }),
          ]);
        } finally {
          signal.removeEventListener("abort", stop);
        }
        check(signal);
      }
      start = performance.now();
      timings.queueMs = start - queued;
      this.starting++;
      if (this.options.provider) {
        const deadline = new AbortController();
        const attempt = this.options.provider.acquire(
          profileRef!,
          AbortSignal.any([signal, deadline.signal]),
        );
        try {
          const lease = await bounded(attempt, this.options.timeout!);
          this.held++;
          return lease;
        } catch (e) {
          deadline.abort();
          if (e instanceof WebpilotError && e.code === "UNCONFIRMED") {
            this.quarantined.add(profileRef!);
            // An adapter may return a session after its acquisition deadline.
            void attempt
              .then(async (lease) => {
                try {
                  await lease.context.close();
                } finally {
                  await lease.release();
                }
              })
              .catch(() => {});
          }
          throw e;
        }
      }
      if (prepared) {
        const { lease, binding, deadline } = prepared;
        // Scope and checkpoint must match exactly. Recheck storage, including
        // expiry of cookies after preparation, before live verification.
        if (
          binding === opts.binding &&
          indexedDB === prepared.indexedDB &&
          state &&
          isDeepStrictEqual(prepared.origins, opts.origins) &&
          isDeepStrictEqual(prepared.state, state) &&
          !lease.context.isClosed() &&
          performance.now() < deadline &&
          (await restored(lease.context, state, indexedDB)) &&
          performance.now() < deadline
        ) {
          prepared = undefined;
          timings.primed = true;
          return lease;
        }
        prepared = undefined;
        await this.dispose(lease);
        check(signal);
      }
      const browser = await this.launch();
      const direct = directSeed(state, indexedDB);
      for (let attempt = 0; attempt < 2; attempt++) {
        check(signal);
        const seed = attempt === 0 ? direct : undefined;
        const context = await browser.newContext({
          storageState: seed ? { cookies: state!.cookies, origins: [] } : state,
          serviceWorkers: "block",
          acceptDownloads: false,
          viewport: this.options.compactForms
            ? { width: 800, height: 600 }
            : { width: 1440, height: 900 },
        });
        let ready = false;
        try {
          if (indexedDB && state?.origins.length === 1) {
            await prepareProbe(
              context,
              state.origins[0].origin,
              this.options.timeout!,
              seed,
            );
          }
          // Only retry creation of an empty local context. Never replay a request.
          if (state && !(await restored(context, state, indexedDB))) {
            if (attempt === 0) timings.rebuilds++;
            continue;
          }
          ready = true;
          this.held++;
          return { context, release: async () => {} };
        } finally {
          if (!ready) await context.close();
        }
      }
      throw unconfirmed();
    } catch (e) {
      check(signal);
      if (e instanceof WebpilotError) throw e;
      throw new WebpilotError("FAILED", "Could not restore browser profile");
    } finally {
      if (start !== undefined) {
        this.starting--;
        timings.restoreMs = performance.now() - start;
      }
      if (gated) this.gate.leave();
      if (activated && !timings.primed) this.activation.leave();
      if (prepared) await this.dispose(prepared.lease);
    }
  }

  async run<T>(opts: ProfileRequest, work: Operation<T>) {
    if (this.closing) throw new WebpilotError("CLOSED", "Profile pool closed");
    if (this.active >= this.capacity)
      throw new WebpilotError("BUSY", "Profile pool full");
    const start = performance.now();
    const allowed = scope(opts.origins);
    const { profileRef, binding, verify, indexedDB = false } = opts;
    if (
      (binding !== undefined && (this.options.provider || !opaque(binding))) ||
      typeof verify !== "function" ||
      (opts.beforeAcquire !== undefined &&
        typeof opts.beforeAcquire !== "function") ||
      typeof work !== "function" ||
      typeof indexedDB !== "boolean" ||
      (this.options.provider
        ? !opaque(profileRef) || opts.state !== undefined
        : profileRef !== undefined)
    )
      throw invalid();
    if (profileRef && this.quarantined.has(profileRef))
      throw new WebpilotError(
        "UNCONFIRMED",
        "Provider cleanup requires reconciliation",
      );
    const reference = profileRef ?? binding;
    if (reference && this.refs.has(reference))
      throw new WebpilotError("BUSY", "Profile already active");
    const state =
      opts.state === undefined
        ? undefined
        : snapshot(opts.state, allowed, indexedDB);
    const controller = new AbortController();
    const signal = opts.signal
      ? AbortSignal.any([controller.signal, opts.signal])
      : controller.signal;
    check(signal);
    if (reference) this.refs.add(reference);
    const request = {
      ...opts,
      origins: [...opts.origins],
      verify,
      indexedDB,
      profileRef,
      binding,
      state,
    };
    const execute = () => this.execute(request, work, allowed, signal, start);
    // Admit all arrivals up to capacity, but hold a renderer permit through
    // account verification, work, checkpoint and close. No warm idle pages.
    const live = this.live;
    const job = live
      ? live.take(signal).then(async () => {
          try {
            check(signal);
            return await execute();
          } finally {
            live.leave();
          }
        })
      : execute();
    this.jobs.set(controller, job);
    try {
      return await job;
    } finally {
      if (reference) this.refs.delete(reference);
      this.jobs.delete(controller);
    }
  }

  private async execute<T>(
    opts: ProfileRequest,
    work: Operation<T>,
    allowed: ReturnType<typeof scope>,
    signal: AbortSignal,
    start: number,
  ) {
    const timings = emptyTimings();
    const admission = this.live ? performance.now() - start : 0;
    const lease = await this.mount(
      opts,
      signal,
      timings,
      this.take(opts.binding),
    );
    timings.queueMs += admission;
    const ctx = lease.context;
    const local = this.browser;
    let released: Promise<void> | undefined;
    const release = () =>
      (released ??= Promise.resolve().then(() => lease.release()));
    const app = Webpilot.attach(
      ctx,
      release,
      this.options.timeout,
      "upper-bound",
      probes.get(ctx),
    );
    const disconnected = new AbortController();
    signal = AbortSignal.any([signal, disconnected.signal]);
    const onClose = () => disconnected.abort();
    let stop!: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      stop = () => reject(cancelled());
    });
    try {
      check(signal);
      const sites = this.options.synchronousFormOrigins;
      ctx.on("page", (p) => warm(p, sites, this.capacity > 1));
      const probe = probes.get(ctx);
      if (probe) warm(probe, sites, this.capacity > 1);
      if (ctx.isClosed()) throw cancelled();
      ctx.once("close", onClose);
      signal.addEventListener("abort", stop, { once: true });
      const verify = performance.now();
      const ok = await Promise.race([
        interrupted,
        Promise.resolve().then(() => {
          check(signal);
          return opts.verify(app, ctx, signal);
        }),
      ]);
      timings.verifyMs = performance.now() - verify;
      check(signal);
      if (ok !== true) throw unconfirmed();
      const working = performance.now();
      const value = await Promise.race([
        interrupted,
        Promise.resolve().then(() => {
          check(signal);
          return work(app, ctx, signal);
        }),
      ]);
      timings.workMs = performance.now() - working;
      check(signal);
      const saving = performance.now();
      const state = this.options.provider
        ? { cookies: [], origins: [] }
        : scoped(
            await Promise.race([
              interrupted,
              ctx.storageState({ indexedDB: opts.indexedDB }),
            ]),
            allowed,
            opts.indexedDB ?? false,
          );
      timings.saveMs = performance.now() - saving;
      return { value, state, timings };
    } finally {
      signal.removeEventListener("abort", stop);
      ctx.off("close", onClose);
      const closing = performance.now();
      try {
        await bounded(app.close(), this.options.cleanupTimeoutMs!);
      } catch {
        // If closing the context stalled, still signal the provider once.
        void release().catch(() => {});
        if (opts.profileRef) this.quarantined.add(opts.profileRef);
        else {
          if (this.browser === local) this.browser = undefined;
          void local?.then((b) => b.close()).catch(() => {});
        }
        throw new WebpilotError("UNCONFIRMED", "Profile cleanup failed");
      } finally {
        if (timings.primed) this.activation.leave();
        this.held--;
      }
      timings.closeMs = performance.now() - closing;
      timings.totalMs = performance.now() - start;
      check(signal);
    }
  }

  close() {
    return (this.closing ??= Promise.resolve().then(async () => {
      const jobs = [...this.jobs];
      const idle = [...this.idle.values()];
      this.idle.clear();
      for (const item of idle) item.stop();
      for (const [controller] of jobs) controller.abort();
      await Promise.allSettled([
        ...jobs.map(([, promise]) => promise),
        ...idle.map((item) => this.dispose(item.lease)),
      ]);
      const browser = await this.browser?.catch(() => undefined);
      if (browser)
        await bounded(browser.close(), this.options.cleanupTimeoutMs!);
    }));
  }
}

/** Supply the official client's sessions resource from trusted backend code. */
export type BrowserbaseOptions = {
  sessions: {
    create(options: {
      keepAlive: true;
      timeout: number;
      browserSettings: {
        context: { id: string; persist: true };
        recordSession: false;
        logSession: false;
        solveCaptchas: false;
      };
    }): Promise<{ id: string; connectUrl: string }>;
    update(
      id: string,
      options: { status: "REQUEST_RELEASE" },
    ): Promise<unknown>;
  };
  /** Resolve ownership and fence previous leases before returning a remote context. */
  resolveContext(profileRef: string): Promise<string>;
  /** Persist a cleanup record before connecting. */
  onCreated(sessionId: string, profileRef: string): Promise<void>;
  /** Confirm provider termination and synchronization before allowing reuse. */
  awaitSync(sessionId: string, profileRef: string): Promise<void>;
};

/** No CDP endpoint or provider credentials are accepted in a job payload. */
export function browserbaseProvider(
  options: BrowserbaseOptions,
): ProfileProvider {
  if (
    ![
      options.sessions?.create,
      options.sessions?.update,
      options.resolveContext,
      options.onCreated,
      options.awaitSync,
    ].every((f) => typeof f === "function")
  )
    throw invalid();
  return {
    async acquire(profileRef, signal) {
      if (!opaque(profileRef)) throw invalid();
      check(signal);
      const id = await options.resolveContext(profileRef);
      if (!opaque(id)) throw invalid();
      check(signal);
      const session = await options.sessions.create({
        keepAlive: true,
        timeout: 300,
        browserSettings: {
          context: { id, persist: true },
          logSession: false,
          recordSession: false,
          solveCaptchas: false,
        },
      });
      let browser: Browser | undefined;
      let released: Promise<void> | undefined;
      async function finish() {
        try {
          await options.sessions.update(session.id, {
            status: "REQUEST_RELEASE",
          });
          await options.awaitSync(session.id, profileRef);
        } catch {
          throw new WebpilotError(
            "UNCONFIRMED",
            "Provider release unconfirmed",
          );
        } finally {
          await browser?.close().catch(() => {});
        }
      }
      const release = () => (released ??= finish());
      try {
        await options.onCreated(session.id, profileRef);
        check(signal);
        const endpoint = new URL(session.connectUrl);
        if (
          endpoint.protocol !== "wss:" ||
          !endpoint.hostname.endsWith(".browserbase.com") ||
          endpoint.username ||
          endpoint.password ||
          endpoint.port
        )
          throw invalid();
        browser = await chromium.connectOverCDP(session.connectUrl, {
          timeout: 10000,
        });
        check(signal);
        const context = browser.contexts()[0];
        if (!context) throw unconfirmed();
        return { context, release };
      } catch {
        await release();
        check(signal);
        throw new WebpilotError("FAILED", "Provider attachment failed");
      }
    },
  };
}
