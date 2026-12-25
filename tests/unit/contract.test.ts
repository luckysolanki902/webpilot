import { test, expect, vi } from "vitest";
import { parse, split } from "../../src/cli/parser";
import { batch, urlFor, validate } from "../../src/core/commands";
import {
  clean,
  count,
  delta,
  lines,
  pack,
  percentile,
  localRank,
} from "../../src/core/view";
import { Engine, flatten } from "../../src/core/engine";
import { socket } from "../../src/cli/session";
import { http } from "../../src/mcp/server";
test.each([
  "file:///tmp/index",
  "data:text/html,Hello",
  "javascript:alert(0)",
  "ftp://example.org",
  "https://u:p@a.com",
  "chrome://version",
  "http://",
  "https://@",
])("reject unsafe input %s", (s) => expect(() => urlFor(s)).toThrow());
test.each([
  [":1234", "http://localhost:1234/"],
  ["example.org", "https://example.org/"],
  ["localhost:456", "http://localhost:456/"],
  ["https://a.com/x", "https://a.com/x"],
])("normalize %s", (s, v) => expect(urlFor(s)).toBe(v));
test.each(["..", "a/b", "a b", "x".repeat(25), "", "a\n"])(
  "reject session %s",
  (s) => expect(() => socket(s)).toThrow(),
);
test.each([
  {},
  null,
  42,
  { op: "toString" },
  { op: "__proto__" },
  { op: "click" },
  { op: "click", elementId: 0 },
  { op: "click", elementId: 1, name: "x" },
  { op: "type", elementId: -9, text: "a" },
  { op: "navigate", url: "a", other: "b" },
  { op: "wait" },
  { op: "press", key: "a", timeout: 0 },
  { op: "snapshot", budget: 15 },
  { op: "snapshot", budget: 32001 },
  { op: "type", name: "hi", text: "x".repeat(65537) },
])("reject malformed request %#", (s) => expect(() => validate(s)).toThrow());
test.each(["click [2]", "click @2", "click 2"])("v1 and v2 refs %s", (s) =>
  expect(validate(parse(split(s)))).toEqual({ op: "click", elementId: 2 }),
);
test("quoted whitespace and empty strings", () => {
  expect(split('type @2 "a b"')).toEqual(["type", "@2", "a b"]);
  expect(split('type @2 ""')).toEqual(["type", "@2", ""]);
  expect(() => split('click "x')).toThrow();
  expect(parse(split('click "Next" --role button --expect "Step 2"'))).toEqual({
    op: "click",
    role: "button",
    name: "Next",
    expect: "Step 2",
  });
});
test("multiline workflow and nested workflow guard", () => {
  expect(
    batch(parse(["run", "type @1 x\nclick @2 --expect Yes"]).steps),
  ).toHaveLength(2);
  expect(() => parse(["run", "run --file x"])).toThrow();
});
test.each(
  [
    [],
    [{ op: "eval", expression: "1" }],
    [{ op: "close" }],
    [{ op: "click", elementId: 1 }],
    [{ op: "press", key: "Enter" }],
    [{ op: "navigate", url: "file:///x" }],
    Array(33).fill({ op: "stats" }),
  ].map((steps) => ({ steps })),
)("invalid batch %#", ({ steps }) => expect(() => batch(steps)).toThrow());
test("preflight failure never starts step one", async () => {
  const engine = new Engine();
  expect(
    (
      await engine.request({
        op: "run",
        steps: [{ op: "stats" }, { op: "unknown" }],
      })
    ).status,
  ).toBe("failed");
  expect(JSON.parse((await engine.request({ op: "stats" })).text).actions).toBe(
    0,
  );
});
test("terminal controls and bidi markers stripped", () =>
  expect(clean("a\u001b[33m\u202e\r\nb")).toBe("a [33m b"));
