import { expect, test } from "vitest";
import { BrowserPool } from "../../src/sdk";
import { clip, count } from "../../src/core/view";

test.each([0, 1.5, -1, NaN, 9, 3])(
  "reject browser count outside capacity %s",
  (browserCount) => {
    expect(() => new BrowserPool({ capacity: 2, browserCount })).toThrow();
  },
);
test.each([
  "*",
  "https://example.org/",
  "http://name@example.org",
  "ftp://example.org",
  "https://example.org:443",
  "null",
  "https://*.example.org/path",
  "https://*.example.org",
  "example.org",
])("reject non-canonical origin %s", (value) => {
  expect(() => new BrowserPool({ synchronousFormOrigins: [value] })).toThrow();
});
test("cap origin grants", () => {
  expect(
    () =>
      new BrowserPool({
        synchronousFormOrigins: Array(65).fill("https://example.org"),
      }),
  ).toThrow();
});
test.each(["日", "A", " ", "🌱"])(
  "long unbroken untrusted input uses a conservative bound %s",
  (c) => {
    const payload = c.repeat(8000);
    expect(count(payload)).toBe(Buffer.byteLength(payload));
    const result = clip(payload, 120);
    expect(count(result)).toBeLessThanOrEqual(120);
    expect(result).toMatch(/…$/);
  },
);
