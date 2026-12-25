import {
  chromium,
  type Browser,
  type BrowserContext,
  type LaunchOptions,
} from "playwright";
import { trace, metrics, SpanStatusCode } from "@opentelemetry/api";
import { Engine, type Reply } from "./core/engine.js";
import { validate, type Step } from "./core/commands.js";
export type { Step, Reply };
export type Command = Exclude<Step, { op: "close" | "source" | "eval" }>;
export type Arguments<K extends Step["op"]> = Omit<
  Extract<Step, { op: K }>,
  "op"
>;
export type Result = Omit<Reply, "status"> & {
  status: "ok" | "verified";
  durationMs: number;
};
export class WebpilotError extends Error {
  constructor(
    public readonly code:
      "INVALID" | "FAILED" | "UNCONFIRMED" | "BUSY" | "CLOSED" | "CANCELLED",
    message: string,
  ) {
    super(message);
    this.name = "WebpilotError";
  }
}
const latency = metrics
  .getMeter("webpilot")
  .createHistogram("webpilot.operation.duration", { unit: "ms" });
export type Options = {
  headed?: boolean;
  timeout?: number;
  viewport?: { width: number; height: number };
  executablePath?: string;
  sandbox?: boolean;
};
function check(options: Options) {
  if (
    options.timeout !== undefined &&
    (!Number.isInteger(options.timeout) ||
      options.timeout < 1 ||
      options.timeout > 60000)
  )
    throw new WebpilotError("INVALID", "Invalid timeout");
}
export class Webpilot {
  private readonly engine: Engine;
  private closing?: Promise<void>;
  private pending = 0;
  private constructor(
    ctx: BrowserContext,
    private release: () => Promise<void>,
    timeout?: number,
  ) {
    this.engine = new Engine({ context: ctx, timeout });
  }
  static async launch(options: Options = {}) {
    const pool = new BrowserPool({ ...options, capacity: 1 }, { single: true });
    try {
      return await pool.acquire();
    } catch (e) {
      await pool.close();
      throw e;
    }
  }
  /** @internal */
  static attach(
    ctx: BrowserContext,
    release: () => Promise<void>,
    timeout?: number,
  ) {
    return new Webpilot(ctx, release, timeout);
  }
  async request(command: Command, signal?: AbortSignal): Promise<Result> {
    if (this.closing) throw new WebpilotError("CLOSED", "Session is closed");
    if (signal?.aborted)
      throw new WebpilotError("CANCELLED", "Cancelled before dispatch");
    if (this.pending >= 64)
      throw new WebpilotError("BUSY", "Session queue full");
    let step: Step;
    try {
      step = validate(command);
      if (["eval", "source", "close"].includes(step.op)) throw Error();
    } catch {
      throw new WebpilotError("INVALID", "Invalid SDK operation");
    }
    const start = performance.now();
    this.pending++;
    const span = trace.getTracer("webpilot").startSpan("webpilot." + step.op);
    let outcome = "error";
    try {
      const reply = await this.engine.request(step, signal);
      outcome = reply.status;
      if (reply.status === "failed" || reply.status === "unconfirmed")
        throw new WebpilotError(
          reply.status === "failed" ? "FAILED" : "UNCONFIRMED",
          reply.text,
        );
      return {
        ...reply,
        status: reply.status,
        durationMs: performance.now() - start,
      };
    } catch (e) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      if (e instanceof WebpilotError) throw e;
      throw new WebpilotError("FAILED", "Browser operation failed");
    } finally {
      this.pending--;
      span.setAttribute("result", outcome);
      span.end();
      latency.record(performance.now() - start, {
        operation: step.op,
        outcome,
      });
    }
  }
  open(url: string, options: Omit<Arguments<"navigate">, "url"> = {}) {
    return this.request({ ...options, url, op: "navigate" });
  }
  fill(fields: Arguments<"execute">["fields"]) {
    return this.request({
      op: "execute",
      goal: "Fill fields",
      fields,
      submit: false,
    });
  }
  /** Exact HTML names. Native text input when eligible, otherwise Playwright.
   * Keep the default 100 ms stability check unless immediate readback suffices. */
  fillNamed(
    fields: Record<string, string>,
    options: Pick<Arguments<"fill_form">, "stableMs" | "timeout"> = {},
    signal?: AbortSignal,
  ) {
    if (
      !fields ||
      typeof fields !== "object" ||
      Array.isArray(fields) ||
      Object.values(fields).some((value) => typeof value !== "string")
    )
      return Promise.reject(
        new WebpilotError("INVALID", "Expected named text fields"),
      );
    return this.request(
      {
        ...options,
        op: "fill_form",
        fast: true,
        groups: [
          {
            fields: Object.entries(fields).map(([fieldName, value]) => ({
              fieldName,
              value,
            })),
          },
        ],
      },
      signal,
    );
  }
  click(name: string, options: Omit<Arguments<"click">, "name"> = {}) {
    return this.request({ ...options, name, op: "click" });
  }
  snapshot(options: Arguments<"snapshot"> = {}) {
    return this.request({ ...options, op: "snapshot" });
  }
  extract(
    options: Arguments<"extract"> & {
      format?: Arguments<"extract">["type"];
    } = {},
  ) {
    const { format, type, ...rest } = options;
    return this.request({ ...rest, type: format ?? type, op: "extract" });
  }
  close() {
    if (!this.closing) {
      this.engine.cancel();
      this.closing = this.engine.close().finally(this.release);
    }
    return this.closing;
  }
}
export type PoolOptions = Options & { capacity?: number };
export class BrowserPool {
  private browser?: Promise<Browser>;
  private sessions = new Set<Webpilot>();
  private count = 0;
  private closing?: Promise<void>;
  private opts: PoolOptions;
  private capacity: number;
  constructor(
    options: PoolOptions = {},
    private readonly config: {
      single?: boolean;
      launch?: LaunchOptions;
      prepare?: (ctx: BrowserContext) => Promise<void>;
    } = {},
  ) {
    check(options);
    this.opts = { ...options };
    this.capacity = options.capacity ?? 4;
    if (
      !Number.isInteger(this.capacity) ||
      this.capacity < 1 ||
      this.capacity > 32
    )
      throw new WebpilotError("INVALID", "Capacity must be 1–32");
  }
  get active() {
    return this.count;
  }
  async acquire() {
    if (this.closing) throw new WebpilotError("CLOSED", "Pool closed");
    if (this.count >= this.capacity)
      throw new WebpilotError("BUSY", "Pool full");
    this.count++;
    let ctx: BrowserContext | undefined;
    try {
      if (!this.browser) {
        const launch = chromium.launch({
          headless: !this.opts.headed,
          chromiumSandbox: this.opts.sandbox,
          executablePath: this.opts.executablePath ?? process.env.WP_CHROMIUM,
          ...this.config.launch,
        });
        this.browser = launch;
        const reset = () => {
          if (this.browser === launch) this.browser = undefined;
        };
        launch.then((b) => b.once("disconnected", reset), reset);
      }
      const b = await this.browser;
      ctx = await b.newContext({
        viewport: this.opts.viewport ?? { width: 1440, height: 900 },
        ...(this.config.prepare
          ? { serviceWorkers: "block", acceptDownloads: false }
          : {}),
      });
      await this.config.prepare?.(ctx);
      if (this.closing || !b.isConnected()) throw Error();
      const session = Webpilot.attach(
        ctx,
        async () => {
          this.sessions.delete(session);
          this.count--;
          if (this.config.single) await this.close();
        },
        this.opts.timeout,
      );
      this.sessions.add(session);
      return session;
    } catch {
      this.count--;
      await ctx?.close().catch(() => {});
      throw new WebpilotError(
        "FAILED",
        "Browser startup failed. Run wpilot doctor",
      );
    }
  }
  async use<T>(work: (session: Webpilot) => Promise<T>): Promise<T> {
    const session = await this.acquire();
    try {
      return await work(session);
    } finally {
      await session.close();
    }
  }
  close() {
    return (this.closing ??= this.shutdown());
  }
  private async shutdown() {
    await Promise.allSettled([...this.sessions].map((s) => s.close()));
    await this.browser?.then(
      (b) => b.close(),
      () => {},
    );
  }
}
export { browserTool } from "./tools.js";