test("redact editable fields and preserve adjacent meaning", () => {
  const rows = flatten(
    [
      {
        role: "textbox",
        name: "Password",
        text: "credential",
        children: [{ role: "text", text: "credential" }],
      },
      { role: "button", name: "Save", disabled: true },
    ],
    () => 1,
  );
  expect(JSON.stringify(rows)).not.toContain("credential");
  expect(lines(rows, "save")[0]).toContain("disabled=true");
});
test("duplicate labels carry context, alerts stay visible", () => {
  let id = 0;
  const rows = flatten(
    ["A", "B"]
      .map((name) => ({
        role: "row",
        children: [
          { role: "cell", text: name },
          { role: "button", name: "Edit", ref: name },
        ],
      }))
      .concat([]),
    () => ++id,
  );
  expect(lines(rows, "Edit")).toEqual([
    "@1 button Edit · A",
    "@2 button Edit · B",
  ]);
  expect(
    lines(
      [
        ...rows,
        { id: 4, role: "alert", label: "Blocked", state: "", context: "" },
      ],
      "edit",
    )[0],
  ).toContain("Blocked");
});
test.each([16, 19, 30, 63, 128, 301])("exact budget %i", (budget) => {
  for (const s of [
    "😎",
    "किताब",
    "hello",
    "<|endoftext|>",
    "ß",
    "مرحبا",
    "中文",
    "a\u0301",
  ]) {
    const rendered = pack(s.repeat(20), Array(10).fill(s.repeat(40)), budget);
    expect(count(rendered)).toBeLessThanOrEqual(budget);
    expect(rendered).not.toMatch(/[\uD800-\uDFFF]/u);
  }
});
test("diff and quantiles", () => {
  expect(delta(["a", "b"], ["a", "c"])).toEqual(["+ c", "- b"]);
  expect(percentile([3, 2, 1], 0.95)).toBe(3);
  expect(percentile([], 0.95)).toBe(0);
});
test("ranker off by default, only localhost when enabled", async () => {
  vi.stubEnv("WEBPILOT_LOCAL_MODEL", "");
  await expect(localRank("x", [])).rejects.toThrow();
  vi.stubEnv("WEBPILOT_LOCAL_MODEL", "test");
  const f = vi.fn(async () => Response.json({ response: '{"ids":[1,"2",3]}' }));
  vi.stubGlobal("fetch", f);
  try {
    expect(await localRank("x", [])).toEqual([1, 3]);
    expect(f).toHaveBeenCalledWith(
      "http://127.0.0.1:11434/api/generate",
      expect.objectContaining({ redirect: "error" }),
    );
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
test("HTTP needs a strong configured token", () =>
  expect(() => http("short")).toThrow());

test("deterministic state churn never aliases controls across rows", () => {
  const refs = new Map<string, number>();
  function list(ids: number[]) {
    return flatten(
      ids.map((i) => ({
        role: "row",
        children: [
          { role: "cell", text: "Order " + i },
          { role: "button", name: "Edit", ref: "e" + i },
        ],
      })),
      (key) => {
        if (!refs.has(key)) refs.set(key, refs.size + 1);
        return refs.get(key)!;
      },
    ).filter((row) => row.role === "button");
  }
  const ids = Array.from({ length: 100 }, (_, i) => i);
  const first = list(ids);
  for (let t = 1; t <= 100; t++) {
    const order = ids
      .map((i) => (i * 37 + t) % 100)
      .filter((i) => i % 7 !== t % 7);
    const next = list(order);
    expect(next.map((r) => r.id)).toEqual(order.map((i) => first[i].id));
    expect(new Set(next.map((r) => r.id)).size).toBe(next.length);
  }
});
test("bulk invalid combinations fail without dispatching a prefix", () => {
  for (let i = 0; i < 32; i++) {
    const steps = Array.from({ length: 32 }, (_, j) =>
      j === i ? { op: "click", elementId: 1 } : { op: "stats" },
    );
    expect(() => batch(steps)).toThrow();
  }
});
test("recovery never opts in silently", () => {
  expect(() =>
    validate({ op: "click", name: "Submit", recover: true, expect: "Done" }),
  ).toThrow();
  expect(() =>
    validate({ op: "click", elementId: 1, recover: true }),
  ).toThrow();
  expect(() => validate({ op: "snapshot", budget: 80, full: true })).toThrow();
});
test("stability option is validated before actions", () => {
  expect(
    validate(parse(split("click @1 --expect Done --stable-ms 500"))),
  ).toMatchObject({ stableMs: 500 });
  expect(() => validate({ op: "click", elementId: 1, stableMs: 20 })).toThrow();
  expect(() =>
    validate({
      op: "click",
      elementId: 1,
      stableMs: 900,
      expect: "Done",
      timeout: 500,
    }),
  ).toThrow();
});
