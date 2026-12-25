import type { Page } from "playwright";
import { fastForm } from "../../src/core/fast";
import { expect, test, vi } from "vitest";
import { parse } from "../../src/cli/parser";
import { batch, validate } from "../../src/core/commands";

const field = { fieldName: "contact.email", value: "reader@example.org" };
const plan = (fields: unknown[] = [field]) => ({
  op: "fill_form",
  fast: true,
  stableMs: 0,
  groups: [{ fields }],
});

test.each([
  plan(),
  { ...plan(), fast: false, stableMs: 200 },
  { ...plan(), stableMs: 3000, timeout: 3001 },
  plan([{ fieldName: "x".repeat(128), value: "y".repeat(4096) }]),
  plan(
    Array.from({ length: 32 }, (_, i) => ({
      fieldName: "person_" + i + ":name-1",
      value: "",
    })),
  ),
  plan([
    field,
    { label: "Options", kind: "select", value: "Weekly" },
    { elementId: 2, kind: "checkbox", value: true },
  ]),
])(
  "round trips fast form options through the CLI and batch parser %#",
  (raw) => {
    const { op, ...args } = raw;
    expect(validate(parse([op, JSON.stringify(args)]))).toEqual(raw);
    expect(batch([raw])).toEqual([raw]);
  },
);

test("omitting the mode and stability leaves both defaults to the planner", () => {
  const raw = { op: "fill_form", groups: [{ fields: [field] }] };
  expect(validate(raw)).toStrictEqual(raw);
});

test.each([
  ...[null, 0, 1, "true", "false", [], {}].map((fast) => ({ ...plan(), fast })),
  ...[
    "",
    "a".repeat(129),
    "field name",
    "text[0]",
    "x'",
    "a\nb",
    'a"], [name="b',
  ].map((fieldName) => plan([{ ...field, fieldName }])),
  plan([{ ...field, label: "Email" }]),
  plan([{ ...field, elementId: 1 }]),
  plan([{ ...field, kind: "checkbox" }]),
  plan([{ ...field, value: true }]),
  plan([{ ...field, value: "x".repeat(4097) }]),
  plan([{ ...field, fast: true }]),
  plan([field, field]),
  { ...plan(), groups: [{ fields: [field] }, { fields: [field] }] },
  { ...plan(), groups: [{ fields: [field], fast: true }] },
  { ...plan(), stableMs: 3001 },
  { ...plan(), stableMs: 0.1 },
  { ...plan(), stableMs: 100, timeout: 100 },
  { ...plan(), submit: true },
  { op: "click", name: "Save", fast: true },
])("rejects invalid options before a batch can dispatch %#", (raw) => {
  expect(() =>
    batch([{ op: "navigate", url: "https://forms.test/" }, raw]),
  ).toThrow();
});

test.each([false, true])(
  "retires an unresponsive tab if CDP stalls, cancelled=%s",
  async (cancelled) => {
    vi.useFakeTimers();
    try {
      const stop = new AbortController();
      const close = vi.fn(async () => {});
      const page = {
        context: () => ({ newCDPSession: () => new Promise(() => {}) }),
        close,
      } as unknown as Page;
      const form = validate(plan());
      if (form.op !== "fill_form") throw Error();
      const dispatch = vi.fn();
      const job = fastForm(
        page,
        form,
        () => 3000,
        async () => {},
        async () => {},
        dispatch,
        stop.signal,
      );
      const handled = expect(job).rejects.toThrow("Browser stopped responding");
      if (cancelled) stop.abort();
      await vi.advanceTimersByTimeAsync(cancelled ? 249 : 3249);
      expect(close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await handled;
      expect(close).toHaveBeenCalledTimes(1);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);
