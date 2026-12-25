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
    blockProbe(page, url),
    page.unrouteAll({ behavior: "wait" }),
  ]);
  probes.set(ctx, page);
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
  /** Trusted server-side reference, for provider-owned state only. */
  profileRef?: string;
  indexedDB?: boolean;
  signal?: AbortSignal;
  /** Runs once after restore admission, immediately before acquiring a context. */
  beforeAcquire?: (signal: AbortSignal) => Promise<void>;
  /** Check a stable signed-in account ID before performing any sensitive work. */
  verify: Operation<boolean>;
};
export type ProfileTimings = {
  queueMs: number;
  restoreMs: number;
  verifyMs: number;
  workMs: number;
  saveMs: number;
  closeMs: number;
  totalMs: number;
  rebuilds: number;
};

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
  private readonly jobs = new Map<AbortController, Promise<unknown>>();
  private held = 0;
  private starting = 0;
  private readonly refs = new Set<string>();
  // A timed-out provider can still autosave after a lease expires. Never
  // reuse this reference in the pool until the operator reconciles it.
  private readonly quarantined = new Set<string>();
  private browser?: Promise<Browser>;
  private closing?: Promise<void>;
  private readonly limit: number;
  constructor(options: ProfileOptions = {}) {
    this.limit = options.capacity ?? 4;
    const restores = options.restoreConcurrency ?? Math.min(this.limit, 2);
    const timeout = options.timeout ?? 10000;
    const cleanup = options.cleanupTimeoutMs ?? 15000;
    if (
      !Number.isInteger(this.limit) ||
      this.limit < 1 ||
      this.limit > 32 ||
      !Number.isInteger(restores) ||
      restores < 1 ||
      restores > this.limit ||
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

  private launch() {
    if (!this.browser) {
      const starting = chromium.launch({
        chromiumSandbox: this.options.sandbox ?? true,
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
    opts: ProfileRequest,
    signal: AbortSignal,
    timings: ProfileTimings,
  ): Promise<ProfileLease> {
    const { state, profileRef, indexedDB = false } = opts;
    const queued = performance.now();
    await this.gate.take(signal);
    let start: number | undefined;
    try {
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
      const browser = await this.launch();
      for (let attempt = 0; attempt < 2; attempt++) {
        check(signal);
        const context = await browser.newContext({
          storageState: state,
          serviceWorkers: "block",
          acceptDownloads: false,
          viewport: { width: 1440, height: 900 },
        });
        let ready = false;
        try {
          if (indexedDB && state?.origins.length === 1) {
            await prepareProbe(
              context,
              state.origins[0].origin,
              this.options.timeout!,
            );
          }
          // Only retry creation of an empty local context. Never replay a request.
          if (
            state &&
            (state.origins.length || state.cookies.length) &&
            !matches(
              state,
              state.origins.length
                ? await context.storageState({ indexedDB })
                : { cookies: await context.cookies(), origins: [] },
            )
          ) {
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
      this.gate.leave();
    }
  }

  async run<T>(opts: ProfileRequest, work: Operation<T>) {
    if (this.closing) throw new WebpilotError("CLOSED", "Profile pool closed");
    if (this.active >= this.capacity)
      throw new WebpilotError("BUSY", "Profile pool full");
    const start = performance.now();
    const allowed = scope(opts.origins);
    const { profileRef, verify, indexedDB = false } = opts;
    if (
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
    if (profileRef && this.refs.has(profileRef))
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
    if (profileRef) this.refs.add(profileRef);
    const job = this.execute(
      { ...opts, verify, indexedDB, profileRef, state },
      work,
      allowed,
      signal,
      start,
    );
    this.jobs.set(controller, job);
    try {
      return await job;
    } finally {
      if (profileRef) this.refs.delete(profileRef);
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
    const timings: ProfileTimings = {
      queueMs: 0,
      restoreMs: 0,
      verifyMs: 0,
      workMs: 0,
      saveMs: 0,
      closeMs: 0,
      totalMs: 0,
      rebuilds: 0,
    };
    const lease = await this.mount(opts, signal, timings);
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
      for (const [controller] of jobs) controller.abort();
      await Promise.allSettled(jobs.map(([, promise]) => promise));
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
