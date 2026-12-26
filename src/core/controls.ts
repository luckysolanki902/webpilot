import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  lstat,
  readFile,
  readdir,
  realpath,
  unlink,
  writeFile,
  open,
} from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import { join, basename, dirname, resolve } from "node:path";
import type { Page } from "playwright";
import type { Reply } from "./engine.js";
import { viewport, geo } from "./browser.js";

const button = z.enum(["left", "middle", "right"]).optional();
const point = {
  x: z.number().min(0).max(16384),
  y: z.number().min(0).max(16384),
};
const move = { ...point, steps: z.number().int().min(1).max(100).optional() };
const delta = z.number().min(-16384).max(16384);
const record = { action: z.enum(["start", "stop"]) };
const note = z.string().min(1).max(128);
export const controlShapes = {
  pointer: {
    events: z
      .array(
        z.discriminatedUnion("action", [
          z.strictObject({
            action: z.literal("click"),
            ...point,
            button,
            count: z.number().int().min(1).max(3).optional(),
          }),
          z.strictObject({ action: z.literal("move"), ...move }),
          z.strictObject({ action: z.literal("wheel"), dx: delta, dy: delta }),
          z.strictObject({ action: z.literal("down"), button }),
          z.strictObject({ action: z.literal("up"), button }),
          z.strictObject({ action: z.literal("tap"), ...point }),
        ]),
      )
      .min(1)
      .max(64),
  },
  keyboard: {
    events: z
      .array(
        z.discriminatedUnion("action", [
          z.strictObject({ action: z.literal("press"), key: note }),
          z.strictObject({ action: z.literal("down"), key: note }),
          z.strictObject({ action: z.literal("up"), key: note }),
          z.strictObject({
            action: z.literal("insert"),
            text: z.string().max(4096),
          }),
        ]),
      )
      .min(1)
      .max(64),
  },
  resize: viewport.shape,
  media: {
    media: z.enum(["screen", "print"]).nullable().optional(),
    colorScheme: z
      .enum(["light", "dark", "no-preference"])
      .nullable()
      .optional(),
    reducedMotion: z.enum(["reduce", "no-preference"]).nullable().optional(),
    forcedColors: z.enum(["active", "none"]).nullable().optional(),
  },
  location: { geolocation: geo.nullable() },
  trace: record,
  video: record,
};
type ControlSchemas = typeof controlShapes;
type ControlStep = {
  [K in keyof ControlSchemas]: { op: K } & z.infer<
    z.ZodObject<ControlSchemas[K]>
  >;
}[keyof ControlSchemas];
function ok(text: string): Reply {
  return { status: "ok", text };
}
function failed(text: string): Reply {
  return { status: "failed", text };
}
const captureBytes = 32 * 1024 * 1024;
const sessionBytes = 4 * captureBytes;
const duration = 120_000;
const artifact =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(zip|webm)$/;
const marker = (file: string) => file + ".wp-recording";
const fingerprint = (id: string, st: Stats) =>
  JSON.stringify({
    version: 1,
    id,
    dev: st.dev,
    ino: st.ino,
    bytes: st.size,
    mtime: st.mtimeMs,
    ctime: st.ctimeMs,
  });
