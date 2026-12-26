import { expect, test } from "vitest";
import { getEncoding } from "js-tiktoken";
import { count, clip, pack } from "../../src/core/view.js";

const encoder = getEncoding("o200k_base");
const expected = (s: string) => encoder.encode(s, [], []).length;

test.each([
  "",
  "[]",
  "Closed",
  "Untitled",
  "DOMContentLoaded",
  "Action dispatched",
  "Condition met",
  "Download completed",
  "Tab closed",
  "Untitled!",
  "__proto__",
  "constructor",
  "toString",
  "Completed ✓",
  "DOMContentLoaded\n",
  "🚲",
  "🌼です",
  "👨‍👩‍👧‍👦",
  "abc 123",
  "Untitled ".repeat(10),
])(
  "receipt and adjacent inputs preserve exact o200k_base accounting %#",
  (s) => {
    expect(count(s)).toEqual(expected(s));
    expect(clip(s, Buffer.byteLength(s))).toBe(s);
  },
);

test.each([16, 32, 50, 128])(
  "clipping and omitted rows keep the budget at %i",
  (budget) => {
    for (const row of [
      "日本語と中文",
      "catalogue",
      "🍊🍉🍋",
      "Lorem ipsum",
      "Ω∂",
    ]) {
      const rows = Array.from({ length: 18 }, (_, i) => "@" + i + " " + row);
      const text = pack("Untitled", rows, budget);
      expect(expected(text)).toBeLessThanOrEqual(budget);
      expect(count(text)).toBe(expected(text));
      const truncated = clip(rows.join("\n"), budget);
      expect(expected(truncated)).toBeLessThanOrEqual(budget);
      expect(truncated).not.toMatch(/[\uD800-\uDBFF]…$/);
    }
  },
);
