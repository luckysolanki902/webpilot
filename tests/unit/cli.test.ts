import { test, expect } from "vitest";
import { parse, split } from "../../src/cli/parser.js";
import { socket } from "../../src/cli/session.js";
test.each([
  [
    'find "new item" --limit 4',
    { op: "snapshot", focus: "new item", limit: 4 },
  ],
  [":8080", { op: "navigate", url: ":8080" }],
  ["select [44] Green", { op: "select", elementId: 44, value: "Green" }],
  ["press Control+A", { op: "press", key: "Control+A" }],
  ['wait "Job finished"', { op: "wait", expect: "Job finished" }],
  ["scroll", { op: "scroll", direction: "down" }],
  ["scroll up 50", { op: "scroll", direction: "up", amount: 50 }],
  ["tab [0]", { op: "tab", index: 0 }],
  ['eval "document.title"', { op: "eval", expression: "document.title" }],
  [
    'extract --links "more info"',
    { op: "extract", type: "links", focus: "more info" },
  ],
  ['fill @1 ""', { op: "type", elementId: 1, text: "" }],
  [
    "s --full --diff --role link",
    { op: "snapshot", full: true, diff: true, role: "link" },
  ],
  [
    "click Save --stable-ms 470 --expect Saved",
    { op: "click", name: "Save", stableMs: 470, expect: "Saved" },
  ],
] as const)("parses %s without dropping arguments", (input, want) => {
  expect(parse(split(input))).toEqual(want);
});
test.each([
  "tab -1",
  "tab 1.2",
  "click @1 extra",
  "wait --timeout",
  'run "run foo"',
  "s --role --diff",
  'press "open',
])("rejects malformed %s", (input) => {
  expect(() => parse(split(input))).toThrow();
});
test.each(["../other", "/tmp/path", "", "x".repeat(25), "a b"])(
  "rejects unsafe session name %s",
  (name) => {
    expect(() => socket(name)).toThrow();
  },
);
