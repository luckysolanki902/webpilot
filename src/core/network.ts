import { randomBytes, createHmac } from "node:crypto";
import type {
  ConsoleMessage,
  ElementHandle,
  Page,
  Request,
  Response,
  Route,
} from "playwright";
import { z } from "zod";
import type { Reply } from "./engine.js";

const limit = 64;
const sensitive =
  /auth|bearer|password|passwd|cookie|session|token|secret|api.?key|private|credential|csrf|signature|forward|proxy|prototype|constructor|otp/i;
const endpoint = {
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  url: z
    .string()
    .max(2048)
    .refine((raw) => {
      if (
        raw.length > 2048 ||
        !/^https?:\/\/[^/]/.test(raw) ||
        /[\s\\*#]/.test(raw)
      )
        return false;
      const url = URL.parse(raw);
      return !!url && !url.username && !url.password;
    }),
};
const capture = {
  action: z.enum(["start", "read", "stop"]),
  limit: z.number().int().min(1).max(limit).optional(),
};
const status = z.number().int().min(200).max(599);
const publicField = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/)
  .refine((key) => !sensitive.test(key));
export const networkShapes = {
  network: capture,
  console: { ...capture, text: z.boolean().optional() },
  wait_response: {
    ...endpoint,
    click: z.string().min(1).max(512),
    status,
    project: z.array(publicField).min(1).max(8).optional(),
    timeout: z.number().int().positive().max(60000).optional(),
  },
  route: {
    ...endpoint,
    effect: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("block") }),
      z.strictObject({ type: z.literal("remove") }),
      z.strictObject({
        type: z.literal("mock"),
        status: status
          .refine((n) => n === 200 || n === 201 || n >= 400)
          .optional(),
        body: z
          .string()
          .max(16384)
          .refine((str) => {
            if (str.length > 16384) return false;
            try {
              JSON.parse(str);
              return true;
            } catch {
              return false;
            }
          }),
      }),
      z.strictObject({
        type: z.literal("headers"),
        headers: z
          .record(
            z
              .string()
              .regex(/^x-webpilot-[a-z][a-z0-9-]{0,23}$/)
              .refine((key) => !sensitive.test(key)),
            z.string().regex(/^[a-z0-9_-]{1,32}$/i),
          )
          .refine(
            (h) => Object.keys(h).length > 0 && Object.keys(h).length <= 4,
          ),
      }),
    ]),
  },
  unroute: {},
};
export type NetworkStep = {
  [
    K in keyof typeof networkShapes
  ]: keyof (typeof networkShapes)[K] extends never
    ? { op: K }
    : { op: K } & z.infer<z.ZodObject<(typeof networkShapes)[K]>>;
}[keyof typeof networkShapes];
type Rule = Extract<NetworkStep, { op: "route" }>;
type Wait = Extract<NetworkStep, { op: "wait_response" }>;

const failed = (text: string): Reply => ({ status: "failed", text });
const ok = (data: unknown): Reply => ({
  status: "ok",
  text: JSON.stringify(data),
});
const uncertain: Reply = {
  status: "unconfirmed",
  text: "Response unconfirmed. Inspect the result before retrying.",
};

// Text is opt-in in trusted sessions only. Suppress the entire line on high-risk matches.
function scrub(raw: string) {
  if (
    raw.length > 240 ||
    sensitive.test(raw) ||
    /[\x00-\x1F@\\/?&=]|[\w+-]{24}|\d{6}/.test(raw)
  )
    return "[redacted]";
  return raw;
}
type Event = Record<string, string | number | boolean>;
function buffer() {
  const rows: Event[] = [];
  let seen = 0;
  return {
    push(row: Event) {
      rows.push({ id: ++seen, ...row });
      if (rows.length > limit) rows.shift();
      return rows[rows.length - 1];
    },
    read(n = limit) {
      return ok({ seen, events: rows.slice(-n) });
    },
  };
}

