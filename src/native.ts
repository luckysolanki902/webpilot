import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import type { Claim, JobStore } from "./backend/store.js";

export type NativeTask = {
  account: string;
  url: string;
  selector: string;
  expected?: string;
  fields?: Readonly<Record<string, string>>;
  timeoutMs?: number;
  stableMs?: number;
  maxBytes?: number;
};
export type NativeResult = {
  text: string;
  truncated: boolean;
  checked: number;
  queueMs: number;
  processingMs: number;
  acquireMs: number;
  openMs: number;
  readMs: number;
  fillMs: number;
};
export type NativeOptions = {
  capacity?: number;
  executablePath?: string;
  workerPath?: string;
  sandbox?: boolean;
  /** Loopback relay to a trusted gateway. Also enforce network isolation at the host. */
  proxy?: string;
  /** Two or fewer active HTML contexts. No WebGL or GPU compositing. */
  compactForms?: boolean;
};
export class NativeError extends Error {
  constructor(public readonly code: string) {
    super("Native browser operation: " + code);
  }
}
function invalid(): never {
  throw new NativeError("INVALID");
}
function limit(n: number, min: number, max: number) {
  if (!Number.isSafeInteger(n) || n < min || n > max) invalid();
  return n;
}
function prepare(task: NativeTask) {
  if (
    !task ||
    typeof task !== "object" ||
    typeof task.url !== "string" ||
    typeof task.selector !== "string" ||
    typeof task.account !== "string" ||
    !/^[a-z0-9._:-]{1,256}$/i.test(task.account) ||
    !task.selector.trim() ||
    task.selector.length > 2048 ||
    task.url.length > 8192 ||
    (task.expected !== undefined &&
      (typeof task.expected !== "string" || !task.expected.length)) ||
    (task.fields !== undefined &&
      (!task.fields ||
        typeof task.fields !== "object" ||
        Array.isArray(task.fields)))
  )
    invalid();
  let url: URL;
  try {
    url = new URL(task.url);
  } catch {
    invalid();
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    invalid();
  const fields = Object.entries(task.fields ?? {});
  if (
    fields.length > 32 ||
    (fields.length && !task.expected) ||
    fields.some(
      ([key, value]) =>
        !/^[a-z0-9._:-]{1,256}$/i.test(key) ||
        typeof value !== "string" ||
        !value.length ||
        value.length > 8192,
    )
  )
    invalid();
  return {
    account: task.account,
    url: url.href,
    selector: task.selector,
    expected: task.expected,
    fields,
    timeoutMs: limit(task.timeoutMs ?? 15000, 1, 60000),
    stableMs: limit(task.stableMs ?? 100, 0, 5000),
    maxBytes: limit(task.maxBytes ?? 4096, 16, 65536),
  };
}
const root = fileURLToPath(new URL("../", import.meta.url));
function executable() {
  if (process.env.WP_CHROMIUM) return process.env.WP_CHROMIUM;
  const require = createRequire(import.meta.url);
  const core = dirname(
    createRequire(require.resolve("playwright/package.json")).resolve(
      "playwright-core/package.json",
    ),
  );
  const rev = JSON.parse(
    readFileSync(join(core, "browsers.json"), "utf8"),
  ).browsers.find(
    (v: { name: string }) => v.name === "chromium-headless-shell",
  ).revision;
  const location = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const cache =
    location === "0"
      ? join(core, ".local-browsers")
      : location ||
        join(
          process.platform === "darwin"
            ? join(homedir(), "Library", "Caches")
            : process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
          "ms-playwright",
        );
  const host =
    process.platform === "darwin"
      ? process.arch === "arm64"
        ? "mac-arm64"
        : "mac-x64"
      : process.arch === "arm64"
        ? "linux-arm64"
        : "linux64";
  return resolve(
    cache,
    "chromium_headless_shell-" + rev,
    "chrome-headless-shell-" + host,
    "chrome-headless-shell",
  );
}
type Cookie = {
  domain: string;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires?: number;
  sameSite?: string;
  partitionKey?: unknown;
};
function scoped(cookies: Cookie[], url: URL) {
  if (!Array.isArray(cookies) || cookies.length > 128) invalid();
  return cookies
    .filter(
      (c) =>
        c.domain === url.hostname &&
        !c.partitionKey &&
        (!c.secure || url.protocol === "https:") &&
        (c.expires === undefined ||
          c.expires === -1 ||
          c.expires * 1000 > Date.now()),
    )
    .map(({ name, value, path, secure, httpOnly, sameSite, expires }) => ({
      name,
      value,
      url: url.origin + "/",
      path,
      secure,
      httpOnly,
      sameSite,
      ...(expires !== undefined && expires > 0 ? { expires } : {}),
    }));
}
type StorageSnapshot = { local: [string, string][]; databases: unknown[] };
type Wire = NativeResult & { cookies?: Cookie[]; storage?: StorageSnapshot };
const metrics = [
  "queueMs",
  "processingMs",
  "acquireMs",
  "openMs",
  "readMs",
  "fillMs",
] as const;
const errorCodes = new Set([
  "INVALID",
  "CANCELLED",
  "CLOSED",
  "FAILED",
  "UNCONFIRMED",
  "BUSY",
  "TIMEOUT",
]);
type Pending = {
  authorize?: (edit: boolean) => boolean;
  finish: (result?: Wire, error?: string) => void;
};
export class NativePool {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private next = 0;
  private closed = false;
  private readonly ended: Promise<void>;
  constructor(options: NativeOptions = {}) {
    const capacity = limit(
      options.capacity ?? (options.compactForms ? 2 : 4),
      1,
      options.compactForms ? 2 : 32,
    );
    const installed = join(root, "native-bin", "webpilot-engine");
    const worker =
      options.workerPath ??
      (existsSync(installed)
        ? installed
        : join(root, "native", "target", "release", "webpilot-engine"));
    if (
      options.proxy !== undefined &&
      (typeof options.proxy !== "string" ||
        !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(options.proxy) ||
        Number(options.proxy.split(":").at(-1)) > 65535)
    )
      invalid();
    const chrome = options.executablePath ?? executable();
    if (!isAbsolute(worker) || !isAbsolute(chrome)) invalid();
    if (!existsSync(worker) || !existsSync(chrome))
      throw new NativeError("UNAVAILABLE");
    const child = (this.child = spawn(
      worker,
      [
        chrome,
        String(capacity),
        options.sandbox === false ? "fixture-no-sandbox" : "sandbox",
        ...(options.proxy ? [options.proxy] : []),
        ...(options.compactForms ? ["compact-forms"] : []),
      ],
      {
        stdio: "pipe",
        env: { TMPDIR: process.env.TMPDIR, LANG: "en_US.UTF-8" },
      },
    ));
    this.ended = new Promise<void>((resolve) =>
      child.once("close", () => {
        this.stop();
        resolve();
      }),
    );
    child.on("error", () => this.stop());
    child.stdin.on("error", () => this.stop());
    child.stdout.on("error", () => this.stop());
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.closed) return;
      try {
        const msg = JSON.parse(line);
        if (msg.ready === true && msg.version === "5.0.0") return;
        const item = this.pending.get(msg.id);
        if (msg.authorize === true && item?.authorize) {
          let ok = false;
          try {
            ok = typeof msg.edit === "boolean" && item.authorize(msg.edit);
          } catch {
            /* Never grant on storage failure. */
          }
          child.stdin.write(
            JSON.stringify(ok ? { permit: msg.id } : { cancel: msg.id }) + "\n",
          );
          return;
        }
        if (!item || (!msg.error && typeof msg.result?.text !== "string"))
          throw Error();
        item.finish(msg.result, msg.error);
      } catch {
        this.stop();
      }
    });
  }
  get active() {
    return this.pending.size;
  }
  private stop() {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.pending.values())
      item.finish(undefined, "UNCONFIRMED");
    this.child.stdin.end();
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 4000);
    kill.unref();
    void this.ended.then(() => clearTimeout(kill));
  }
  private async dispatch(
    input: ReturnType<typeof prepare>,
    signal?: AbortSignal,
    cookies?: unknown[],
    authorize?: (edit: boolean) => boolean,
    storage?: StorageSnapshot | Record<string, never>,
  ): Promise<Wire> {
    if (this.closed) throw new NativeError("CLOSED");
    if (signal?.aborted) throw new NativeError("CANCELLED");
    if (this.pending.size >= 128) throw new NativeError("BUSY");
    const id = ++this.next;
    const line = JSON.stringify({ ...input, id, cookies, storage }) + "\n";
    if (
      Buffer.byteLength(line) > 131072 ||
      /[\ud800-\udfff]/u.test(input.selector) ||
      (input.expected && /[\ud800-\udfff]/u.test(input.expected)) ||
      input.fields.some(([, v]) => /[\ud800-\udfff]/u.test(v))
    )
      invalid();
    return new Promise((resolve, reject) => {
      const cancel = () => {
        if (!this.closed)
          this.child.stdin.write(JSON.stringify({ cancel: id }) + "\n");
      };
      const timer = setTimeout(() => this.stop(), input.timeoutMs + 9000);
      const finish = (result?: Wire, error?: string) => {
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (signal?.aborted) reject(new NativeError("CANCELLED"));
        else if (typeof error === "string" && errorCodes.has(error) && !result)
          reject(new NativeError(error));
        else if (
          error !== undefined ||
          !result ||
          !result.text ||
          typeof result.truncated !== "boolean" ||
          result.checked !== input.fields.length ||
          (input.expected && result.truncated) ||
          Buffer.byteLength(result.text) > input.maxBytes ||
          metrics.some((k) => !Number.isFinite(result[k]) || result[k] < 0) ||
          (cookies === undefined) !== (result.cookies === undefined) ||
          (storage === undefined) !== (result.storage === undefined) ||
          Object.keys(result).some(
            (k) =>
              ![
                ...metrics,
                "checked",
                "truncated",
                "text",
                "cookies",
                "storage",
              ].includes(k),
          )
        )
          reject(new NativeError("UNCONFIRMED"));
        else resolve(result);
      };
      this.pending.set(id, { finish, authorize });
      signal?.addEventListener("abort", cancel, { once: true });
      this.child.stdin.write(line);
    });
  }
  /** Independent fresh context. Only use trusted destinations and authorized drafts. */
  async run(task: NativeTask, signal?: AbortSignal): Promise<NativeResult> {
    return this.dispatch(prepare(task), signal);
  }
  /** Trusted backend only. The caller claims a single-origin account and supplies
   * an independent identity check. Never pass the claim to an agent. */
  async runClaim(
    store: JobStore,
    claim: Claim,
    task: Omit<NativeTask, "account"> & { expected: string },
    options: { enroll?: boolean; signal?: AbortSignal; storage?: "full" } = {},
  ): Promise<NativeResult> {
    const timeout = task?.timeoutMs ?? 15000;
    const leaseMs =
      Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 60000
        ? timeout + 10000
        : 30000;
    const adopted = store.adopt(claim, leaseMs);
    if (!adopted) throw new NativeError("CANCELLED");
    claim = adopted;
    try {
      const input = prepare({ ...task, account: claim.id });
      const url = new URL(input.url);
      const state = claim.state as
        | { native?: string; cookies?: Cookie[]; storage?: StorageSnapshot }
        | undefined;
      if (
        !input.expected ||
        (options.storage !== undefined && options.storage !== "full") ||
        (state !== undefined &&
          (state?.native !== url.origin ||
            !!state.storage !== !!options.storage)) ||
        (options.enroll && (state !== undefined || input.fields.length))
      )
        invalid();
      if (
        !options.enroll &&
        (!state?.cookies?.length || !scoped(state.cookies, url).length)
      )
        throw new NativeError("UNCONFIRMED");
      const left = claim.deadline - Date.now();
      if (left < 1) throw new NativeError("CANCELLED");
      input.timeoutMs = Math.min(left, input.timeoutMs);
      let attempted = false;
      const { cookies, storage, ...receipt } = await this.dispatch(
        input,
        options.signal,
        scoped(state?.cookies ?? [], url),
        (edit) => {
          if (options.signal?.aborted) return false;
          // Even a draft may trigger an autosave. A lost worker after this
          // point must leave an uncertain outcome, never a queued replay.
          if (edit && !attempted) {
            attempted = store.markAttempt(claim);
            return attempted;
          }
          return store.owns(claim);
        },
        options.storage === "full" ? (state?.storage ?? {}) : undefined,
      );
      if (
        options.storage === "full" &&
        (!storage ||
          !Array.isArray(storage.local) ||
          !Array.isArray(storage.databases))
      )
        throw new NativeError("UNCONFIRMED");
      if (!cookies?.length) throw new NativeError("UNCONFIRMED");
      const saved = scoped(cookies, url).map(({ url: _, ...c }) => ({
        ...c,
        domain: url.hostname,
      }));
      if (!saved.length) throw new NativeError("UNCONFIRMED");
      if (
        !store.complete(claim, receipt, {
          native: url.origin,
          cookies: saved,
          ...(storage ? { storage } : {}),
        })
      )
        throw new NativeError("CANCELLED");
      return receipt;
    } catch (error) {
      store.fail(claim, error instanceof NativeError ? error.code : "FAILED");
      throw error;
    }
  }
  async close() {
    this.stop();
    await this.ended;
  }
}
