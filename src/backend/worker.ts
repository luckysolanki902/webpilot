import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext } from "playwright";
import { WebpilotError, type Webpilot } from "../sdk.js";
import { Scheduler } from "./scheduler.js";
import type { JobStore, Claim, Job, Enqueue } from "./store.js";
import type {
  ProfilePool,
  ProfileRequest,
  ProfileState,
  ProfileTimings,
} from "./profiles.js";

export type JobContext = Readonly<
  Pick<Claim, "id" | "tenant" | "account" | "payload" | "deadline"> & {
    signal: AbortSignal;
  }
>;
export type Execution = JobContext & {
  /** Call only after validating consent. Invoke the external action inside send.
   * A lost receipt quarantines the account until explicit reconciliation. */
  commit: <T>(send: () => Promise<T>) => Promise<T>;
};
export type Timing = {
  totalMs: number;
  queueMs: number;
  planningMs: number;
  processingMs: number;
  browser?: ProfileTimings;
};
export type WorkerOptions<P> = {
  store: JobStore;
  pool: ProfilePool;
  /** Scope a worker to one tenant on shared infrastructure. */
  tenant?: string;
  /** Resolve an authorized scope and account verifier in trusted code. */
  profile: (job: JobContext) => Omit<
    ProfileRequest,
    "state" | "signal" | "beforeAcquire"
  > & {
    requireState?: boolean;
  };
  /** Runs before acquiring browser resources. No cookies or lease in this context. */
  plan: (job: JobContext) => Promise<P>;
  execute: (
    app: Webpilot,
    plan: P,
    job: Execution,
    context: BrowserContext,
  ) => Promise<unknown>;
  /** Denied by default. Bind approval to the account, destination and plan. */
  authorizeCommit?: (job: JobContext, plan: P) => Promise<boolean>;
  maxInFlight?: number;
  leaseMs?: number;
  /** Measured total desired browser width, including active work. Return zero to pause. */
  capacity?: (active: number) => number;
  startConcurrency?: number;
  rampMs?: number;
  /** Rolling provider start budget local to this worker. */
  rate?: { starts: number; windowMs: number };
  onTiming?: (sample: Timing & { status: Job["status"] }) => void;
  onError?: (code: "STORE" | "CAPACITY") => void;
};

function bounded(value: number, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new WebpilotError("INVALID", "Invalid worker limit");
  return value;
}
function abortable<T>(work: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new WebpilotError("CANCELLED", "Job stopped"));
    signal.addEventListener("abort", cancel, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}