function networkLog(page: Page) {
  const data = buffer();
  const key = randomBytes(32);
  const pending = new WeakMap<Request, Event>();
  function request(r: Request) {
    const url = URL.parse(r.url());
    if (!url || !/^https?:$/.test(url.protocol)) return;
    const row = data.push({
      method: /^[A-Z]{1,12}$/.test(r.method()) ? r.method() : "OTHER",
      origin: url.origin.slice(0, 256),
      // Group calls without keeping or disclosing path segments and query values.
      endpoint: createHmac("sha256", key)
        .update(url.origin + url.pathname)
        .digest("hex")
        .slice(0, 16),
      resource: r.resourceType(),
      outcome: "pending",
    });
    pending.set(r, row);
  }
  function response(r: Response) {
    const row = pending.get(r.request());
    if (row) {
      row.outcome = "response";
      row.status = r.status();
      row.serviceWorker = r.fromServiceWorker();
    }
  }
  function failure(r: Request) {
    const row = pending.get(r);
    if (row) row.outcome = "failed";
  }
  page
    .on("request", request)
    .on("response", response)
    .on("requestfailed", failure);
  return {
    read: data.read,
    stop() {
      page
        .off("request", request)
        .off("response", response)
        .off("requestfailed", failure);
    },
  };
}
function consoleLog(page: Page, includeText: boolean) {
  const data = buffer();
  function message(m: ConsoleMessage) {
    data.push({
      level: m.type(),
      line: m.location().lineNumber,
      ...(includeText ? { text: scrub(m.text()) } : {}),
    });
  }
  page.on("console", message);
  return {
    read: data.read,
    stop() {
      page.off("console", message);
    },
  };
}

// Only project named scalars from small, uncompressed responses of known length.
// Do not let a large or streaming body turn a status check into an unbounded read.
async function project(response: Response, keys: string[]) {
  const headers = response.headers();
  const length = headers["content-length"];
  if (
    !/^application\/json(?:\s*;|$)/i.test(headers["content-type"] ?? "") ||
    !/^\d{1,5}$/.test(length) ||
    Number(length) > 32768 ||
    headers["content-encoding"] ||
    headers["transfer-encoding"]
  )
    return;
  const bytes = await response.body();
  if (bytes.length !== Number(length)) return;
  const body: unknown = JSON.parse(bytes.toString());
  if (body === null || typeof body !== "object" || Array.isArray(body)) return;
  const fields: Record<string, unknown> = {};
  for (const key of keys) {
    if (!Object.hasOwn(body, key)) return;
    const value = (body as Record<string, unknown>)[key];
    if (value !== null && typeof value === "object") return;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return;
      fields[key] =
        Math.abs(value) >= 100000 || scrub(String(value)) === "[redacted]"
          ? "[redacted]"
          : value;
    } else fields[key] = typeof value === "string" ? scrub(value) : value;
  }
  return fields;
}

function fromMainFrame(page: Page, request: Request) {
  // Service workers and early navigation requests may have no initiating frame.
  try {
    return request.frame() === page.mainFrame();
  } catch {
    return false;
  }
}

