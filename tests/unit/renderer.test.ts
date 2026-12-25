// Exercise the renderer state machine synchronously, including state changes
// between focus, beforeinput and input. Chromium event parity is tested in e2e.
import { afterEach, expect, test, vi } from "vitest";
import { prepare, synchronousBatch } from "../../src/core/fast";
afterEach(() => {
  vi.unstubAllGlobals();
});
function fixture() {
  const listeners = new Map<string, (e: unknown) => void>();
  const record = {
    isConnected: true,
    key: "r1",
    getAttribute: () => record.key,
  };
  const doc = {
    activeElement: null as unknown,
    querySelector: vi.fn(() => null as unknown),
    querySelectorAll: (s: string) => (s === "*" ? [control] : [record]),
    getElementsByName: vi.fn((name: string) =>
      name === "name" ? [control] : [],
    ),
  };
  class Input {
    isConnected = true;
    type = "text";
    id = "contact";
    value = "";
    busy = false;
    readOnly = false;
    validity = { valid: true };
    shadowRoot = null as unknown;
    matches = () => false;
    getAttribute = () => null;
    getBoundingClientRect = () => ({ height: 10, width: 40 });
    checkVisibility = () => true;
    closest = (s: string) =>
      s.startsWith("[data-")
        ? record
        : s.startsWith("[aria-busy") && this.busy
          ? this
          : null;
    focus = () => {
      doc.activeElement = this;
    };
    select = vi.fn();
  }
  const control = new Input();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("location", { href: "https://fixture.test/" });
  vi.stubGlobal("HTMLInputElement", Input);
  vi.stubGlobal("HTMLTextAreaElement", class {});
  vi.stubGlobal("window", {
    addEventListener: (name: string, fn: (e: unknown) => void) =>
      listeners.set(name, fn),
    removeEventListener: (name: string, fn: unknown) => {
      if (listeners.get(name) === fn) listeners.delete(name);
    },
  });
  const start = () => prepare([{ fieldName: "name", value: "Ada" }]);
  return { start, control, doc, record, listeners };
}
test("a pending field defers focus and readback until the validator completes", () => {
  const { start, control, listeners } = fixture();
  const step = start()!;
  control.busy = true;
  expect(step(0)).toBe(false);
  expect(control.select).not.toHaveBeenCalled();
  control.busy = false;
  expect(step(0)).toBe(true);
  const preventDefault = vi.fn();
  listeners.get("beforeinput")!({ target: control, preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();
  control.value = "Ada";
  listeners.get("input")!({ target: control, isTrusted: true });
  control.busy = true;
  expect(step(1)).toBe(false);
  expect(listeners.size).toBe(0);
  control.busy = false;
  expect(step(1)).toBe(true);
  control.validity.valid = false;
  expect(step(1)).toBe(false);
});
test.each(["other target", "detached", "key changed"])(
  "prevents a misdirected edit on %s",
  (mode) => {
    const { start, control, record, listeners } = fixture();
    const step = start()!;
    step(0);
    if (mode === "detached") control.isConnected = false;
    if (mode === "key changed") record.key = "r2";
    const preventDefault = vi.fn();
    listeners.get("beforeinput")!({
      target: mode === "other target" ? {} : control,
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    step(-1);
    expect(listeners.size).toBe(0);
  },
);
test.each(["untrusted", "wrong field"])(
  "rejects %s input even if the value matches",
  (mode) => {
    const { start, control, listeners } = fixture();
    const step = start()!;
    step(0);
    control.value = "Ada";
    listeners.get("input")!({
      target: mode === "wrong field" ? {} : control,
      isTrusted: mode !== "untrusted",
    });
    expect(() => step(1)).toThrow();
    expect(listeners.size).toBe(0);
  },
);
test("navigation or replacement invalidates a prepared batch before focus", () => {
  const { start, control, doc } = fixture();
  const step = start()!;
  location.href += "next";
  expect(() => step(0)).toThrow();
  const second = start()!;
  doc.getElementsByName.mockReturnValue([]);
  expect(() => second(0)).toThrow();
  expect(control.select).not.toHaveBeenCalled();
});
test("chooses fallback only for unsupported surfaces and rejects invalid targets", () => {
  const { start, control, doc } = fixture();
  doc.querySelector.mockReturnValueOnce({});
  expect(start()).toBeNull();
  control.shadowRoot = {};
  expect(start()).toBeNull();
  control.shadowRoot = null;
  control.type = "password";
  expect(start()).toBeNull();
  control.type = "text";
  control.readOnly = true;
  expect(start).toThrow();
  control.readOnly = false;
  doc.getElementsByName.mockReturnValue([control, control]);
  expect(start).toThrow();
});

test.each([
  "unsupported",
  "other origin",
  "busy",
  "expired",
  "cancel",
  "focus",
  "refused",
  "untrusted",
  "success",
])("synchronous batch handles %s and cleans up listeners", (mode) => {
  const { control, doc, listeners } = fixture();
  const origin = "https://fixture.test";
  Object.assign(location, { origin });
  vi.stubGlobal("InputEvent", class {});
  const edit = vi.fn(() => {
    if (mode === "refused") return false;
    control.value = "Ada";
    listeners.get("input")!({
      target: control,
      isTrusted: mode !== "untrusted",
    });
    return true;
  });
  Object.assign(doc, {
    queryCommandSupported: () => mode !== "unsupported",
    execCommand: edit,
  });
  Object.assign(control, {
    busy: mode === "busy",
    dispatchEvent: () => {
      if (mode === "focus") doc.activeElement = null;
      return mode !== "cancel";
    },
  });
  const reply = synchronousBatch.call(
    prepare,
    [{ fieldName: "name", value: "Ada" }],
    mode === "other origin" ? "https://other.test" : origin,
    mode === "expired" ? 0 : 2000,
  );
  expect(listeners.size).toBe(0);
  if (mode === "unsupported" || mode === "busy") expect(reply).toBeNull();
  else
    expect(reply).toEqual({
      ok: mode === "success",
      attempted: ["expired", "other origin"].includes(mode) ? 0 : 1,
    });
  expect(edit).toHaveBeenCalledTimes(
    ["success", "untrusted", "refused"].includes(mode) ? 1 : 0,
  );
});