/** Durable planning and browser dispatch. The caller owns the pool and store. */
export class BrowserWorker<P> {
  private readonly queue: Scheduler;
  private readonly options: WorkerOptions<P>;
  private readonly tasks = new Map<
    string,
    {
      id: string;
      owner: string;
      account: string;
      controller: AbortController;
      done: Promise<void>;
    }
  >();
  private readonly max: number;
  private readonly lease: number;
  private readonly starts: number[] = [];
  private reserved = 0;
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;
  private unsubscribe?: () => void;
  constructor(options: WorkerOptions<P>) {
    this.max = bounded(
      options.maxInFlight ?? options.pool.capacity * 2,
      1,
      256,
    );
    this.lease = bounded(options.leaseMs ?? 30000, 300, 3600000);
    if (options.rate) {
      bounded(options.rate.starts, 1, 10000);
      bounded(options.rate.windowMs, 1, 86400000);
    }
    this.options = { ...options, rate: options.rate && { ...options.rate } };
    this.queue = new Scheduler({
      capacity: options.pool.capacity,
      startConcurrency: options.startConcurrency,
      rampMs: options.rampMs,
    });
  }
  get active() {
    return this.tasks.size;
  }
  get waiting() {
    return this.queue.pending;
  }
  private error(code: "STORE" | "CAPACITY") {
    try {
      this.options.onError?.(code);
    } catch {
      /* Observers do not own the job. */
    }
  }
  private width() {
    const { capacity, pool } = this.options;
    if (!capacity) return pool.capacity;
    try {
      return Math.min(
        pool.capacity,
        bounded(capacity(pool.mounted), 0, Number.MAX_SAFE_INTEGER),
      );
    } catch {
      this.error("CAPACITY");
      return 0;
    }
  }
  private refresh() {
    this.queue.resize(this.width());
  }
  enqueue(input: Enqueue) {
    if (this.closed) throw new WebpilotError("CLOSED", "Worker closed");
    if (
      this.options.tenant !== undefined &&
      input.tenant !== this.options.tenant
    )
      throw new WebpilotError("INVALID", "Tenant mismatch");
    return this.options.store.enqueue(input);
  }
  cancel(tenant: string, id: string) {
    if (this.options.tenant !== undefined && this.options.tenant !== tenant)
      return false;
    if (!this.options.store.cancel(tenant, id)) return false;
    for (const task of this.tasks.values())
      if (task.id === id && task.owner === tenant) task.controller.abort();
    return true;
  }
  revoke(tenant: string, account: string) {
    if (this.options.tenant !== undefined && this.options.tenant !== tenant)
      throw new WebpilotError("INVALID", "Tenant mismatch");
    this.options.store.revoke(tenant, account);
    for (const item of this.tasks.values())
      if (item.owner === tenant && item.account === account)
        item.controller.abort();
  }
  /** Polling also discovers jobs queued by other processes. */
  start(pollMs = 100) {
    if (this.closed) throw new WebpilotError("CLOSED", "Worker closed");
    if (!this.timer) {
      const interval = bounded(pollMs, 10, 60000);
      this.unsubscribe = this.options.store.onEnqueue(() => this.tick());
      this.timer = setInterval(() => this.tick(), interval);
    }
    this.tick();
    return this;
  }
  private tick() {
    if (this.closed) return;
    this.refresh();
    try {
      while (this.active < this.max) {
        const claim = this.options.store.claim(this.lease, this.options.tenant);
        if (!claim) break;
        const controller = new AbortController();
        const done = Promise.resolve()
          .then(() => this.run(claim, controller))
          .catch(() => this.error("STORE"))
          .finally(() => {
            this.tasks.delete(claim.lease);
            if (this.timer) this.tick();
          });
        this.tasks.set(claim.lease, {
          id: claim.id,
          owner: claim.tenant,
          account: claim.account,
          controller,
          done,
        });
      }
    } catch {
      this.error("STORE");
    }
  }
  /** Finish work currently eligible for this worker. Does not wait for foreign leases. */
  async drain() {
    do {
      this.tick();
      if (!this.active) return;
      const refresh = setInterval(() => this.refresh(), 100);
      try {
        await Promise.race([...this.tasks.values()].map((x) => x.done));
      } finally {
        clearInterval(refresh);
      }
    } while (!this.closed);
  }
  private async admission(signal: AbortSignal) {
    const rate = this.options.rate;

    for (;;) {
      signal.throwIfAborted();
      if (this.reserved >= this.width()) {
        await delay(25, undefined, { signal });
        continue;
      }
      if (!rate) {
        this.reserved++;
        return;
      }
      const now = performance.now();
      while (this.starts.length && this.starts[0] <= now - rate.windowMs)
        this.starts.shift();
      if (this.starts.length < rate.starts) {
        this.starts.push(now);
        this.reserved++;
        return;
      }
      await delay(
        Math.max(1, Math.ceil(this.starts[0] + rate.windowMs - now)),
        undefined,
        { signal },
      );
    }
  }
  private async run(c: Claim, controller: AbortController) {
    const { store, pool, profile, plan, execute, authorizeCommit, onTiming } =
      this.options;
    const { signal } = controller;
    const id = c.id,
      tenant = c.tenant;
    const job: JobContext = Object.freeze({
      id,
      tenant,
      account: c.account,
      deadline: c.deadline,
      payload: c.payload,
      signal,
    });
    const begin = performance.now(),
      initial = Math.max(0, Date.now() - c.createdAt);
    let queueMs = initial,
      planningMs = 0,
      stage = begin,
      browser: ProfileTimings | undefined;
    const alive = () => {
      signal.throwIfAborted();
      if (!store.renew(c, this.lease)) {
        controller.abort();
        throw new WebpilotError("CANCELLED", "Lost lease");
      }
    };
    const heartbeat = setInterval(
      () => {
        try {
          alive();
        } catch {
          controller.abort();
        }
      },
      Math.floor(this.lease / 3),
    );
    // Node may wake slightly before the wall-clock deadline persisted by
    // JobStore. Never convert an early wake into a failed job.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      const remaining = c.deadline - Date.now();
      if (remaining <= 0) controller.abort();
      else deadline = setTimeout(expire, remaining);
    };
    expire();
    let phase: "planning" | "queue" | "processing" = "planning";
    const record = (): Timing => {
      const now = performance.now(),
        totalMs = initial + now - begin;
      const wait = queueMs + (phase === "queue" ? now - stage : 0);
      const planning = phase === "planning" ? now - begin : planningMs;
      return {
        totalMs,
        queueMs: wait,
        planningMs: planning,
        processingMs: Math.max(0, totalMs - wait - planning),
        ...(browser ? { browser } : {}),
      };
    };
    try {
      alive();
      const prepared = await abortable(
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return plan(job);
        }),
        signal,
      );
      stage = performance.now();
      planningMs = stage - begin;
      phase = "queue";
      this.refresh();
      await this.queue.run(
        tenant + "\u0000" + c.account,
        async () => {
          alive();
          const settings = profile(job);
          const remote = settings.profileRef !== undefined;
          if (remote && (settings.requireState || c.state !== undefined))
            throw new WebpilotError(
              "INVALID",
              "Local and remote profiles need separate bindings",
            );
          if (settings.requireState && c.state === undefined)
            throw new WebpilotError("UNCONFIRMED", "Saved profile required");
          let sessionSignal = signal;
          let uncertain = false,
            finished = false;
          const commit = async <T>(send: () => Promise<T>) => {
            if (
              finished ||
              !authorizeCommit ||
              (await authorizeCommit(job, prepared)) !== true ||
              finished
            )
              throw new WebpilotError("INVALID", "Write not authorized");
            alive();
            sessionSignal.throwIfAborted();
            if (!store.markAttempt(c))
              throw new WebpilotError(
                "UNCONFIRMED",
                "Action already attempted",
              );
            uncertain = true;
            const receipt = await send();
            uncertain = false;
            return receipt;
          };
          let reserved = false;
          const result = await pool
            .run(
              {
                ...settings,
                beforeAcquire: async (live) => {
                  await this.admission(live);
                  reserved = true;
                  alive();
                  // Account for both restore and rate gates even if the provider fails.
                  queueMs += performance.now() - stage;
                  phase = "processing";
                },
                state: remote
                  ? undefined
                  : (c.state as ProfileState | undefined),
                signal,
              },
              async (app, context, connected) => {
                sessionSignal = connected;
                alive();
                connected.throwIfAborted();
                try {
                  const value = await execute(
                    app,
                    prepared,
                    { ...job, signal: sessionSignal, commit },
                    context,
                  );
                  if (uncertain)
                    throw new WebpilotError(
                      "UNCONFIRMED",
                      "Action receipt missing",
                    );
                  return value;
                } finally {
                  finished = true;
                }
              },
            )
            .finally(() => {
              if (reserved) this.reserved--;
            });
          browser = result.timings;
          alive();
          if (
            !store.complete(
              c,
              { value: result.value, timing: record() },
              remote ? undefined : result.state,
            )
          )
            throw new WebpilotError("CANCELLED", "Lost lease");
        },
        { signal },
      );
    } catch (e) {
      store.fail(
        c,
        signal.aborted
          ? "CANCELLED"
          : e instanceof WebpilotError
            ? e.code
            : "FAILED",
      );
    } finally {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      controller.abort();
      if (onTiming) {
        const status = store.get(tenant, id)?.status;
        if (status)
          try {
            onTiming({ ...record(), status });
          } catch {
            /* An observer cannot invalidate a receipt. */
          }
      }
      this.refresh();
    }
  }
  async close() {
    this.closed = true;
    this.unsubscribe?.();
    clearInterval(this.timer);
    this.timer = undefined;
    this.queue.close();
    for (const task of this.tasks.values()) task.controller.abort();
    await Promise.allSettled([...this.tasks.values()].map((x) => x.done));
  }
}
