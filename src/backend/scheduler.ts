import { WebpilotError } from "../sdk.js";

export type SchedulerOptions = {
  capacity: number;
  /** Initial width of an idle burst. Expand on first completion or after rampMs. */
  startConcurrency?: number;
  rampMs?: number;
  maxPending?: number;
};
type Item = { start: () => void; stop: (e: Error) => void };
/** Fair in-process dispatcher. Use JobStore for durable, cross-process work. */
export class Scheduler {
  private readonly busy = new Set<string>();
  private readonly queues = new Map<string, Set<Item>>();
  private readonly max: number;
  private readonly initial: number;
  private readonly rampMs: number;
  private limit: number;
  private count = 0;
  private closed = false;
  private ramp?: ReturnType<typeof setTimeout>;
  private expanded = false;
  private readonly capacity: number;
  constructor(options: SchedulerOptions) {
    this.capacity = this.limit = options.capacity;
    this.max = options.maxPending ?? 1024;
    this.initial = options.startConcurrency ?? this.capacity;
    this.rampMs = options.rampMs ?? 50;
    for (const [value, min, max] of [
      [this.capacity, 1, 256],
      [this.max, 1, 100000],
      [this.initial, 1, this.capacity],
      [this.rampMs, 1, 60000],
    ]) {
      if (!Number.isSafeInteger(value) || value < min || value > max)
        throw new WebpilotError("INVALID", "Invalid scheduler bounds");
    }
  }
  get active() {
    return this.busy.size;
  }
  get pending() {
    return this.count;
  }
  /** Set to zero to pause reliably when there is no headroom. Active jobs drain. */
  resize(n: number) {
    if (!Number.isInteger(n) || n < 0 || n > this.capacity)
      throw new WebpilotError("INVALID", "Invalid limit");
    this.limit = n;
    this.pump();
  }
  run<T>(
    account: string,
    work: () => Promise<T>,
    options: { signal?: AbortSignal; waitMs?: number } = {},
  ): Promise<T> {
    const { signal, waitMs } = options;
    return new Promise<T>((resolve, reject) => {
      if (this.closed) throw new WebpilotError("CLOSED", "Scheduler closed");
      if (
        typeof account !== "string" ||
        !account.length ||
        account.length > 513 ||
        typeof work !== "function" ||
        (waitMs !== undefined &&
          (!Number.isInteger(waitMs) || waitMs < 1 || waitMs > 86400000))
      )
        throw new WebpilotError("INVALID", "Invalid job");
      if (signal?.aborted)
        throw new WebpilotError("CANCELLED", "Job cancelled");
      if (this.count >= this.max) throw new WebpilotError("BUSY", "Queue full");
      const q = this.queues.get(account) ?? new Set<Item>();
      this.queues.set(account, q);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancel = () =>
        item.stop(new WebpilotError("CANCELLED", "Cancelled in queue"));
      const remove = () => {
        if (!q.delete(item)) return false;
        this.count--;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (!q.size) this.queues.delete(account);
        return true;
      };
      const item: Item = {
        stop: (e) => {
          if (remove()) reject(e);
        },
        start: () => {
          if (!remove()) return;
          this.busy.add(account);
          const finish = () => {
            this.busy.delete(account);
            const waiting = this.queues.get(account);
            if (waiting) {
              this.queues.delete(account);
              this.queues.set(account, waiting);
            }
            clearTimeout(this.ramp);
            this.ramp = undefined;
            this.expanded = this.busy.size + this.count > 0;
            this.pump();
          };
          Promise.resolve()
            .then(() => {
              if (signal?.aborted)
                throw new WebpilotError("CANCELLED", "Cancelled at dispatch");
              return work();
            })
            .then(
              (v) => {
                finish();
                resolve(v);
              },
              (e) => {
                finish();
                reject(e);
              },
            );
        },
      };
      q.add(item);
      this.count++;
      signal?.addEventListener("abort", cancel, { once: true });
      if (waitMs !== undefined)
        timer = setTimeout(
          () => item.stop(new WebpilotError("BUSY", "Queue deadline exceeded")),
          waitMs,
        );
      this.pump();
    });
  }
  private pump() {
    if (this.closed) return;
    const width = this.expanded
      ? this.limit
      : Math.min(this.initial, this.limit);
    for (const [account, q] of this.queues) {
      if (this.active >= width) break;
      if (!this.busy.has(account)) q.values().next().value?.start();
    }
    if (
      this.initial < this.limit &&
      !this.expanded &&
      !this.ramp &&
      this.active &&
      this.pending
    )
      this.ramp = setTimeout(() => {
        this.ramp = undefined;
        this.expanded = true;
        this.pump();
      }, this.rampMs);
  }
  close() {
    this.closed = true;
    clearTimeout(this.ramp);
    for (const q of this.queues.values())
      for (const item of q)
        item.stop(new WebpilotError("CLOSED", "Scheduler closed"));
  }
}
