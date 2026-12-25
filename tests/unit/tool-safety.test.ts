import { expect, test, vi } from "vitest";
import { browserTool } from "../../src/tools";
import { count } from "../../src/core/view";

const open = {
  name: "webpilot_read",
  call_id: "call_01",
  arguments: '{"page":"ok"}',
};
const claude = { name: open.name, id: "toolu_01", input: { page: "ok" } };

test.each([0, 31, 32.1, 8193, Infinity, NaN])(
  "rejects invalid token budget %s",
  (maxTokens) => {
    expect(() => browserTool({ ok: async () => "yes" }, { maxTokens })).toThrow(
      /result tokens/,
    );
  },
);
test.each([
  'A quote " and a slash \\ and newline\n',
  "😸 é ñ こんにちは 🌍 ",
  "a\tb\nc\r\n",
  "<|endoftext|> ",
])(
  "bounds the entire escaped tool result with both SDKs %#",
  async (sample) => {
    const raw = sample.repeat(120);
    const tool = browserTool({ ok: async () => raw }, { maxTokens: 64 });
    const { output } = await tool.openaiResult(open);
    const result = await tool.anthropicResult(claude);
    expect(result.content).toBe(output);
    expect(result.is_error).toBe(false);
    expect(count(output)).toBeLessThanOrEqual(64);
    const body = JSON.parse(output);
    expect(body.ok).toBe(true);
    expect(body.truncated).toBe(true);
    expect(body.text.length).toBeGreaterThan(0);
    expect(raw.startsWith(body.text)).toBe(true);
    expect(body.omittedCodeUnits).toBe(raw.length - body.text.length);
    expect(body.text).not.toMatch(/[\ud800-\udfff]/u);
  },
);
test("uses the o200k budget beyond the conservative UTF-8 byte bound", async () => {
  const raw = " the".repeat(40);
  const tool = browserTool({ ok: async () => raw }, { maxTokens: 64 });
  const { output } = await tool.openaiResult(open);
  expect(Buffer.byteLength(output)).toBeGreaterThan(64);
  expect(count(output)).toBeLessThanOrEqual(64);
  expect(JSON.parse(output)).toEqual({ ok: true, text: raw, truncated: false });
});
test("caps long uninterrupted content without splitting an emoji or encoding an unbounded run", async () => {
  const text = "🌍".repeat(100000);
  const { output } = await browserTool({ ok: async () => text }).openaiResult(
    open,
  );
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(2048);
  const body = JSON.parse(output);
  expect(body.text.length).toBeGreaterThan(0);
  expect(text.startsWith(body.text)).toBe(true);
  expect(body.text.length % 2).toBe(0);
  expect(body.omittedCodeUnits).toBe(text.length - body.text.length);
});
test("keeps the legacy character ceiling when tokens are plentiful", async () => {
  const text = "a ".repeat(3999) + "a🌻tail";
  const tool = browserTool({ ok: async () => text }, { maxTokens: 8192 });
  const body = JSON.parse((await tool.anthropicResult(claude)).content);
  expect(body.text).toBe(text.slice(0, 7999));
  expect(body.omittedCodeUnits).toBe(6);
});
test("preserves formatting and strips unsafe display controls", async () => {
  const tool = browserTool({
    ok: async () => "line\t1\nline\u202e2\u0000\udfff",
  });
  expect(JSON.parse((await tool.openaiResult(open)).output)).toEqual({
    ok: true,
    text: "line\t1\nline 2 \ufffd",
    truncated: false,
  });
});
test("never echoes job errors, invalid values or arguments", async () => {
  const marker = "only-in-job-errors";
  for (const job of [
    async () => {
      throw new Error(marker);
    },
    async () => ({ text: marker }),
  ]) {
    const tool = browserTool(
      { ok: job as unknown as () => Promise<string> },
      { maxTokens: 32 },
    );
    const { output } = await tool.openaiResult(open);
    const result = await tool.anthropicResult(claude);
    expect(result.is_error).toBe(true);
    expect(output).toBe(result.content);
    expect(output).not.toContain(marker);
    expect(count(output)).toBeLessThanOrEqual(32);
  }
});
test("rejects oversized input and inherited or accessor page keys without side effects", async () => {
  const job = vi.fn(async () => "hello");
  const getter = vi.fn(() => "ok");
  const tool = browserTool({ ok: job });
  const result = await tool.openaiResult({
    ...open,
    arguments: " ".repeat(4096) + open.arguments,
  });
  expect(JSON.parse(result.output).ok).toBe(false);
  for (const input of [
    Object.create({ page: "ok" }),
    Object.defineProperty({}, "page", { get: getter }),
    { page: "ok", secret: "private" },
  ]) {
    const r = await tool.anthropicResult({ ...claude, input });
    expect(r.is_error).toBe(true);
    expect(r.content).not.toContain("private");
  }
  expect(job).not.toHaveBeenCalled();
  expect(getter).not.toHaveBeenCalled();
});
test.each(["", "private\nvalue", "id\u202e", "x".repeat(257)])(
  "rejects malformed correlation metadata before executing a job %#",
  async (id) => {
    const job = vi.fn(async () => "hello");
    const tool = browserTool({ ok: job });
    await expect(tool.openaiResult({ ...open, call_id: id })).rejects.toThrow(
      /^Invalid tool call ID$/,
    );
    await expect(tool.anthropicResult({ ...claude, id })).rejects.toThrow(
      /^Invalid tool call ID$/,
    );
    expect(job).not.toHaveBeenCalled();
  },
);
