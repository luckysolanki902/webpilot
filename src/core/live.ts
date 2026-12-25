import type { Page } from "playwright";
import { PNG } from "pngjs";
import { setTimeout as sleep } from "node:timers/promises";
import { pack } from "./view.js";
import type { Reply } from "./engine.js";
import type { Step } from "./commands.js";

// A single observer per document. Only wakeups cross the process boundary.
// The renderer retains no mutation records, form values or screenshot data.
export function install() {
  let revision = 0;
  const listeners = new Set<() => void>();
  const surfaces = new WeakMap<Element, number>();
  let serial = 0;
  function notify() {
    revision++;
    for (const fn of listeners) fn();
  }
  const observer = new MutationObserver(notify);
  observer.observe(document, {
    subtree: true,
    attributes: true,
    childList: true,
    characterData: true,
  });
  const events = [
    "input",
    "change",
    "transitionend",
    "animationend",
    "scroll",
    "resize",
  ];
  for (const event of events)
    window.addEventListener(event, notify, { capture: true });
  return {
    revision: () => revision,
    surface: (selector: string) => {
      const all = document.querySelectorAll(selector);
      if (all.length !== 1) throw Error("Ambiguous or missing region");
      const element = all[0];
      if (!surfaces.has(element)) surfaces.set(element, ++serial);
      const { x, y, width, height } = element.getBoundingClientRect();
      return {
        id: surfaces.get(element)!,
        x: Math.floor(x),
        y: Math.floor(y),
        width: Math.ceil(x + width) - Math.floor(x),
        height: Math.ceil(y + height) - Math.floor(y),
      };
    },
    wait: (since: number, ms: number) =>
      new Promise<number>((resolve) => {
        if (revision !== since) return resolve(revision);
        const finish = () => {
          clearTimeout(timer);
          listeners.delete(finish);
          resolve(revision);
        };
        const timer = setTimeout(finish, ms);
        listeners.add(finish);
      }),
    stop: () => {
      observer.disconnect();
      for (const event of events)
        window.removeEventListener(event, notify, { capture: true });
      notify();
    },
  };
}
const connect = (p: Page) => p.evaluateHandle(install);
const handles = new WeakMap<Page, ReturnType<typeof connect>>();
function monitor(p: Page) {
  let h = handles.get(p);
  if (!h) {
    h = connect(p);
    handles.set(p, h);
    const reset = (f: ReturnType<Page["mainFrame"]>) => {
      if (f !== p.mainFrame()) return;
      p.off("framenavigated", reset);
      if (handles.get(p) === h) handles.delete(p);
      void h!
        .then(async (handle) => {
          await handle.evaluate((x) => x.stop()).catch(() => {});
          await handle.dispose();
        })
        .catch(() => {});
    };
    p.on("framenavigated", reset);
    void h.catch(() => {
      p.off("framenavigated", reset);
      if (handles.get(p) === h) handles.delete(p);
    });
  }
  return h;
}
export async function revision(p: Page) {
  const h = await monitor(p);
  return h.evaluate((x) => x.revision());
}
export async function wake(
  p: Page,
  since: number,
  timeout: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const ms = Math.max(1, Math.ceil(timeout));
  // Bound the wait even for a background tab with throttled renderer timers.
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const h = await monitor(p);
    await Promise.race([
      h.evaluate((x, a) => x.wait(a.since, a.ms), { since, ms }),
      sleep(ms, undefined, { signal: controller.signal }),
    ]);
  } catch {
    signal.throwIfAborted();
    await sleep(Math.min(15, ms), undefined, { signal });
  } finally {
    controller.abort();
    signal.removeEventListener("abort", abort);
  }
  signal.throwIfAborted();
}
export function difference(a: PNG, b: PNG) {
  if (a.width !== b.width || a.height !== b.height)
    return { x: 0, y: 0, width: b.width, height: b.height };
  let left = b.width,
    top = b.height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < b.height; y++)
    for (let x = 0; x < b.width; x++) {
      const off = (y * b.width + x) * 4;
      if (a.data.readUInt32LE(off) !== b.data.readUInt32LE(off)) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = y;
      }
    }
  return right < 0
    ? null
    : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