function owned(st: Stats) {
  return !process.getuid || st.uid === process.getuid();
}
async function rootDirectory(dir: string) {
  if (!dir) throw Error("Missing recording directory");
  const root = await lstat(resolve(dir));
  if (
    !root.isDirectory() ||
    !owned(root) ||
    (process.platform !== "win32" && root.mode & 0o022)
  )
    throw Error(
      "Choose an operator-owned directory without shared write access",
    );
  return realpath(resolve(dir));
}
async function privateDir(dir: string) {
  const st = await lstat(dir);
  return (
    st.isDirectory() &&
    owned(st) &&
    (process.platform === "win32" || !(st.mode & 0o077))
  );
}
// Return a preview. The closure only accepts the original immutable candidates,
// and rechecks ownership, identity, age and the completion marker on removal.
export async function planRecordingCleanup(
  artifactsDir: string,
  olderThanMs: number,
) {
  if (!Number.isSafeInteger(olderThanMs) || olderThanMs <= 0)
    throw Error("Expected a positive age in milliseconds");
  const root = await rootDirectory(artifactsDir);
  const cutoff = Date.now() - olderThanMs;
  const candidates: {
    id: string;
    path: string;
    fingerprint: string;
    bytes: number;
  }[] = [];
  async function inspect(dir: string, name: string) {
    const path = join(dir, name),
      id = join(basename(dir), name);
    const [file, stamp] = await Promise.all([lstat(path), lstat(marker(path))]);
    if (
      ![file, stamp].every(
        (st) =>
          st.isFile() &&
          st.nlink === 1 &&
          owned(st) &&
          (process.platform === "win32" || !(st.mode & 0o077)) &&
          st.mtimeMs <= cutoff,
      )
    )
      return;
    const expected = fingerprint(id, file);
    if (
      stamp.size !== Buffer.byteLength(expected) ||
      (await readFile(marker(path), "utf8")) !== expected
    )
      return;
    return { id, path, fingerprint: expected, bytes: file.size };
  }
  for (const sub of await readdir(root, { withFileTypes: true })) {
    if (!sub.isDirectory() || !/^wp-[a-zA-Z0-9]{6}$/.test(sub.name)) continue;
    const dir = join(root, sub.name);
    if (!(await privateDir(dir))) continue;
    for (const name of await readdir(dir)) {
      if (!artifact.test(name)) continue;
      const item = await inspect(dir, name).catch(() => undefined);
      if (item) candidates.push(item);
    }
  }
  return {
    artifacts: Object.freeze(candidates.map((c) => c.id)),
    bytes: candidates.reduce((n, c) => n + c.bytes, 0),
    async remove() {
      if ((await rootDirectory(root)) !== root)
        throw Error("Unexpected recording root");
      let removed = 0;
      for (const candidate of candidates) {
        const dir = dirname(candidate.path);
        if (!(await privateDir(dir).catch(() => false))) continue;
        const now = await inspect(dir, basename(candidate.path)).catch(
          () => undefined,
        );
        if (now?.fingerprint !== candidate.fingerprint) continue;
        await unlink(candidate.path);
        await unlink(marker(candidate.path));
        removed++;
      }
      return removed;
    },
  };
}

