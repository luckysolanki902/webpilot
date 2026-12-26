import { z } from "zod";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, stat } from "node:fs/promises";
import { join, basename } from "node:path";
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
type Recording = { page: Page; path: string; id: string };
export class Controls {
  private active = new Map<"trace" | "video", Recording>();
  private directory?: Promise<string>;
  private recordings = 0;
  constructor(private readonly dir?: string) {}
  async close() {
    await Promise.allSettled(
      Array.from(this.active.keys(), (kind) => this.stop(kind)),
    );
  }
  private async stop(kind: "trace" | "video"): Promise<Reply> {
    const rec = this.active.get(kind);
    if (!rec) return failed("Recording is not active");
    this.active.delete(kind);
    if (kind === "trace")
      await rec.page.context().tracing.stop({ path: rec.path });
    else await rec.page.screencast.stop();
    const bytes = (await stat(rec.path)).size;
    if (!bytes) return failed("Empty recording");
    return ok(JSON.stringify({ artifact: rec.id, bytes }));
  }
  async run(page: Page, s: ControlStep, signal: AbortSignal): Promise<Reply> {
    switch (s.op) {
      case "video":
      case "trace": {
        if (!this.dir)
          return failed("Set artifactsDir or --artifacts to enable recording");
        if (s.action === "stop") return this.stop(s.op);
        if (this.active.has(s.op)) return failed("Recording already active");
        if (this.recordings >= 32) return failed("Recording limit reached");
        this.directory ??= mkdir(this.dir, {
          recursive: true,
          mode: 0o700,
        }).then(() => mkdtemp(join(this.dir!, "wp-")));
        const dir = await this.directory;
        const name = randomUUID() + (s.op === "trace" ? ".zip" : ".webm");
        const path = join(dir, name);
        signal.throwIfAborted();
        if (s.op === "trace")
          await page.context().tracing.start({
            screenshots: true,
            snapshots: true,
            sources: false,
          });
        else await page.screencast.start({ path });
        this.active.set(s.op, { page, path, id: join(basename(dir), name) });
        this.recordings++;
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