export type Observe = Extract<Step, { op: "observe" }>;
export function interval(last: number, changed: boolean) {
  return changed ? 80 : Math.min(1000, last * 2);
}
export function changesSince(old: string[], next: string[]) {
  function extra(lines: string[], base: string[], prefix: string) {
    const counts = new Map<string, number>();
    for (const line of base) counts.set(line, (counts.get(line) ?? 0) + 1);
    const result: string[] = [];
    for (const line of lines) {
      const left = counts.get(line) ?? 0;
      if (left) counts.set(line, left - 1);
      else result.push(prefix + line);
    }
    return result;
  }
  const diff = [...extra(next, old, "+ "), ...extra(old, next, "- ")];
  if (!diff.length && next.some((x, i) => x !== old[i]))
    return ["Order changed", ...next];
  return diff;
}
export class LiveView {
  private previous?: string[];
  private pixels?: PNG;
  private key = "";
  private origin = "";
  private surfaceId = 0;
  private cursor = 0;
  private running = false;
  private frequency = 80;
  private lastRevision = -1;
  private lastRead = 0;
  constructor(private next: () => number) {}
  async sample(
    p: Page,
    s: Observe,
    signal: AbortSignal,
    project: () => Promise<string[]>,
    current: () => boolean,
  ): Promise<Reply> {
    if (this.running)
      return { status: "failed", text: "Observation already active" };
    this.running = true;
    try {
      const key = JSON.stringify([s.focus, s.surface, s.visual, s.budget]);
      if (
        s.after !== undefined &&
        (s.after !== this.cursor || key !== this.key || !this.cursor)
      )
        return {
          status: "failed",
          text: "Cursor expired. Start a new observation.",
        };
      const reset = s.after === undefined;
      const end = performance.now() + (s.waitMs ?? 0);
      let delay = this.frequency;
      while (true) {
        signal.throwIfAborted();
        if (!current()) throw Error();
        const before = await revision(p);
        let image: string | undefined,
          region,
          rows: string[] | undefined,
          pixels: PNG | undefined,
          origin = "",
          surfaceId = 0;
        let changes: string[] = [];
        if (s.visual) {
          const viewport = p.viewportSize();
          if (!viewport || viewport.width * viewport.height > 4000000)
            throw Error();
          const h = await monitor(p);
          const measure = async () =>
            s.surface
              ? h.evaluate((x, selector) => x.surface(selector), s.surface)
              : { id: 0, x: 0, y: 0, ...viewport };
          const { id, ...box } = await measure();
          if (!reset && id !== this.surfaceId) throw Error("Surface replaced");
          surfaceId = id;
          if (
            box.width <= 0 ||
            box.height <= 0 ||
            box.x < 0 ||
            box.y < 0 ||
            box.x + box.width > viewport.width ||
            box.y + box.height > viewport.height
          )
            throw Error();
          origin = JSON.stringify(box);
          const buffer = await p.screenshot({
            clip: box,
            scale: "css",
            timeout: 3000,
          });
          const check = await measure();
          if (
            check.id !== id ||
            check.x !== box.x ||
            check.y !== box.y ||
            check.width !== box.width ||
            check.height !== box.height
          )
            throw Error("Unstable region");
          pixels = PNG.sync.read(buffer);
          const full = {
            x: 0,
            y: 0,
            width: pixels.width,
            height: pixels.height,
          };
          const diff =
            reset || !this.pixels || origin !== this.origin
              ? full
              : difference(this.pixels, pixels);
          if (diff) {
            region = { ...diff, x: box.x + diff.x, y: box.y + diff.y };
            if (diff === full) image = buffer.toString("base64");
            else {
              const tile = new PNG({ width: diff.width, height: diff.height });
              PNG.bitblt(
                pixels,
                tile,
                diff.x,
                diff.y,
                diff.width,
                diff.height,
                0,
                0,
              );
              image = PNG.sync.write(tile).toString("base64");
            }
          }
        } else {
          if (
            !reset &&
            before === this.lastRevision &&
            performance.now() - this.lastRead < 500 &&
            this.previous
          )
            rows = this.previous;
          else {
            rows = await project();
            this.lastRevision = before;
            this.lastRead = performance.now();
          }
          changes = reset ? rows : changesSince(this.previous ?? [], rows);
        }
        if (!current()) throw Error();
        signal.throwIfAborted();
        const changed = !!image || changes.length > 0;
        const left = end - performance.now();
        if (reset || changed || left <= 0) {
          if (reset || changed) this.cursor = this.next();
          this.key = key;
          this.previous = rows;
          this.pixels = pixels;
          this.origin = origin;
          this.surfaceId = surfaceId;
          this.frequency = interval(delay, changed);
          const header =
            "v" +
            this.cursor +
            " " +
            (reset ? "full" : changed ? "delta" : "idle");
          return {
            status: "ok",
            text: region
              ? header + " " + JSON.stringify(region)
              : pack(header, changes, s.budget ?? 96),
            ...(image ? { image } : {}),
          };
        }
        const ms = Math.min(left, delay, s.visual ? 1000 : 500);
        if (s.visual) await sleep(ms, undefined, { signal });
        else await wake(p, before, ms, signal);
        delay = interval(delay, false);
      }
    } finally {
      this.running = false;
    }
  }
}
