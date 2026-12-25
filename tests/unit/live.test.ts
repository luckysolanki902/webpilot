import { expect, test } from "vitest";
import { PNG } from "pngjs";
import { changesSince, difference, interval } from "../../src/core/live";
import { validate, batch } from "../../src/core/commands";
import { parse } from "../../src/cli/parser";
import { Engine } from "../../src/core/engine";
import { stream } from "../../src/core/stream";
const observe = { op: "observe" };
const execute = {
  op: "execute",
  goal: "Fill",
  fields: { Name: "Test", Ready: true },
};
test.each([
  { after: 0 },
  { after: 1.5 },
  { waitMs: -1 },
  { waitMs: 15 },
  { after: 2, waitMs: 30001 },
  { visual: true, focus: "Hi" },
  { surface: "canvas" },
  { budget: 15 },
  { budget: 32001 },
  { keys: true },
  { visual: true, surface: "" },
  { after: Number.MAX_SAFE_INTEGER + 1 },
])("invalid watch %#", (args) =>
  expect(() => validate({ ...observe, ...args })).toThrow(),
);
test.each([
  { fields: {} },
  { fields: { x: 123 } },
  { fields: { a: null } },
  { goal: "" },
  { fields: { x: "a".repeat(4097) } },
  {
    fields: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, "v"])),
  },
  { submit: true },
  { skipChecks: true },
  { timeout: 0 },
])("invalid execution %#", (args) =>
  expect(() => validate({ ...execute, ...args })).toThrow(),
);
test.each([
  observe,
  { ...observe, visual: true, surface: "canvas", after: 1, waitMs: 12 },
  execute,
])("CLI parses %#", ({ op, ...args }) =>
  expect(validate(parse([op, JSON.stringify(args)]))).toEqual({ op, ...args }),
);
test("reject watch in action plans", () =>
  expect(() => batch([observe])).toThrow());
