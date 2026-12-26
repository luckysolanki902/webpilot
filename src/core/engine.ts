import { mountedText } from "./fast.js";
import { LiveView, revision, wake, type Observe } from "./live.js";
import { plan } from "./planner.js";
import {
  type Browser,
  type BrowserContext,
  type Page,
  type Download,
  type Frame,
  type JSHandle,
} from "playwright";
import { batch, validate, urlFor, type Step, type Expect } from "./commands.js";
import {
  count,
  clean,
  pack,
  lines,
  render,
  delta,
  localRank,
  percentile,
  clip,
  type Row,
} from "./view.js";

import {
  settings,
  launchBrowser,
  LaunchError,
  type BrowserOptions,
} from "./browser.js";
import { FileActions } from "./files.js";
import { NetworkActions } from "./network.js";
import { Controls } from "./controls.js";
import { z } from "zod";
type View = {
  focus?: string;
  budget?: number;
  rank?: boolean;
  full?: boolean;
  diff?: boolean;
};
type Node = {
  role: string;
  name?: string;
  text?: string;
  ref?: string;
  placeholder?: string;
  children?: Node[];
  [key: string]: unknown;
};
export type Reply = {
  status: "ok" | "verified" | "failed" | "unconfirmed";
  text: string;
  image?: string;
};
const ok = (text: string): Reply => ({ status: "ok", text });
const verified = (text: string): Reply => ({ status: "verified", text });
const failed = (text: string): Reply => ({ status: "failed", text });
class Problem extends Error {}
const roleOf = (role: string) => role as Parameters<Page["getByRole"]>[0];
export function flatten(nodes: Node[], assign: (key: string) => number): Row[] {
  const rows: Row[] = [];
  function walk(n: Node, context: string) {
    const role = n.role;
    const field = ["textbox", "searchbox", "spinbutton", "combobox"].includes(
      role,
    );
    const label = clean(
      n.name || n.placeholder || (!field && n.text) || "",
    ).slice(0, 2048);
    const state = [
      "checked",
      "disabled",
      "expanded",
      "invalid",
      "pressed",
      "required",
      "selected",
    ]
      .filter((k) => n[k] !== undefined)
      .map((k) => k + "=" + n[k])
      .join(" ");
    if (
      [
        "row",
        "listitem",
        "article",
        "dialog",
        "region",
        "iframe",
        "form",
      ].includes(role)
    ) {
      const first = n.children?.find((c) =>
        ["cell", "rowheader", "heading", "text", "link"].includes(c.role),
      );
      context = (
        label ||
        clean(first?.name || first?.text || "") ||
        context
      ).slice(0, 90);
    }
    if (role !== "generic" || label || n.cursor === "pointer") {
      const id = n.ref
        ? assign(JSON.stringify([n.ref, role, label, context, n.url]))
        : 0;
      rows.push({
        id,
        role,
        label,
        context: context === label ? "" : context,
        state,
        ref: n.ref,
      });
    }
    if (!field) for (const child of n.children ?? []) walk(child, context);
  }
  for (const n of nodes) walk(n, "");
  return rows;
}
// Keep record keys in the renderer. Return only a change bit to Node.
// A virtualized list can reuse exactly the same accessible controls for a new record.
class RecordKeys {
  private frames = new Map<Frame, JSHandle<() => boolean>>();
  async reset() {
    const old = this.frames;
    this.frames = new Map();
    await Promise.all(
      Array.from(old.values(), (h) => h.dispose().catch(() => {})),
    );
  }
  async changed(p: Page, pinnedOnly = false) {
    if (pinnedOnly && !this.frames.size) return false;
    const active = p.frames();
    let changed = false;
    for (const [frame, handle] of this.frames) {
      if (!active.includes(frame)) {
        this.frames.delete(frame);
        await handle.dispose().catch(() => {});
        changed = true;
      }
    }
    await Promise.all(
      active.map(async (frame) => {
        const previous = this.frames.get(frame);
        if (previous) {
          try {
            if (await previous.evaluate((refresh) => refresh())) changed = true;
            return;
          } catch {
            // A frame may have navigated, disposing the old execution context.
            changed = true;
            this.frames.delete(frame);
            await previous.dispose().catch(() => {});
          }
        }
        const next = await frame.evaluateHandle(() => {
          const fields = ["data-key", "data-id", "data-row-key", "data-row-id"];
          const selector = fields.map((k) => "[" + k + "]").join(",");
          let keys = new Map<Element, string>();
          function refresh() {
            const latest = new Map<Element, string>();
            for (const node of document.querySelectorAll(selector)) {
              latest.set(
                node,
                JSON.stringify(fields.map((k) => node.getAttribute(k))),
              );
            }
            let recycled = false;
            for (const [node, key] of keys) {
              if (node.isConnected && latest.get(node) !== key) {
                recycled = true;
                break;
              }
            }
            keys = latest;
            return recycled;
          }
          refresh();
          return refresh;
        });
        this.frames.set(frame, next);
      }),
    );
    return changed;
  }
}
class Memory {
  keys = new RecordKeys();
  refs = new Map<string, number>();
  previous: string[] = [];
  previousRows: Row[] = [];
  cached?: { key: string; text: string };
}
export class Engine {
  private browser?: Browser;
  private current?: Page;
  private tabs = new WeakMap<Page, Memory>();
  private next = 0;
  private cursors = 0;
  private watches = new WeakMap<Page, LiveView>();
  private observers = new Set<AbortController>();
  private reader?: AbortController;
  private async readOutsideQueue(raw: unknown, signal?: AbortSignal) {
    const controller = (this.reader = new AbortController());
    try {
      const task = validate(raw);
      if (task.op !== "parallel_read") return failed("Invalid read");
      return await this.record(
        task,
        signal
          ? AbortSignal.any([signal, controller.signal])
          : controller.signal,
      );
    } catch {
      return failed("Invalid read");
    } finally {
      this.reader = undefined;
    }
  }
  async observe(s: Observe, signal: AbortSignal): Promise<Reply> {
    const p = this.current;
    if (!p || p.isClosed()) return failed("Open a page before observing");
    const mem = this.tabs.get(p);
    let view = this.watches.get(p);
    if (!view) {
      view = new LiveView(() => ++this.cursors);
      this.watches.set(p, view);
    }
    const abort = new AbortController();
    this.observers.add(abort);
    try {
      return await view.sample(
        p,
        s,
        AbortSignal.any([signal, abort.signal]),
        async () => {
          const tree = (await p.ariaSnapshotJSON({ mode: "ai" })) as Node[];
          return lines(
            flatten(tree, (key) => mem?.refs.get(key) ?? 0),
            s.focus,
          );
        },
        () => this.current === p && this.tabs.get(p) === mem,
      );
    } catch {
      return failed("Observation interrupted. Start a fresh observation.");
    } finally {
      this.observers.delete(abort);
    }
  }
  private tail = Promise.resolve();
  private history: {
    op: string;
    ms: number;
    tokens: number;
    status: string;
  }[] = [];
  private totals = {
    cacheHits: 0,
    actions: 0,
    verified: 0,
    errors: 0,
    tokens: 0,
  };
  private active?: AbortController;
  private generation = 0;
  private readonly network: NetworkActions;
  private readonly controls: Controls;
  private readonly files = new FileActions();
  private detach?: () => void;
  constructor(
    private options: BrowserOptions & {
      borrowed?: boolean;
      context?: BrowserContext;
      initialPage?: Page;
      tokenAccounting?: "exact" | "upper-bound";
      headed?: boolean;
      allowEval?: boolean;
      timeout?: number;
      /** Install a missing managed Chromium on first use. Local callers only. */
      autoInstall?: boolean;
    } = {},
  ) {
    this.network = new NetworkActions({ allowRoutes: options.allowRoutes });
    this.controls = new Controls(options.artifactsDir);
  }
  get capabilities() {
    return {
      evaluation: this.options.allowEval === true,
      routes: this.options.allowRoutes === true,
      recording: !!this.options.artifactsDir,
    };
  }
  /** Run trusted Node code on the selected tab, ordered with queued writes. */
  withPage<T>(work: (page: Page) => Promise<T>): Promise<T> {
    const generation = this.generation;
    const result = this.tail.then(async () => {
      if (this.generation !== generation) throw Error("Cancelled");
      return work(await this.page());
    });
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  /** @internal Prepare one untouched page before the first command. */
  async prime() {
    await this.page();
  }
  /** @internal */
  get ready() {
    return (
      !!this.current &&
      !this.current.isClosed() &&
      this.current.url() === "about:blank"
    );
  }
  /** @internal The browser a client must install before asking again. */
  missing?: Pick<LaunchError, "browser" | "headed">;
  private async page(signal?: AbortSignal) {
    if (this.options.context ? !this.current : !this.browser?.isConnected()) {
      let ctx = this.options.context;
      if (!ctx) {
        const { browser, context, origin } = settings(this.options);
        this.missing = undefined;
        this.browser = await launchBrowser(
          browser,
          {
            headless: !this.options.headed,
            ...(browser === "chromium"
              ? {
                  args: process.env.WEBPILOT_WEBMCP
                    ? ["--enable-features=WebMCP"]
                    : [],
                  executablePath: process.env.WP_CHROMIUM,
                }
              : {}),
          },
          { install: this.options.autoInstall, signal },
        ).catch((error) => {
          if (error instanceof LaunchError && error.reason === "missing")
            this.missing = { browser: error.browser, headed: error.headed };
          throw error;
        });
        try {
          ctx = await this.browser.newContext(context);
          if (origin) await ctx.grantPermissions(["geolocation"], { origin });
        } catch (err) {
          await this.browser.close();
          throw err;
        }
      }
      if (!this.options.borrowed)
        ctx.setDefaultTimeout(this.options.timeout ?? 5000);
      const tracked = new WeakMap<Page, (frame: Frame) => void>();
      if (
        this.options.initialPage &&
        (this.options.initialPage.isClosed() ||
          this.options.initialPage.context() !== ctx)
      )
        throw new Problem("Invalid initial page");
      const track = (p: Page) => {
        if (tracked.has(p)) return;
        this.tabs.set(p, new Memory());
        const navigate = (f: Frame) => {
          if (f === p.mainFrame()) {
            this.watches.delete(p);
            void this.tabs.get(p)?.keys.reset();
            this.tabs.set(p, new Memory());
          }
        };
        tracked.set(p, navigate);
        p.on("framenavigated", navigate);
      };
      ctx.on("page", track);
      if (this.options.borrowed) {
        for (const page of ctx.pages()) track(page);
        this.detach = () => {
          ctx.off("page", track);
          for (const page of ctx.pages()) {
            const navigate = tracked.get(page);
            if (navigate) page.off("framenavigated", navigate);
            void this.tabs.get(page)?.keys.reset();
          }
        };
      }
      if (this.options.initialPage) {
        const first = this.options.initialPage;
        this.options.initialPage = undefined;
        track(first);
        this.current = first;
      } else this.current = await ctx.newPage();
    }
    if (!this.current || this.current.isClosed()) {
      if (this.options.borrowed) throw new Problem("Borrowed tab closed");
      const ctx = this.options.context ?? this.browser!.contexts()[0];
      this.current = ctx.pages()[0] ?? (await ctx.newPage());
    }
    return this.current;
  }
  async close() {
    this.reader?.abort();
    for (const c of this.observers) c.abort();
    this.detach?.();
    await Promise.allSettled([this.network.close(), this.controls.close()]);
    if (!this.options.borrowed) await this.options.context?.close();
    await this.browser?.close();
    this.current = undefined;
    this.browser = undefined;
  }
  cancel() {
    for (const c of this.observers) c.abort();
    this.reader?.abort();
    this.generation++;
    this.active?.abort();
  }
  request(
    raw: unknown,
    signal?: AbortSignal,
    progress?: (index: number, op: string, status: string) => void,
  ): Promise<Reply> {
    return this.enqueue(raw, signal, progress);
  }
  /** @internal The SDK owns the private parsed copy. Wire requests always go through request. */
  requestValidated(step: Step, signal?: AbortSignal) {
    return this.enqueue(step, signal, undefined, step);
  }
  private enqueue(
    raw: unknown,
    signal?: AbortSignal,
    progress?: (index: number, op: string, status: string) => void,
    parsed?: Step,
  ): Promise<Reply> {
    if ((raw as { op?: unknown })?.op === "observe") {
      try {
        const s = validate(raw);
        if (s.op === "observe")
          return this.observe(s, signal ?? new AbortController().signal);
      } catch {
        return Promise.resolve(failed("Invalid observation"));
      }
    }
    // Only isolated GET workers may bypass a busy input queue.
    if (
      (raw as { op?: unknown })?.op === "parallel_read" &&
      this.current &&
      !this.current.isClosed() &&
      !this.reader &&
      !signal?.aborted
    )
      return this.readOutsideQueue(raw, signal);
    const generation = this.generation;
    const run = async () => {
      if (generation !== this.generation || signal?.aborted)
        return failed("Cancelled before execution");
      const abort = (this.active = new AbortController());
      const stop = () => abort.abort();
      signal?.addEventListener("abort", stop, { once: true });
      try {
        if ((raw as { op?: string })?.op === "run") {
          const steps = batch((raw as { steps: unknown }).steps);
          const log: string[] = [];
          for (const step of steps) {
            if (abort.signal.aborted)
              return {
                status: "unconfirmed" as const,
                text: "Cancelled. Inspect state before retrying.",
              };
            const r = await this.record(step, abort.signal);
            progress?.(log.length + 1, step.op, r.status);
            log.push(
              log.length + 1 + " " + step.op + " " + r.status + " " + r.text,
            );
            if (r.status === "failed" || r.status === "unconfirmed")
              return { ...r, text: log.join("\n") };
          }
          return ok(log.join("\n"));
        }
        return await this.record(parsed ?? validate(raw), abort.signal);
      } catch (e) {
        return failed(
          e instanceof z.ZodError
            ? "Invalid arguments"
            : e instanceof Error
              ? clean(e.message).slice(0, 120)
              : "Invalid request",
        );
      } finally {
        this.active = undefined;
        signal?.removeEventListener("abort", stop);
      }
    };
    const result = this.tail.then(run);
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  private async record(s: Step, signal: AbortSignal): Promise<Reply> {
    const start = performance.now();
    let result: Reply;
    try {
      result = await this.execute(s, signal);
    } catch (e) {
      const message = String(e);
      result =
        e instanceof Problem || e instanceof LaunchError
          ? failed(e.message)
          : message.includes("strict mode violation")
            ? failed(
                "Ambiguous target. Inspect the snapshot and choose one ref.",
              )
            : signal.aborted
              ? { status: "unconfirmed", text: "Cancelled. Check state." }
              : message.includes("Timeout") || message.includes("timeout")
                ? {
                    status: "unconfirmed",
                    text: "Timeout. Check state before retrying.",
                  }
                : failed(
                    "Operation failed. Refresh the snapshot and check arguments.",
                  );
    }
    const tokens =
        this.options.tokenAccounting === "upper-bound" ||
        result.text.length > 65536
          ? Buffer.byteLength(result.text)
          : count(result.text),
      ms = Math.round(performance.now() - start);
    this.history.push({ op: s.op, ms, tokens, status: result.status });
    if (this.history.length > 100) this.history.shift();
    this.totals.actions++;
    this.totals.tokens += tokens;
    if (result.status === "verified") this.totals.verified++;
    if (["failed", "unconfirmed"].includes(result.status)) this.totals.errors++;
    return result;
  }
  private async read(p: Page) {
    const mem = this.tabs.get(p)!;
    const [tree, recycled] = await Promise.all([
      p.ariaSnapshotJSON({ mode: "ai" }) as Promise<Node[]>,
      mem.keys.changed(p),
    ]);
    if (recycled) {
      mem.refs.clear();
      mem.previousRows = [];
    }
    if (this.tabs.get(p) !== mem)
      throw new Problem("Page changed. Take a new snapshot.");
    const refs = new Map<string, number>();
    const rows = flatten(tree, (key) => {
      const id = mem.refs.get(key) ?? ++this.next;
      refs.set(key, id);
      return id;
    });
    mem.refs = refs;
    return rows;
  }
  private async snapshot(p: Page, v: View = {}) {
    const mem = this.tabs.get(p)!;
    const [rows, rawTitle] = await Promise.all([this.read(p), p.title()]);
    if (this.tabs.get(p) !== mem)
      throw new Problem("Page changed. Take a new snapshot.");
    const title = clean(rawTitle) || "Untitled";
    const all = rows.map(render);
    const changes = delta(mem.previous, all);
    mem.previous = all;
    mem.previousRows = rows;
    if (v.full) return ok([title, ...all].join("\n"));
    if (v.diff) return ok(pack(title, changes, v.budget ?? 300));
    const key = JSON.stringify([title, v, all]);
    if (mem.cached?.key === key) {
      this.totals.cacheHits++;
      return ok(mem.cached.text);
    }
    let boost: number[] = [];
    if (v.rank && v.focus)
      try {
        boost = await localRank(v.focus, rows);
      } catch {
        throw new Problem("Local ranking unavailable. Retry without rank.");
      }
    const items = lines(rows, v.focus, boost);
    const text = pack(title, items, v.budget ?? 300, rows.length);
    if (key.length < 250000) mem.cached = { key, text };
    return ok(text);
  }
  private async ref(p: Page, id: number, recover = false) {
    const mem = this.tabs.get(p)!;
    const rows = await this.read(p);
    let row = rows.find((r) => r.id === id);
    if (!row && recover && this.tabs.get(p) === mem) {
      const previous = mem.previousRows.find((r) => r.id === id);
      if (previous?.label) {
        const same = (r: Row) =>
          r.role === previous.role &&
          r.label === previous.label &&
          r.context === previous.context &&
          r.state === previous.state;
        const candidates = rows.filter(same);
        if (
          mem.previousRows.filter(same).length === 1 &&
          candidates.length === 1 &&
          previous.role !== "link"
        )
          row = candidates[0];
      }
    }
    if (!row?.ref) throw new Problem("Stale reference. Take a new snapshot.");
    return p.getByRef(row.ref);
  }
  private async locate(
    p: Page,
    s: { elementId?: number; name?: string; role?: string; recover?: boolean },
  ) {
    if (s.elementId) return this.ref(p, s.elementId, s.recover);
    return s.role
      ? p.getByRole(roleOf(s.role), { name: s.name, exact: true })
      : p.getByText(s.name!, { exact: true });
  }
  // URL transitions are browser events, not DOM mutations. Avoid injecting a
  // renderer observer, including on delayed hash and history transitions.
  private async destination(
    page: Page,
    expected: URL,
    deadline: number,
    stableMs: number,
    signal: AbortSignal,
  ): Promise<Reply> {
    const uncertain: Reply = {
      status: "unconfirmed",
      text: "Destination not confirmed. Inspect before retrying.",
    };
    const remaining = deadline - performance.now();
    if (remaining <= 0 || signal.aborted || page.isClosed()) return uncertain;
    try {
      // A string matcher would interpret literal asterisks as globs.
      await page.waitForURL((url) => url.href === expected.href, {
        waitUntil: "domcontentloaded",
        timeout: remaining,
        signal,
      });
      if (page.url() !== expected.href || signal.aborted || page.isClosed())
        return uncertain;
      if (stableMs) {
        const until = performance.now() + stableMs;
        if (until > deadline) return uncertain;
        const stable = await new Promise<boolean>((resolve) => {
          const finish = (matched: boolean) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", stop);
            page.off("close", stop);
            page.off("crash", stop);
            page.off("framenavigated", moved);
            page.off("domcontentloaded", stop);
            resolve(matched);
          };
          // WebKit can report one history change twice. Only a different URL
          // or a newly loaded document counts as leaving the destination.
          const moved = (frame: Frame) => {
            if (frame === page.mainFrame() && page.url() !== expected.href)
              finish(false);
          };
          const stop = () => finish(false);
          // Node may dispatch a timer a fraction of a millisecond early.
          const tick = () => {
            const left = until - performance.now();
            if (left <= 0) finish(true);
            else timer = setTimeout(tick, Math.ceil(left));
          };
          let timer = setTimeout(tick, stableMs);
          signal.addEventListener("abort", stop, { once: true });
          page.on("close", stop);
          page.on("crash", stop);
          page.on("framenavigated", moved);
          page.on("domcontentloaded", stop);
        });
        if (!stable) return uncertain;
      }
      if (
        !signal.aborted &&
        !page.isClosed() &&
        page.url() === expected.href &&
        performance.now() <= deadline
      )
        return verified(expected.origin + expected.pathname);
    } catch {
      // Never replay a potentially committed action after an interruption.
    }
    return uncertain;
  }
  private async condition(p: Page, x: Expect) {
    if (typeof x === "string")
      return async () =>
        p
          .getByText(x, { exact: true })
          .filter({ visible: true })
          .first()
          .isVisible();
    if ("heading" in x)
      return async () =>
        p
          .getByRole("heading", { name: x.heading, exact: true })
          .first()
          .isVisible();
    if ("url" in x) {
      const expected = urlFor(x.url);
      return async () => p.url() === expected;
    }
    if ("field" in x) {
      const l = await this.ref(p, x.field);
      return async () => (await l.inputValue({ timeout: 200 })) === x.value;
    }
    if ("checked" in x) {
      const l = await this.ref(p, x.checked);
      return async () => (await l.isChecked({ timeout: 200 })) === x.is;
    }
    if ("count" in x)
      return async () =>
        (await p.getByRole(roleOf(x.role)).count()) === x.count;
    return async () => false;
  }
  private async execute(s: Step, signal: AbortSignal): Promise<Reply> {
    if (s.op === "stats") {
      const a = this.history.map((x) => x.ms);
      return ok(
        JSON.stringify({
          ...this.totals,
          p50ms: percentile(a, 0.5),
          p95ms: percentile(a, 0.95),
        }),
      );
    }
    if (s.op === "history") return ok(JSON.stringify(this.history.slice(-10)));
    if (s.op === "close") {
      await this.close();
      return ok("Closed");
    }
    const p = await this.page(signal);
    signal.throwIfAborted();
    const pages = p.context().pages();
    switch (s.op) {
      case "upload":
      case "download":
      case "pdf":
      case "dialog":
        return this.files.run(
          p,
          s,
          s.timeout ?? this.options.timeout ?? 5000,
          signal,
        );
      case "network":
      case "console":
      case "wait_response":
      case "route":
      case "unroute":
        return this.network.run(
          p,
          s,
          ("timeout" in s ? s.timeout : undefined) ??
            this.options.timeout ??
            5000,
          signal,
        );
      case "resize":
      case "media":
      case "location":
      case "trace":
      case "video":
      case "pointer":
      case "keyboard":
        return this.controls.run(p, s, signal);
      case "observe":
        return this.observe(s, signal);
      case "execute":
        return this.execute(
          {
            op: "fill_form",
            groups: [
              {
                fields: Object.entries(s.fields).map(([label, value]) => ({
                  label,
                  value: typeof value === "object" ? value.select : value,
                  kind:
                    typeof value === "object"
                      ? ("select" as const)
                      : typeof value === "boolean"
                        ? ("checkbox" as const)
                        : ("text" as const),
                })),
                until: s.until,
              },
            ],
            timeout: s.timeout,
          },
          signal,
        );
      case "fill_form":
      case "parallel_read":
      case "gesture":
      case "drag":
      case "site_call":
      case "site_tools": {
        const memory = this.tabs.get(p);
        let pinned: Row[] | undefined;
        return plan(
          p,
          s,
          signal,
          async (id) => {
            if (s.op !== "fill_form") return this.ref(p, id);
            pinned ??= await this.read(p);
            const ref = pinned.find((row) => row.id === id)?.ref;
            if (!ref) throw new Problem("Stale reference");
            return p.getByRef(ref);
          },
          async (pinnedOnly = false) => {
            if (
              this.tabs.get(p) !== memory ||
              (await memory!.keys.changed(p, pinnedOnly))
            ) {
              memory!.refs.clear();
              memory!.previousRows = [];
              throw Error("Page changed");
            }
          },
          this.options.timeout ?? 5000,
        );
      }
      case "snapshot":
        return this.snapshot(p, s);
      case "tabs":
        return ok(
          pages
            .map(
              (t, i) =>
                (t === p ? "*" : "") + i + " " + new URL(t.url()).origin,
            )
            .join("\n"),
        );
      case "tab":
        if (!pages[s.index]) throw new Problem("Unknown tab");
        this.current = pages[s.index];
        await this.current.bringToFront();
        return this.snapshot(this.current);
      case "closetab":
        if (pages.length === 1) throw new Problem("Cannot close the only tab");
        await p.close();
        this.current = pages.find((x) => x !== p);
        return ok("Tab closed");
      case "newtab": {
        const url = s.url ? urlFor(s.url) : null;
        const next = (this.current = await p.context().newPage());
        if (url)
          await next.goto(url, { waitUntil: "domcontentloaded", signal });
        return this.snapshot(next);
      }
      case "screenshot":
        return {
          ...ok("PNG"),
          image: (await p.screenshot({ fullPage: s.fullPage })).toString(
            "base64",
          ),
        };
      case "eval": {
        if (!this.options.allowEval) throw new Problem("Evaluation disabled");
        const deadline = AbortSignal.any([
          signal,
          AbortSignal.timeout(this.options.timeout ?? 5000),
        ]);
        const stop = () => void p.close().catch(() => {});
        deadline.addEventListener("abort", stop, { once: true });
        try {
          deadline.throwIfAborted();
          const output =
            JSON.stringify(await p.evaluate(s.expression)) ?? "undefined";
          if (Buffer.byteLength(output) > 65536)
            return {
              status: "unconfirmed",
              text: "Expression completed. Output exceeds 64 KiB.",
            };
          return ok(output);
        } catch {
          return {
            status: "unconfirmed",
            text: deadline.aborted
              ? "Evaluation interrupted. Closing the tab."
              : "Evaluation failed. Inspect state before retrying.",
          };
        } finally {
          deadline.removeEventListener("abort", stop);
        }
      }
      case "source":
        if (!this.options.allowEval) throw new Problem("Source disabled");
        return ok(await p.content());
      case "scroll":
        await p.evaluate(({ direction, amount }) => {
          if (direction === "top" || direction === "bottom")
            window.scrollTo(
              0,
              direction === "top" ? 0 : document.body.scrollHeight,
            );
          else
            window.scrollBy(
              0,
              (direction === "up" ? -1 : 1) * (amount ?? 1) * innerHeight,
            );
        }, s);
        return this.snapshot(p, { diff: true });
      case "extract": {
        const root = s.selector ? p.locator(s.selector) : p.locator("body");
        // Avoid waiting for an element handle when one exact text target is
        // already mounted. Playwright still owns selector and shadow semantics.
        // For missing or ambiguous targets preserve the usual strict wait.
        const ready =
          !s.type || s.type === "text"
            ? !s.selector
              ? await p
                  .evaluate(() =>
                    document.body?.tagName === "BODY" &&
                    document.querySelectorAll("body").length === 1
                      ? document.body.innerText.split("\n")
                      : undefined,
                  )
                  .catch(() => undefined)
              : ((await mountedText(p, s.selector, signal)) ??
                (await root
                  .evaluateAll((nodes) =>
                    nodes.length === 1
                      ? (nodes[0] as HTMLElement).innerText?.split("\n")
                      : undefined,
                  )
                  .catch(() => undefined)))
            : undefined;
        const values =
          ready ??
          (await root.evaluate(
            (el, { type }) => {
              switch (type) {
                case "links":
                  return Array.from(el.querySelectorAll("a[href]"), (a) =>
                    [
                      (a as HTMLElement).innerText,
                      (a as HTMLAnchorElement).href,
                    ].join(" "),
                  );
                case "tables":
                  return Array.from(el.querySelectorAll("tr"), (tr) =>
                    Array.from(tr.cells, (c) => c.innerText).join(" | "),
                  );
                case "forms":
                  return Array.from(
                    el.querySelectorAll("input,textarea,select"),
                    (e) =>
                      [
                        e.tagName,
                        e.getAttribute("name"),
                        e.getAttribute("type"),
                      ].join(" "),
                  );
                case "meta":
                  return [
                    document.title,
                    document.querySelector<HTMLMetaElement>(
                      "meta[name=description]",
                    )?.content ?? "",
                  ];
                default:
                  return (el as HTMLElement).innerText.split("\n");
              }
            },
            { type: s.type },
          ));
        const filtered = values
          .map(clean)
          .filter(
            (x) =>
              x &&
              (!s.focus || x.toLowerCase().includes(s.focus.toLowerCase())),
          )
          .slice(0, s.limit ?? 1000);
        return ok(
          s.full
            ? filtered.join("\n")
            : clip(filtered.join("\n"), s.budget ?? 300),
        );
      }
    }
    const timeout = s.timeout ?? this.options.timeout ?? 5000;
    const deadline = performance.now() + timeout;
    const x = s.expect;
    const download = x && typeof x === "object" && "download" in x;
    const check = x ? await this.condition(p, x) : undefined;
    const navigation = [
      "navigate",
      "refresh",
      "back",
      "forward",
      "wait",
    ].includes(s.op);
    if (check && !navigation && (await check()))
      throw new Problem("Already satisfied. No action performed.");
    const target =
      s.op === "type" ||
      s.op === "check" ||
      s.op === "hover" ||
      s.op === "click" ||
      s.op === "select"
        ? await this.locate(p, s)
        : undefined;
    let downloaded = false;
    const onDownload = (item: Download) => {
      void item.failure().then(
        (error) => {
          downloaded = error === null;
        },
        () => {},
      );
    };
    if (download) p.on("download", onDownload);
    try {
      signal.throwIfAborted();
      if (performance.now() >= deadline)
        throw new Problem("Deadline expired before dispatch.");
      const opts = {
        timeout: Math.max(1, deadline - performance.now()),
        signal,
      };
      switch (s.op) {
        case "navigate":
          await p.goto(urlFor(s.url), {
            ...opts,
            waitUntil: "domcontentloaded",
          });
          break;
        case "refresh":
          await p.reload({ ...opts, waitUntil: "domcontentloaded" });
          break;
        case "back":
          await p.goBack({ ...opts, waitUntil: "domcontentloaded" });
          break;
        case "forward":
          await p.goForward({ ...opts, waitUntil: "domcontentloaded" });
          break;
        case "click":
          // URL verification owns the lifecycle wait. Dispatch only once.
          await target!.click(
            x && typeof x === "object" && "url" in x
              ? { ...opts, noWaitAfter: true }
              : opts,
          );
          break;
        case "type":
          if (s.clearFirst === false)
            await target!.pressSequentially(s.text, opts);
          else await target!.fill(s.text, opts);
          break;
        case "select":
          await target!.selectOption({ label: s.value }, opts);
          break;
        case "hover":
          await target!.hover(opts);
          break;
        case "check":
          await target!.check(opts);
          break;
        case "press":
          await p.keyboard.press(s.key);
          break;
      }
      if (x && typeof x === "object" && "url" in x)
        return this.destination(
          p,
          new URL(urlFor(x.url)),
          deadline,
          s.stableMs ?? 0,
          signal,
        );
      if (check) {
        const end = deadline;
        const stableMs =
          s.stableMs ?? (typeof x === "string" && !navigation ? 300 : 0);
        let since: number | undefined;
        do {
          signal.throwIfAborted();
          const rev = await revision(p).catch(() => -1);
          const matched = download ? downloaded : await check();
          const now = performance.now();
          if (matched) since ??= now;
          else if (since !== undefined)
            return {
              status: "unconfirmed",
              text: "The expected change disappeared. Inspect before retrying.",
            };
          if (since !== undefined && now - since >= stableMs && now <= end)
            return verified(
              download
                ? "Download completed"
                : typeof x === "string"
                  ? clean(x)
                  : "Condition met",
            );
          await wake(
            p,
            rev,
            Math.min(
              end - now,
              since === undefined ? 65 : Math.min(20, stableMs - now + since),
            ),
            signal,
          );
        } while (performance.now() < end);
        return {
          status: "unconfirmed",
          text: "Expected change not observed. Inspect before retrying.",
        };
      }
      if (s.op === "navigate" && s.snapshot === false)
        return ok("DOMContentLoaded");
      if (navigation) return this.snapshot(p, s.op === "navigate" ? s : {});
      if (s.op === "type" || s.op === "select" || s.op === "check")
        return ok("Action dispatched");
      return this.snapshot(p, { diff: true });
    } finally {
      p.off("download", onDownload);
    }
  }
}