type Kind = "trace" | "video";
type Recording = {
  page: Page;
  path: string;
  id: string;
  expiresAt: number;
  deadline: NodeJS.Timeout;
  monitor: NodeJS.Timeout;
  done?: Promise<Reply>;
};
export class Controls {
  private active = new Map<Kind, Recording>();
  private directory?: Promise<string>;
  private generation = 0;
  private recordings = 0;
  private retained = 0;
  constructor(private readonly dir?: string) {}
  async close() {
    this.generation++;
    await Promise.allSettled(
      Array.from(this.active.keys(), (kind) => this.stop(kind)),
    );
  }
  private async stop(kind: Kind, discard = false): Promise<Reply> {
    const rec = this.active.get(kind);
    if (!rec) return failed("Recording is not active");
    if (rec.done) return rec.done;
    clearTimeout(rec.deadline);
    clearInterval(rec.monitor);
    rec.done = this.finish(
      kind,
      rec,
      discard || performance.now() >= rec.expiresAt,
    ).finally(() => this.active.delete(kind));
    return rec.done;
  }
  private async finish(
    kind: Kind,
    rec: Recording,
    discard: boolean,
  ): Promise<Reply> {
    let reserved = 0;
    try {
      if (kind === "trace")
        await rec.page
          .context()
          .tracing.stop(discard ? undefined : { path: rec.path });
      else await rec.page.screencast.stop();
      if (discard) throw Error();
      const handle = await open(
        rec.path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
      let info: Stats;
      try {
        const st = await handle.stat();
        if (
          !st.isFile() ||
          !owned(st) ||
          st.nlink !== 1 ||
          !st.size ||
          st.size > captureBytes ||
          st.size + this.retained > sessionBytes
        )
          throw Error();
        // Reserve synchronously so trace and video cannot both win the last space.
        reserved = st.size;
        this.retained += reserved;
        await handle.chmod(0o600);
        info = await handle.stat();
      } finally {
        await handle.close();
      }
      if (info.size !== reserved) throw Error();
      await writeFile(marker(rec.path), fingerprint(rec.id, info), {
        flag: "wx",
        mode: 0o600,
      });
      return ok(JSON.stringify({ artifact: rec.id, bytes: reserved }));
    } catch {
      this.retained -= reserved;
      await unlink(rec.path).catch(() => {});
      return failed(
        "Recording could not be retained. Check recording limits and storage.",
      );
    }
  }
  private watch(kind: Kind, page: Page, path: string, id: string) {
    const stop = () => {
      if (this.active.get(kind)?.path === path) void this.stop(kind, true);
    };
    const deadline = setTimeout(stop, duration).unref();
    // Browser implementations can buffer the entire artifact until stop().
    const monitor = setInterval(async () => {
      try {
        const file = await lstat(path);
        if (
          !file.isFile() ||
          file.size > captureBytes ||
          file.size + this.retained > sessionBytes
        )
          stop();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") stop();
      }
    }, 500).unref();
    this.active.set(kind, {
      page,
      path,
      id,
      expiresAt: performance.now() + duration,
      deadline,
      monitor,
    });
  }
  async run(page: Page, s: ControlStep, signal: AbortSignal): Promise<Reply> {
    switch (s.op) {
      case "video":
      case "trace": {
        if (!this.dir)
          return failed("Set artifactsDir or --artifacts to enable recording");
        if (s.action === "stop") return this.stop(s.op);
        if (this.active.has(s.op)) return failed("Recording already active");
        if (this.recordings >= 32 || this.retained >= sessionBytes)
          return failed("Recording limit reached");
        const generation = this.generation;
        this.directory ??= mkdir(this.dir, {
          recursive: true,
          mode: 0o700,
        })
          .then(() => rootDirectory(this.dir!))
          .then((root) => mkdtemp(join(root, "wp-")));
        const dir = await this.directory;
        if (generation !== this.generation)
          return failed("Recording session closed");
        const name = randomUUID() + (s.op === "trace" ? ".zip" : ".webm");
        const path = join(dir, name);
        signal.throwIfAborted();
        this.recordings++;
        try {
          if (s.op === "trace")
            await page.context().tracing.start({
              screenshots: true,
              snapshots: true,
              sources: false,
            });
          else await page.screencast.start({ path });
        } catch {
          await unlink(path).catch(() => {});
          return failed("Recording could not start");
        }
        this.watch(s.op, page, path, join(basename(dir), name));
        if (signal.aborted || generation !== this.generation)
          return this.stop(s.op, true);
        return ok("Recording started");
      }
      case "media": {
        const { op, ...opts } = s;
        await page.emulateMedia(opts);
        return ok("Media updated");
      }
      case "resize":
        await page.setViewportSize({ width: s.width, height: s.height });
        return ok("Viewport updated");
      case "location":
        await page.context().setGeolocation(s.geolocation);
        return ok("Coordinates updated. Origin permissions unchanged.");
      case "pointer":
      case "keyboard":
        break;
    }
    // Refuse unbalanced sequences before dispatch. Always release held inputs
    // if a later event fails or the caller cancels.
    const held = new Set<string>();
    const keyOf = (e: (typeof s.events)[number]) =>
      "key" in e ? e.key : "button" in e ? (e.button ?? "left") : "left";
    const size = page.viewportSize();
    for (const e of s.events) {
      if ("x" in e && size && (e.x >= size.width || e.y >= size.height))
        return failed("Outside viewport");
      if (e.action === "press" && e.key.includes("+")) {
        const chord = e.key.split("+");
        chord.pop();
        if (
          chord.some(
            (k) =>
              !["Alt", "Shift", "Meta", "Control", "ControlOrMeta"].includes(
                k,
              ) || held.has(k),
          )
        )
          return failed("Expected a modifier chord");
      }
      if (e.action === "down") {
        if (held.has(keyOf(e))) return failed("Duplicate input down");
        held.add(keyOf(e));
      } else if (e.action === "up" && !held.delete(keyOf(e)))
        return failed("Missing input down");
    }
    if (held.size) return failed("Missing input up");
    const release = (key: string) =>
      s.op === "pointer"
        ? page.mouse.up({ button: key as "left" | "middle" | "right" })
        : page.keyboard.up(key);
    try {
      for (const e of s.events) {
        signal.throwIfAborted();
        switch (e.action) {
          case "click":
            await page.mouse.click(e.x, e.y, {
              button: e.button,
              clickCount: e.count,
            });
            break;
          case "move":
            await page.mouse.move(e.x, e.y, { steps: e.steps });
            break;
          case "tap":
            await page.touchscreen.tap(e.x, e.y);
            break;
          case "wheel":
            await page.mouse.wheel(e.dx, e.dy);
            break;
          case "down":
            held.add(keyOf(e));
            if ("key" in e) await page.keyboard.down(e.key);
            else await page.mouse.down({ button: e.button });
            break;
          case "up":
            await release(keyOf(e));
            held.delete(keyOf(e));
            break;
          case "press": {
            const modifiers = e.key.split("+").slice(0, -1);
            for (const key of modifiers) held.add(key);
            await page.keyboard.press(e.key);
            for (const key of modifiers) held.delete(key);
            break;
          }
          case "insert":
            await page.keyboard.insertText(e.text);
            break;
        }
      }
      return ok("Input dispatched");
    } catch {
      return {
        status: "unconfirmed",
        text: "Input interrupted. Inspect state before retrying.",
      };
    } finally {
      for (const key of held) await release(key).catch(() => {});
    }
  }
}
