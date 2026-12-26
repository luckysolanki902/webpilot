import { test, expect, vi } from "vitest";
import type { Page } from "playwright";
import { z } from "zod";
import { FileActions, fileShapes } from "../../src/core/files";

const file = { name: "receipt.txt", mimeType: "text/plain", base64: "aGk=" };
const request = {
  origin: "https://example.org",
  selector: "#receipt",
  files: [file],
};
const schema = z.strictObject(fileShapes.upload);

test.each([
  "",
  "file:///tmp",
  "https://*.example.org",
  "https://example.org/",
  "https://a:b@example.org",
  "https://example.org?api=x",
  "https://example.org/path",
  "null",
  "ftp://example.org",
])("requires an exact HTTP(S) origin %j", (origin) => {
  expect(schema.safeParse({ ...request, origin }).success).toBe(false);
});

test.each([
  { name: "../../private.txt" },
  { name: "C:\\file" },
  { name: "/tmp/data" },
  { name: "a\u202e.pdf" },
  { name: "x\n" },
  { name: "a\0b" },
  { name: "name." },
  { name: ".env" },
  { base64: "abc" },
  { base64: "aGk=\n" },
  { base64: "!!!" },
  { base64: "Zh==" },
  { mimeType: "text/html; key=value" },
  { mimeType: "text/\nplain" },
  { path: "a.txt" },
])("rejects path, encoding and metadata abuse %#", (extra) => {
  expect(
    schema.safeParse({ ...request, files: [{ ...file, ...extra }] }).success,
  ).toBe(false);
});
test("bounds decoded size across files, selector scope, deadlines and caller-controlled paths", () => {
  const max = {
    ...file,
    base64: Buffer.alloc(4 * 1024 * 1024).toString("base64"),
  };
  expect(schema.safeParse({ ...request, files: [max] }).success).toBe(true);
  for (const extra of [
    { files: [max, file] },
    { files: [] },
    { files: Array(5).fill(file) },
    { files: ["/tmp/local.txt"] },
    { selector: "iframe >> internal:control=enter-frame >> css=input" },
    { timeout: 0 },
    { timeout: 60001 },
  ])
    expect(schema.safeParse({ ...request, ...extra }).success).toBe(false);
  for (const [key, shape] of Object.entries(fileShapes)) {
    const s = z.strictObject(shape);
    expect(() => z.toJSONSchema(s)).not.toThrow();
    const args = {
      origin: request.origin,
      ...(key === "pdf" ? {} : { selector: "#file" }),
      ...(key === "upload" ? { files: [file] } : {}),
      ...(key === "dialog"
        ? { kind: "alert", message: "Hi", accept: true }
        : {}),
    };
    expect(s.safeParse(args).success).toBe(true);
    expect(s.safeParse({ ...args, path: "secret" }).success).toBe(false);
  }
});
test("stops oversized or malformed PDF streams and releases the session", async () => {
  for (const data of [Buffer.from("invalid"), Buffer.alloc(65536)]) {
    const send = vi.fn(async (method: string) => {
      if (method === "Page.printToPDF") return { stream: "h" };
      return {
        data: data.toString("base64"),
        base64Encoded: true,
        eof: data.length < 65536,
      };
    });
    const detach = vi.fn(async () => {});
    const page = {
      isClosed: () => false,
      url: () => request.origin,
      context: () => ({ newCDPSession: async () => ({ send, detach }) }),
    } as unknown as Page;
    expect(
      (
        await new FileActions().run(
          page,
          { op: "pdf", origin: request.origin },
          5000,
        )
      ).status,
    ).toBe("failed");
    expect(send.mock.calls.at(-1)?.[0]).toEqual("IO.close");
    expect(send.mock.calls.length).toBeLessThanOrEqual(67);
    expect(detach).toHaveBeenCalledOnce();
  }
});