async function waitResponse(
  page: Page,
  s: Wait,
  timeout: number,
  signal?: AbortSignal,
): Promise<Reply> {
  const url = new URL(s.url).href;
  let request: Request | undefined;
  // Responses to requests already in flight must not satisfy this action.
  function match(r: Request) {
    if (
      request ||
      r.method() !== s.method ||
      URL.parse(r.url())?.href !== url ||
      r.redirectedFrom()
    )
      return;
    if (fromMainFrame(page, r)) request = r;
  }
  let finish!: (value: Response | undefined) => void;
  const observed = new Promise<Response | undefined>((resolve) => {
    finish = resolve;
  });
  function response(r: Response) {
    if (request && r.request() === request)
      finish(URL.parse(r.url())?.href === url ? r : undefined);
  }
  function failure(r: Request) {
    if (request && r === request) cancel();
  }
  function cancel() {
    finish(undefined);
  }
  if (signal?.aborted) return failed("Cancelled before execution");
  const controller = new AbortController();
  const active = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  const timer = setTimeout(() => controller.abort(), s.timeout ?? timeout);
  const remaining = new Promise<undefined>((resolve) => {
    active.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  let button: ElementHandle | undefined;
  try {
    button = await page
      .getByRole("button", { name: s.click, exact: true })
      .elementHandle({ signal: active, timeout: 0 });
    // Pin one element across both clicks. A background call during a long
    // actionability check or a replacement button must not satisfy this operation.
    await button.click({ trial: true, signal: active, timeout: 0 });
    if (active.aborted || URL.parse(page.url())?.origin !== new URL(url).origin)
      return uncertain;
    page
      .on("request", match)
      .on("response", response)
      .on("requestfailed", failure)
      .on("close", cancel);
    await button.click({ signal: active, timeout: 0 });
    const result = await Promise.race([observed, remaining]);
    if (
      active.aborted ||
      !result ||
      result.status() !== s.status ||
      result.fromServiceWorker()
    )
      return uncertain;
    const fields = s.project
      ? await Promise.race([project(result, s.project), remaining])
      : undefined;
    if (active.aborted || (s.project && !fields)) return uncertain;
    return {
      status: "verified",
      text: JSON.stringify({ method: s.method, status: s.status, fields }),
    };
  } catch {
    return uncertain;
  } finally {
    clearTimeout(timer);
    controller.abort();
    page
      .off("request", match)
      .off("response", response)
      .off("requestfailed", failure)
      .off("close", cancel);
    await button?.dispose().catch(() => {});
  }
}

class Tab {
  network?: ReturnType<typeof networkLog>;
  console?: ReturnType<typeof consoleLog>;
  rules = new Map<string, { mock: boolean; remove: () => Promise<void> }>();
  constructor(
    readonly page: Page,
    readonly forget: () => void,
  ) {
    page.once("close", forget);
  }
  async reset() {
    await Promise.all(
      Array.from(this.rules, async ([key, rule]) => {
        if (!this.page.isClosed()) await rule.remove();
        this.rules.delete(key);
      }),
    );
  }
  async install(s: Rule, key: string, url: URL) {
    const effect = s.effect;
    const old = this.rules.get(key);
    if (effect.type === "remove") {
      if (!old) return failed("No matching route");
      await old.remove();
      this.rules.delete(key);
      return ok({ removed: 1 });
    }
    if (old || this.rules.size >= 8) return failed("Remove a route first");
    const matches = (u: URL) => u.href === url.href;
    const handle = async (route: Route, req: Request) => {
      // Never override an existing context policy for unrelated traffic.
      if (
        req.method() !== s.method ||
        !["xhr", "fetch"].includes(req.resourceType()) ||
        URL.parse(this.page.url())?.origin !== url.origin ||
        !fromMainFrame(this.page, req)
      )
        return route.fallback();
      if (effect.type === "block") return route.abort("blockedbyclient");
      if (effect.type === "headers") {
        const original = req.headers();
        // Playwright may copy header overrides on redirects. Never override
        // a request carrying explicit authorization or custom secret headers.
        if (Object.keys(original).some((k) => sensitive.test(k)))
          return route.abort("blockedbyclient");
        return route.fallback({ headers: { ...original, ...effect.headers } });
      }
      return route.fulfill({
        status: effect.status ?? 200,
        contentType: "application/json",
        body: effect.body,
      });
    };
    await this.page.route(matches, handle);
    this.rules.set(key, {
      mock: effect.type === "mock",
      remove: () => this.page.unroute(matches, handle),
    });
    return ok({ routes: this.rules.size });
  }
}

export class NetworkActions {
  private tabs = new Map<Page, Tab>();
  constructor(private readonly options: { allowRoutes?: boolean } = {}) {}
  async close() {
    await Promise.all(
      Array.from(this.tabs.values(), async (tab) => {
        tab.forget();
        // A concurrently closing page can reject unroute. Continue context teardown.
        await tab.reset().catch(() => {});
      }),
    );
  }
  async run(
    page: Page,
    s: NetworkStep,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<Reply> {
    const trusted = this.options.allowRoutes === true;
    if (
      !trusted &&
      (s.op === "route" ||
        s.op === "unroute" ||
        (s.op === "console" && s.text) ||
        (s.op === "wait_response" && s.project))
    )
      return failed("Requires a trusted standalone session");
    if (s.op === "wait_response" || s.op === "route") {
      const url = new URL(s.url);
      const key = s.method + " " + url.href;
      if (URL.parse(page.url())?.origin !== url.origin)
        return failed("Expected same-origin URL");
      if (s.op === "wait_response") {
        if (this.tabs.get(page)?.rules.get(key)?.mock)
          return failed("Remove the mock before verifying a response");
        return waitResponse(page, s, timeout, signal);
      }
    }
    let tab = this.tabs.get(page);
    if (!tab) {
      if (this.tabs.size >= 16) return failed("Too many active tabs");
      tab = new Tab(page, () => {
        page.off("close", tab!.forget);
        tab!.network?.stop();
        tab!.console?.stop();
        this.tabs.delete(page);
      });
      this.tabs.set(page, tab);
    }
    try {
      if (s.op === "route") {
        const url = new URL(s.url);
        return await tab.install(s, s.method + " " + url.href, url);
      }
      if (s.op === "unroute") {
        await tab.reset();
        return ok({ routes: 0 });
      }
      if (s.action === "start") {
        tab[s.op]?.stop();
        tab[s.op] =
          s.op === "network" ? networkLog(page) : consoleLog(page, !!s.text);
      }
      const log = tab[s.op];
      if (!log) return failed("Start capture first");
      if (s.action === "stop") {
        log.stop();
        tab[s.op] = undefined;
      }
      return log.read(s.limit);
    } finally {
      if (!tab.rules.size && !tab.network && !tab.console) tab.forget();
    }
  }
}
