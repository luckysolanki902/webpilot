import { warm } from "./core/fast.js";
import {
  type Browser,
  type BrowserContext,
  type LaunchOptions,
  type Page,
} from "playwright";
import {
  settings,
  launchBrowser,
  LaunchError,
  type BrowserOptions,
} from "./core/browser.js";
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
export type Options = BrowserOptions & {
  headed?: boolean;
  timeout?: number;
  executablePath?: string;
  /** Download the matching managed Chromium when it is missing. Default true.
   * WEBPILOT_SKIP_BROWSER_INSTALL=1 also turns this off. Ignored for custom
   * executables, Firefox and WebKit. */
  autoInstall?: boolean;
  sandbox?: boolean;
  /** Use a UTF-8 byte upper bound in operation history to avoid initializing a
   * tokenizer for short receipts. Explicit snapshot budgets are unchanged. */
  tokenAccounting?: "exact" | "upper-bound";
  /** Opt in owned, synchronous HTML forms by exact origin. Uses a cancelable
   * synthetic beforeinput followed by native insertText. See docs/apps.md. */
  synchronousFormOrigins?: readonly string[];
};
function check(options: Options) {
  if (
    options.autoInstall !== undefined &&
    typeof options.autoInstall !== "boolean"
  )
    throw new WebpilotError("INVALID", "autoInstall must be a boolean");
  if (
    options.tokenAccounting !== undefined &&
    !["exact", "upper-bound"].includes(options.tokenAccounting)
  )
    throw new WebpilotError("INVALID", "Unknown token accounting mode");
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
    tokenAccounting?: Options["tokenAccounting"],
    initialPage?: Page,
    controls?: Pick<Options, "artifactsDir" | "allowRoutes"> & {
      borrowed?: boolean;
    },
  ) {
    this.engine = new Engine({
      ...controls,
      context: ctx,
      timeout,
      tokenAccounting,
      initialPage,
    });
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
    tokenAccounting?: Options["tokenAccounting"],
    initialPage?: Page,
    controls?: Pick<Options, "artifactsDir" | "allowRoutes">,
  ) {
    return new Webpilot(
      ctx,
      release,
      timeout,
      tokenAccounting,
      initialPage,
      controls,
    );
  }
  /** Bind an existing Playwright Page. Its caller retains context ownership. */
  static fromPage(page: Page) {
    if (page.isClosed()) throw new WebpilotError("CLOSED", "Page closed");
    return new Webpilot(
      page.context(),
      async () => {},
      undefined,
      undefined,
      page,
      { borrowed: true },
    );
  }
  /** Trusted Node callers only. Await all work inside the callback. */
  async withPage<T>(work: (page: Page) => Promise<T>): Promise<T> {
    if (this.closing) throw new WebpilotError("CLOSED", "Session is closed");
    if (this.pending >= 64)
      throw new WebpilotError("BUSY", "Session queue full");
    this.pending++;
    try {
      return await this.engine.withPage(work);
    } finally {
      this.pending--;
    }
  }
  /** @internal */
  async prime() {
    await this.engine.prime();
  }
  /** @internal */
  get ready() {
    return !this.closing && this.engine.ready;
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
      const reply = await this.engine.requestValidated(step, signal);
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
export type PoolOptions = Options & {
  capacity?: number;
  browserCount?: number;
  /** Maximum number of unused blank pages reserved by an explicit prime(). */
  warmPages?: number;
};
export class BrowserPool {
  private browsers: { launch?: Promise<Browser>; active: number }[];
  private sessions = new Set<Webpilot>();
  // Closing must not wait for a first-use browser download.
  private stop = new AbortController();
  private count = 0;
  private idle = new Set<Webpilot>();
  private priming?: Promise<void>;
  private closing?: Promise<void>;
  private readonly profile: ReturnType<typeof settings>;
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
    try {
      this.profile = settings(options);
    } catch {
      throw new WebpilotError(
        "INVALID",
        "Invalid engine, device or emulation settings",
      );
    }
    if (
      options.synchronousFormOrigins !== undefined &&
      (!Array.isArray(options.synchronousFormOrigins) ||
        options.synchronousFormOrigins.length > 64 ||
        options.synchronousFormOrigins.some((value) => {
          try {
            return (
              typeof value !== "string" ||
              !/^https?:/.test(value) ||
              value.includes("*") ||
              new URL(value).origin !== value
            );
          } catch {
            return true;
          }
        }))
    )
      throw new WebpilotError("INVALID", "Expected exact HTTP(S) origins");
    this.opts = {
      ...options,
      synchronousFormOrigins: options.synchronousFormOrigins?.slice(),
    };
    this.capacity = options.capacity ?? 4;
    if (
      !Number.isInteger(this.capacity) ||
      this.capacity < 1 ||
      this.capacity > 32
    )
      throw new WebpilotError("INVALID", "Capacity must be 1–32");
    if (
      !Number.isInteger(options.warmPages ?? 0) ||
      (options.warmPages ?? 0) < 0 ||
      (options.warmPages ?? 0) > this.capacity
    )
      throw new WebpilotError(
        "INVALID",
        "warmPages must be within pool capacity",
      );
    const n = options.browserCount ?? 1;
    if (!Number.isInteger(n) || n < 1 || n > Math.min(8, this.capacity))
      throw new WebpilotError(
        "INVALID",
        "Expected 1–8 browsers within pool capacity",
      );
    this.browsers = Array.from({ length: n }, () => ({ active: 0 }));
  }
  get active() {
    return this.count - this.idle.size;
  }
  /** Explicit opt-in. A session is removed permanently at checkout. */
  prime(): Promise<void> {
    if (this.closing)
      return Promise.reject(new WebpilotError("CLOSED", "Pool closed"));
    if (!this.priming)
      this.priming = this.reserve().finally(() => {
        this.priming = undefined;
      });
    return this.priming;
  }
  private async reserve() {
    for (const s of this.idle) if (!s.ready) await s.close().catch(() => {});
    const n = Math.min(
      (this.opts.warmPages ?? 0) - this.idle.size,
      this.capacity - this.count,
    );
    const attempts = await Promise.allSettled(
      Array.from({ length: n }, async () => {
        const s = await this.allocate();
        try {
          await s.prime();
          if (this.closing || !s.ready)
            throw new WebpilotError("CLOSED", "Pool closed");
          this.idle.add(s);
        } catch (err) {
          await s.close().catch(() => {});
          throw err;
        }
      }),
    );
    const failed = attempts.find((x) => x.status === "rejected");
    if (failed) throw failed.reason;
  }
  async acquire() {
    if (this.closing) throw new WebpilotError("CLOSED", "Pool closed");
    for (const s of this.idle) {
      this.idle.delete(s);
      if (s.ready) return s;
      await s.close().catch(() => {});
    }
    return this.allocate();
  }
  private async allocate() {
    if (this.closing) throw new WebpilotError("CLOSED", "Pool closed");
    if (this.count >= this.capacity)
      throw new WebpilotError("BUSY", "Pool full");
    this.count++;
    const slot = this.browsers.reduce((best, next) =>
      best.active <= next.active ? best : next,
    );
    slot.active++;
    let ctx: BrowserContext | undefined;
    try {
      if (!slot.launch) {
        const launch = launchBrowser(
          this.profile.browser,
          {
            headless: !this.opts.headed,
            ...(this.profile.browser === "chromium"
              ? { chromiumSandbox: this.opts.sandbox }
              : {}),
            executablePath:
              this.opts.executablePath ??
              (this.profile.browser === "chromium"
                ? process.env.WP_CHROMIUM
                : undefined),
            ...this.config.launch,
          },
          {
            install: this.opts.autoInstall ?? true,
            signal: this.stop.signal,
          },
        );
        slot.launch = launch;
        const reset = () => {
          if (slot.launch === launch) slot.launch = undefined;
        };
        launch.then((b) => b.once("disconnected", reset), reset);
      }
      const b = await slot.launch;
      if (this.closing) throw new WebpilotError("CLOSED", "Pool closed");
      ctx = await b.newContext({
        ...this.profile.context,
        ...(this.config.prepare
          ? { serviceWorkers: "block", acceptDownloads: false }
          : {}),
      });
      if (this.profile.origin)
        await ctx.grantPermissions(["geolocation"], {
          origin: this.profile.origin,
        });
      await this.config.prepare?.(ctx);
      if (this.closing) throw new WebpilotError("CLOSED", "Pool closed");
      const origins = this.opts.synchronousFormOrigins;
      if (this.profile.browser === "chromium")
        ctx.on("page", (page) => warm(page, origins, this.capacity > 1));
      if (this.closing || !b.isConnected()) throw Error();
      const session = Webpilot.attach(
        ctx,
        async () => {
          this.idle.delete(session);
          this.sessions.delete(session);
          this.count--;
          slot.active--;
          if (this.config.single) await this.close();
        },
        this.opts.timeout,
        this.opts.tokenAccounting,
        undefined,
        this.config.prepare
          ? undefined
          : {
              allowRoutes: this.opts.allowRoutes,
              artifactsDir: this.opts.artifactsDir,
            },
      );
      this.sessions.add(session);
      return session;
    } catch (error) {
      this.count--;
      slot.active--;
      await ctx?.close().catch(() => {});
      throw new WebpilotError(
        "FAILED",
        error instanceof LaunchError && error.reason !== "failed"
          ? error.message
          : "Browser startup failed. Run wpilot doctor",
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
    this.stop.abort();
    await this.priming?.catch(() => {});
    await Promise.allSettled([...this.sessions].map((s) => s.close()));
    await Promise.allSettled(
      this.browsers.map(async (slot) => (await slot.launch)?.close()),
    );
  }
}
export { planRecordingCleanup } from "./core/controls.js";
export { browserTool } from "./tools.js";
