import { test, expect, vi } from "vitest";
import type { Page } from "playwright";
import { settings } from "../../src/core/browser.js";
import { Controls } from "../../src/core/controls.js";
import { batch, validate } from "../../src/core/commands.js";
import { parse } from "../../src/cli/parser.js";
import { BrowserPool } from "../../src/sdk.js";
import { workflow } from "../../src/service.js";
const geo = { latitude: 23, longitude: 75 };
test.each([
  { device: "__proto__" },
  { device: "unknown" },
  { device: "Pixel 5", browser: "firefox" },
  { browser: "unrecognized" },
  { geolocationOrigin: "https://example.org" },
  { geolocation: geo, geolocationOrigin: "" },
  ...[
    "https://*.example.org",
    "https://example.org/path",
    "http://user:pass@x.org",
    "data:text/plain,hello",
    "file:///tmp",
    "http://example.com/",
  ].map((geolocationOrigin) => ({ geolocation: geo, geolocationOrigin })),
  { geolocation: { ...geo, latitude: -91 } },
  { geolocation: { ...geo, longitude: 181 } },
  { timezoneId: "Unknown/London" },
  { locale: "--" },
  { viewport: { width: 0, height: 512 } },
  { viewport: { width: 100000, height: 20 } },
  { artifactsDir: "" },
  { allowRoutes: "yes" },
])("reject invalid launch options before browser allocation %#", (opts) => {
  expect(() => new BrowserPool(opts as never)).toThrow(/Invalid engine/);
});
test("device defaults can be overridden without changing global presets", () => {
  const iphone = settings({ device: "iPhone 13" });
  expect(iphone.browser).toBe("webkit");
  expect(iphone.context.hasTouch).toBe(true);
  const pixel = settings({
    device: "Pixel 5",
    viewport: { width: 321, height: 567 },
    allowRoutes: true,
  });
  expect(pixel.context.viewport?.width).toBe(321);
  expect(pixel.context.serviceWorkers).toBe("block");
  expect(settings({ device: "Pixel 5" }).context.viewport?.width).not.toBe(321);
  expect(
    settings({ browser: "firefox", device: "Desktop Chrome" }).context.isMobile,
  ).toBeUndefined();
});
test.each([
  { op: "trace", action: "start", path: "shared.zip" },
  { op: "video", action: "stop", file: "x" },
  {
    op: "location",
    geolocation: { latitude: 50, longitude: 60, origin: "https://example.com" },
  },
  { op: "media", colorScheme: "pink" },
  { op: "resize", width: -1, height: 100 },
  { op: "pointer", events: [] },
  { op: "keyboard", events: Array(65).fill({ action: "press", key: "A" }) },
  { op: "pointer", events: [{ action: "move", x: 3, y: -1 }] },
  { op: "pointer", events: [{ action: "move", x: 3, y: 10, steps: 101 }] },
  { op: "keyboard", events: [{ action: "insert", text: "a".repeat(4097) }] },
  {
    op: "upload",
    selector: "#a",
    origin: "https://example.org",
    path: "hidden",
  },
  { op: "eval", expression: "x", path: "x" },
  { op: ["video"], action: "start" },
])("invalid actions are refused %#", (command) =>
  expect(() => validate(command)).toThrow(),
);
const fake = () => ({
  viewportSize: () => ({ width: 120, height: 180 }),
  keyboard: {
    down: vi.fn(),
    up: vi.fn(async () => {}),
    press: vi.fn(),
    insertText: vi.fn(),
  },
  mouse: {
    down: vi.fn(),
    up: vi.fn(async () => {}),
    wheel: vi.fn(),
    move: vi.fn(),
    click: vi.fn(),
  },
});
test.each([
  { op: "pointer", events: [{ action: "down" }] },
  { op: "pointer", events: [{ action: "up" }] },
  { op: "pointer", events: [{ action: "down" }, { action: "down" }] },
  { op: "pointer", events: [{ action: "click", x: 120, y: 1 }] },
  {
    op: "keyboard",
    events: [
      { action: "insert", text: "initial" },
      { action: "down", key: "Shift" },
    ],
  },
  { op: "keyboard", events: [{ action: "press", key: "Bogus+X" }] },
  { op: "keyboard", events: [{ action: "up", key: "a" }] },
  { op: "video", action: "start" },
  { op: "trace", action: "start" },
])("reject without partial input or recording %#", async (command) => {
  const p = fake();
  const result = await new Controls().run(
    p as unknown as Page,
    validate(command) as never,
    new AbortController().signal,
  );
  expect(result.status).toBe("failed");
  for (const fn of [...Object.values(p.keyboard), ...Object.values(p.mouse)])
    expect(fn).not.toHaveBeenCalled();
});
test("failed key chords and cancelled pointer drag release held input", async () => {
  const p = fake(),
    c = new Controls(),
    controller = new AbortController();
  p.keyboard.press.mockRejectedValue(Error("Unknown key"));
  expect(
    (
      await c.run(
        p as unknown as Page,
        { op: "keyboard", events: [{ action: "press", key: "Shift+Bogus" }] },
        controller.signal,
      )
    ).status,
  ).toBe("unconfirmed");
  expect(p.keyboard.up).toHaveBeenCalledWith("Shift");
  p.mouse.move.mockImplementation(() => controller.abort());
  const result = await c.run(
    p as unknown as Page,
    {
      op: "pointer",
      events: [
        { action: "down" },
        { action: "move", x: 1, y: 1 },
        { action: "up" },
      ],
    },
    controller.signal,
  );
  expect(result.status).toBe("unconfirmed");
  expect(p.mouse.up).toHaveBeenCalledWith({ button: "left" });
});
test.each([
  { op: "trace", action: "start" },
  { op: "video", action: "start" },
  { op: "pdf", origin: "https://example.org" },
  { op: "network", action: "start" },
  { op: "console", action: "read" },
  { op: "unroute" },
  { op: "keyboard", events: [{ action: "press", key: "Space" }] },
  { op: "pointer", events: [{ action: "click", x: 0, y: 0 }] },
  {
    op: "dialog",
    origin: "https://example.org",
    selector: "button",
    kind: "confirm",
    message: "ok",
    accept: false,
  },
])("CLI parser and protected workflow boundaries %#", (s) => {
  const { op, ...args } = s;
  expect(
    validate(parse(op === "unroute" ? [op] : [op, JSON.stringify(args)])),
  ).toEqual(s);
  expect(() => batch([s])).toThrow();
  expect(() =>
    workflow(
      { steps: [{ op: "navigate", url: "https://example.org" }, s] },
      new Set(["example.org"]),
    ),
  ).toThrow();
});