test("handle repeated lines and reordering", () => {
  expect(changesSince(["a", "a", "b"], ["b", "a", "c"])).toEqual([
    "+ c",
    "- a",
  ]);
  expect(changesSince(["a", "b"], ["b", "a"])[0]).toBe("Order changed");
  expect(changesSince(["x"], ["x"])).toEqual([]);
});
test("idle captures back off and resume", () => {
  expect(interval(80, false)).toBe(160);
  expect(interval(900, false)).toBe(1000);
  expect(interval(1000, true)).toBe(80);
});
test("pixel deltas enclose every modified pixel across sparse and dense edits", () => {
  for (let seed = 1; seed <= 80; seed++) {
    const a = new PNG({ width: 49, height: 33 }),
      b = new PNG({ width: 49, height: 33 });
    const x: number[] = [],
      y: number[] = [];
    for (let i = 0; i < seed; i++) {
      const px = (i * 37 + seed) % 49,
        py = (i * 73 + seed) % 33;
      x.push(px);
      y.push(py);
      b.data[(py * 49 + px) * 4 + (i % 4)] = 255;
    }
    expect(difference(a, b)).toEqual({
      x: Math.min(...x),
      y: Math.min(...y),
      width: Math.max(...x) - Math.min(...x) + 1,
      height: Math.max(...y) - Math.min(...y) + 1,
    });
  }
});
test("empty and resized frames", () => {
  const a = new PNG({ width: 10, height: 10 });
  expect(difference(a, a)).toBeNull();
  expect(difference(new PNG({ width: 2, height: 3 }), a)).toEqual({
    x: 0,
    y: 0,
    width: 10,
    height: 10,
  });
});
async function submit(lines: string[]) {
  const out: Record<string, unknown>[] = [];
  const e = new Engine();
  async function* source() {
    yield* lines;
  }
  await stream(e, source(), async (line) => {
    out.push(JSON.parse(line));
  });
  return out;
}
test("invalid stream messages do not break subsequent requests", async () => {
  const lines = await submit([
    "",
    "{",
    JSON.stringify({ op: "stats" }),
    JSON.stringify({ op: "observe", id: "bad id" }),
    JSON.stringify({ op: "stats", id: "s", frames: 2 }),
    JSON.stringify({ op: "cancel", target: "gone", id: "c" }),
    JSON.stringify({ id: "x", op: "stats" }),
  ]);
  expect(lines.map((x) => x.status)).toEqual([
    "failed",
    "failed",
    "failed",
    "failed",
    "failed",
    "ok",
  ]);
});
test("ordered progress stops at a failed plan preflight", async () => {
  const [a, b, r] = await submit([
    JSON.stringify({
      op: "run",
      id: "r",
      steps: [{ op: "stats" }, { op: "history" }],
    }),
  ]);
  expect([a.event, b.event, r.event]).toEqual(["step", "step", "result"]);
  expect(
    (
      await submit([
        JSON.stringify({
          id: "r",
          op: "run",
          steps: [{ op: "stats" }, { op: "bogus" }],
        }),
      ])
    ).length,
  ).toBe(1);
});
test("backpressure bounds the active window and rejects duplicate requests", async () => {
  const lines: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const engine = new Engine();
  const input = async function* () {
    for (let i = 0; i < 17; i++)
      yield JSON.stringify({ id: String(i), op: "stats" });
  };
  const task = stream(engine, input(), async (line) => {
    await gate;
    lines.push(line);
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(lines).toHaveLength(0);
  release();
  await task;
  const replies = lines.map((l) => JSON.parse(l));
  expect(replies.filter((x) => x.event === "rejected")).toHaveLength(1);
  expect(replies.filter((x) => x.event === "result")).toHaveLength(16);
});
test("writer failure aborts work and surfaces one transport error", async () => {
  const input = async function* () {
    yield JSON.stringify({ id: "one", op: "stats" });
  };
  await expect(
    stream(new Engine(), input(), async () => {
      throw Error("closed");
    }),
  ).rejects.toThrow("Stream output closed");
});
test.each([0, 301, 0.5, -1])(
  "reject invalid frame count %s",
  async (frames) => {
    expect(
      (await submit([JSON.stringify({ id: "a", op: "observe", frames })]))[0]
        .status,
    ).toBe("failed");
  },
);
test("reject an impossible time budget before any edit", () =>
  expect(() => validate({ ...execute, timeout: 50 })).toThrow());
import { install } from "../../src/core/live";
import { vi } from "vitest";
test("renderer coalesces revisions, wakes every waiter and releases subscriptions", async () => {
  const target = new EventTarget();
  let notify!: () => void;
  const disconnected = vi.fn();
  const element = {
    getBoundingClientRect: () => ({ x: 1.5, y: 3.2, width: 4, height: 2 }),
  };
  vi.stubGlobal("window", target);
  vi.stubGlobal("document", {
    querySelectorAll: (s: string) => (s === "canvas" ? [element] : []),
  });
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(cb: () => void) {
        notify = cb;
      }
      observe() {}
      disconnect = disconnected;
    },
  );
  try {
    const handle = install();
    expect(handle.revision()).toBe(0);
    const first = handle.wait(0, 2000),
      second = handle.wait(0, 2000);
    notify();
    expect(await Promise.all([first, second])).toEqual([1, 1]);
    expect(await handle.wait(0, 2000)).toBe(1);
    expect(await handle.wait(1, 1)).toBe(1);
    target.dispatchEvent(new Event("input"));
    expect(handle.revision()).toBe(2);
    expect(handle.surface("canvas")).toEqual({
      id: 1,
      x: 1,
      y: 3,
      width: 5,
      height: 3,
    });
    expect(handle.surface("canvas").id).toBe(1);
    expect(() => handle.surface("missing")).toThrow();
    const last = handle.wait(2, 2000);
    handle.stop();
    expect(await last).toBe(3);
    target.dispatchEvent(new Event("input"));
    expect(handle.revision()).toBe(3);
    expect(disconnected).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
