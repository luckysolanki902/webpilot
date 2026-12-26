import { getEncoding } from "js-tiktoken";
import { expect, test } from "vitest";
import { count } from "../../src/core/view.js";

const reference = getEncoding("o200k_base");
const exact = (s: string) => reference.encode(s, [], []).length;

for (const path of ["cdp", "batch", "playwright", undefined]) {
  test.each(Array.from({ length: 32 }, (_, i) => i + 1))(
    "exact receipt + near misses on " + (path ?? "standard") + " for %i fields",
    (total) => {
      const ok = {
        completed: total,
        attempted: total,
        path,
        fields: Array(total).fill("checked"),
        total,
      };
      for (const obj of [
        ok,
        {
          ...ok,
          completed: total - 1,
          fields: [...ok.fields.slice(1), "unconfirmed"],
        },
        { ...ok, path: "cdp " },
        { ...ok, total: total + 1 },
        { ...ok, detail: "😀日本語\n<|endoftext|>" },
        { ...ok, fields: [...ok.fields.slice(1), "skipped"] },
        Object.fromEntries(Object.entries(ok).reverse()),
      ]) {
        const text = JSON.stringify(obj);
        expect(count(text)).toBe(exact(text));
      }
    },
  );
}

test("short pieces, adjacent merges, special token text and mixed scripts agree with the reference tokenizer", () => {
  let state = 19;
  const pick = (n: number) =>
    (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) % n;
  const parts = [
    "'s",
    "中文",
    "  ",
    "\n",
    "a",
    "ab",
    "ABC",
    "xyz",
    "8",
    "45",
    "992",
    "👨‍💻",
    "क्ष",
    "é",
    "\u0301",
    "\0",
    "/abc",
    "\t",
    "\r\n",
    "<|endoftext|>",
    "\ud800",
    "\udc00",
    "🚦",
    "[",
    '":',
    "☀️",
    "العربية",
    "Русский",
    "___",
    "aaaaa",
    "🍒",
    "⁂",
    "한글",
    "ا",
    "💬",
    "😅",
  ];
  for (let n = 0; n < 1500; n++) {
    const text = Array.from(
      { length: pick(24) + 1 },
      () => parts[pick(parts.length)],
    ).join("");
    expect(count(text)).toBe(exact(text));
  }
  for (const text of [
    "1".repeat(6000),
    "x".repeat(129),
    "Aa".repeat(110),
    "\u0301".repeat(124),
    "😃".repeat(76),
  ]) {
    expect(count(text)).toBe(exact(text));
  }
});
