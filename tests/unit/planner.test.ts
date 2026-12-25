import { expect, test } from "vitest";
import { batch, validate } from "../../src/core/commands";
import { parse } from "../../src/cli/parser";
const field = { label: "A", value: "x" };
const form = (fields: unknown[]) => ({ op: "fill_form", groups: [{ fields }] });
const read = {
  op: "parallel_read",
  tasks: [{ url: "https://example.org", contains: "example" }],
};
const path = { from: { x: 10, y: 20 }, to: { x: 20, y: 20 } };
const gesture = {
  op: "gesture",
  surface: "canvas",
  paths: [path],
  expect: "done",
};
const site = {
  op: "site_call",
  origin: "https://example.org",
  input: {},
  tool: "edit",
  expect: "saved",
};
test.each([
  form([field]),
  form([{ elementId: 7, value: false, kind: "checkbox" }]),
  read,
  gesture,
  {
    ...gesture,
    device: "touch",
    paths: [path, { ...path, from: { x: 30, y: 30 } }],
  },
  site,
  { op: "drag", moves: [{ from: 1, to: 2, expect: "Changed" }] },
])("round trips advanced CLI %#", (raw) => {
  const { op, ...args } = raw;
  expect(validate(parse([op, JSON.stringify(args)]))).toEqual(raw);
});
test.each([
  form([]),
  form([field, field]),
  form([{ value: "x" }]),
  form([{ ...field, elementId: 1 }]),
  form([{ label: "X", value: true }]),
  form([{ ...field, kind: "checkbox" }]),
  form([{ ...field, value: "x".repeat(4097) }]),
  form(Array.from({ length: 33 }, (_, i) => ({ ...field, label: String(i) }))),
  { ...form([field]), submit: true },
  { ...form([field]), timeout: 40 },
  { ...form([field]), stableMs: -1 },
  { ...read, concurrency: 0 },
  { ...read, concurrency: 5 },
  { ...read, tasks: [] },
  { ...read, tasks: Array(13).fill(read.tasks[0]) },
  ...[
    "file:///tmp/x",
    "data:text/html,hi",
    "https://u:p@foo.com",
    "javascript:alert(1)",
  ].map((url) => ({ ...read, tasks: [...read.tasks, { url, contains: "x" }] })),
  { ...gesture, paths: [] },
  { ...gesture, paths: [path, path] },
  { ...gesture, paths: [{ from: { x: -2, y: 2 }, to: path.to }] },
  { ...gesture, expect: "" },
  { ...site, origin: "https://example.org/x" },
  { ...site, tool: "" },
  { op: "drag", moves: [{ from: 1, to: 1, expect: "x" }] },
])("reject invalid plan before batch %#", (raw) => {
  expect(() => batch([{ op: "navigate", url: "example.org" }, raw])).toThrow();
});
test.each(["[]", "null", '{"op":"eval"}', "42"])(
  "reject operation injection %s",
  (raw) => expect(() => parse(["gesture", raw])).toThrow(),
);
test("cannot skip a later group or exceed plan size across groups", () => {
  expect(() =>
    validate({
      op: "fill_form",
      groups: [
        { fields: [field] },
        { fields: [{ ...field, label: "Y" }], verifyOnly: true },
      ],
    }),
  ).toThrow(/prefix/);
  expect(() =>
    validate({
      op: "fill_form",
      groups: Array.from({ length: 2 }, (_, i) => ({
        fields: Array.from({ length: 17 }, (_, j) => ({
          ...field,
          label: i + "." + j,
        })),
      })),
    }),
  ).toThrow(/Invalid/);
});
test.each([
  [-1, 2, 3, 4],
  [0, 0, 0, 256],
  [0.1, 0, 0, 0],
  [0, 0, 0],
])("reject invalid pixel channels %#", (...rgba) => {
  expect(() =>
    validate({ ...gesture, expect: { pixels: [{ x: 1, y: 2, rgba }] } }),
  ).toThrow();
});
import { inside, interpolate } from "../../src/core/planner";
test("bounds and interpolation preserve separate touch identities", () => {
  const reverse = { from: path.to, to: path.from };
  expect(inside([path], { width: 20, height: 40 })).toBe(false);
  expect(inside([path], { width: 21, height: 20 })).toBe(false);
  expect(inside([path], { width: 21, height: 21 })).toBe(true);
  expect(interpolate([path, reverse], { x: 3, y: 5 }, 0.25)).toEqual([
    { id: 0, x: 15.5, y: 25 },
    { id: 1, x: 20.5, y: 25 },
  ]);
});
import { findSnippet, hitTest } from "../../src/core/planner";
test("hit tests reject gaps and points outside the document", () => {
  const child = {};
  const surface = {
    ownerDocument: { elementFromPoint: (x: number) => (x > 1 ? null : child) },
    contains: (node: unknown) => node === child,
  } as unknown as Element;
  expect(hitTest(surface, [])).toBe(false);
  expect(hitTest(surface, [{ x: 1, y: 2 }])).toBe(true);
  expect(
    hitTest(surface, [
      { x: 1, y: 2 },
      { x: 2, y: 2 },
    ]),
  ).toBe(false);
});
test("match normalized visible text without sending unrelated prefixes", () => {
  const body = {
    innerText: "private prefix \n東京\t café " + "z".repeat(2000),
  } as HTMLElement;
  const match = findSnippet(body, "東京 café");
  expect(match?.length).toBe(1024);
  expect(match?.startsWith("東京 café")).toBe(true);
  expect(findSnippet(body, "Tokyo")).toBeNull();
});
