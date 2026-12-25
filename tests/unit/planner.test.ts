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
