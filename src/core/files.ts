import { createHash } from "node:crypto";
import type { Download, ElementHandle, Page } from "playwright";
import { z } from "zod";
import { warmSession } from "./fast.js";
import type { Reply } from "./engine.js";

const LIMIT = 4 * 1024 * 1024;
const leaf = z
  .string()
  .max(160)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}_ .()-]*$/u)
  .refine((s) => !/[. ]$/.test(s) && Buffer.byteLength(s) <= 240);
const payload = z.strictObject({
  name: leaf,
  mimeType: z
    .string()
    .max(128)
    .regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/),
  // Validate alphabet, alignment and unused pad bits before the single decode.
  // Buffer.from alone accepts malformed or non-canonical base64.
  base64: z
    .string()
    .max(4 * Math.ceil(LIMIT / 3))
    .refine((s) => {
      if (s.length % 4 || s.length > 4 * Math.ceil(LIMIT / 3)) return false;
      const padding = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
      const content = s.slice(0, s.length - padding);
      if (/[^A-Za-z0-9+/]/.test(content)) return false;
      if (padding === 2) return /[AQgw]$/.test(content);
      return !padding || /[AEIMQUYcgkosw048]$/.test(content);
    }),
});
const common = {
  origin: z
    .string()
    .max(2048)
    .refine((s) => {
      try {
        return (
          /^https?:\/\//.test(s) && !s.includes("*") && new URL(s).origin === s
        );
      } catch {
        return false;
      }
    }),
  timeout: z.number().int().min(1).max(60000).optional(),
};
const target = {
  ...common,
  selector: z
    .string()
    .min(1)
    .max(2048)
    .refine((s) => !s.includes(">>")),
};
const artifact = {
  includeBase64: z.boolean().optional(),
};
export const fileShapes = {
  upload: {
    ...target,
    chooser: z.boolean().optional(),
    files: z
      .array(payload)
      .min(1)
      .max(4)
      .refine(
        (xs) =>
          xs.reduce(
            (size, x) => size + Buffer.byteLength(x.base64, "base64"),
            0,
          ) <= LIMIT,
      ),
  },
  download: { ...target, ...artifact, filename: leaf.optional() },
  pdf: {
    ...common,
    ...artifact,
    format: z.enum(["Letter", "A4", "Legal"]).optional(),
    printBackground: z.boolean().optional(),
    landscape: z.boolean().optional(),
  },
  dialog: {
    ...target,
    kind: z.enum(["alert", "confirm", "prompt", "beforeunload"]),
    message: z.string().max(2048),
    accept: z.boolean(),
    promptText: z.string().max(4096).optional(),
  },
};
type Shapes = typeof fileShapes;
export type FileStep = {
  [K in keyof Shapes]: { op: K } & z.infer<z.ZodObject<Shapes[K]>>;
}[keyof Shapes];
type FileOp<K> = Extract<FileStep, { op: K }>;

function matchesOrigin(url: string, origin: string) {
  return URL.parse(url)?.origin === origin;
}
function sameOrigin(page: Page, origin: string) {
  return !page.isClosed() && matchesOrigin(page.url(), origin);
}
function fail(text: string): Reply {
  return { status: "failed", text };
}
function receipt(value: object): Reply {
  return { status: "verified", text: JSON.stringify(value) };
}
// Hash in transit. Keep bytes only for callers that request inline data.
function artifactWriter(includeBase64?: boolean) {
  const hash = createHash("sha256");
  const parts: Buffer[] = [];
  let bytes = 0;
  return {
    append(data: Buffer) {
      bytes += data.length;
      if (bytes > LIMIT) throw Error();
      hash.update(data);
      if (includeBase64) parts.push(data);
    },
    finish(name: string) {
      return receipt({
        name,
        bytes,
        sha256: hash.digest("hex"),
        base64: includeBase64
          ? (parts.length === 1
              ? parts[0]
              : Buffer.concat(parts, bytes)
            ).toString("base64")
          : undefined,
      });
    },
  };
}

// Only retain bounded chunks, including when the browser is on a remote host.
async function collect(
  download: Download,
  s: FileOp<"download">,
  signal: AbortSignal,
) {
  const url = new URL(download.url());
  if (
    url.origin !== s.origin ||
    !["blob:", "http:", "https:"].includes(url.protocol)
  )
    throw Error();
  const name = download.suggestedFilename();
  if (s.filename && name !== s.filename) throw Error();
  signal.throwIfAborted();
  const cancel = () => void download.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  const stream = await download
    .createReadStream()
    .finally(() => signal.removeEventListener("abort", cancel));
  const stop = () => stream.destroy();
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const writer = artifactWriter(s.includeBase64);
    for await (const part of stream) writer.append(part);
    signal.throwIfAborted();
    return writer.finish(leaf.safeParse(name).success ? name : "download.bin");
  } finally {
    signal.removeEventListener("abort", stop);
    stream.destroy();
  }
}

// page.pdf buffers the entire result. Use Chromium's streaming protocol
// so a document cannot grow the Node worker beyond the artifact budget.
async function print(page: Page, s: FileOp<"pdf">, signal: AbortSignal) {
  // Borrow only this page's already-attached driver. A cold or externally
  // supplied page gets a short-lived session owned by this action.
  const borrowed = warmSession(page);
  const session = borrowed ?? (await page.context().newCDPSession(page));
  let handle: string | undefined;
  try {
    signal.throwIfAborted();
    if (!sameOrigin(page, s.origin)) throw Error();
    const [paperWidth, paperHeight] = {
      A4: [210 / 25.4, 297 / 25.4],
      Letter: [8.5, 11],
      Legal: [8.5, 14],
    }[s.format ?? "Letter"];
    const result = await session.send(
      "Page.printToPDF",
      {
        paperWidth,
        paperHeight,
        landscape: s.landscape,
        printBackground: s.printBackground,
        transferMode: "ReturnAsStream",
      },
      // The outer race returns immediately on cancellation. Keep the
      // shared session's response long enough to release its stream handle.
      borrowed ? { timeout: 60000 } : { signal },
    );
    handle = result.stream;
    if (!handle) throw Error();
    signal.throwIfAborted();
    const writer = artifactWriter(s.includeBase64);
    let prefix = "";
    while (true) {
      const chunk = await session.send(
        "IO.read",
        { handle, size: 512 * 1024 },
        { signal },
      );
      const data = Buffer.from(
        chunk.data,
        chunk.base64Encoded ? "base64" : "utf8",
      );
      if (!chunk.eof && !data.length) throw Error();
      if (prefix.length < 5)
        prefix += data.subarray(0, 5 - prefix.length).toString("latin1");
      writer.append(data);
      if (chunk.eof) break;
    }
    signal.throwIfAborted();
    if (!sameOrigin(page, s.origin) || prefix !== "%PDF-") throw Error();
    return writer.finish("page.pdf");
  } finally {
    if (handle)
      await session
        .send("IO.close", { handle }, { timeout: 500 })
        .catch(() => {});
    if (!borrowed) await session.detach().catch(() => {});
  }
}

async function upload(
  page: Page,
  input: ElementHandle,
  s: FileOp<"upload">,
  signal: AbortSignal,
) {
  if (
    (s.chooser && (await input.ownerFrame()) !== page.mainFrame()) ||
    !sameOrigin(page, s.origin)
  )
    throw Error();
  const files = s.files.map(({ name, mimeType, base64 }) => ({
    name,
    mimeType,
    buffer: Buffer.from(base64, "base64"),
  }));
  await input.setInputFiles(files, { signal, timeout: 0 });
  const sizes = files.map(({ name, buffer }) => ({
    name,
    size: buffer.length,
  }));
  const matches = await input.evaluate((el, expected) => {
    const selected = (el as HTMLInputElement).files;
    return (
      selected?.length === expected.length &&
      expected.every(
        ({ name, size }, i) =>
          selected[i].name === name && selected[i].size === size,
      )
    );
  }, sizes);
  if (!matches || !sameOrigin(page, s.origin)) throw Error();
  return receipt({ selected: sizes });
}

async function trigger(
  page: Page,
  target: ElementHandle,
  s: Exclude<FileStep, { op: "pdf" }>,
  signal: AbortSignal,
) {
  const click = () => target.click({ signal, timeout: 0, noWaitAfter: true });
  switch (s.op) {
    case "upload": {
      if (!s.chooser) return upload(page, target, s, signal);
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser", { signal, timeout: 0 }),
        click(),
      ]);
      const input = chooser.element();
      try {
        return await upload(page, input, s, signal);
      } finally {
        await input.dispose().catch(() => {});
      }
    }
    case "download": {
      let item: Download | undefined;
      // Capture the event even if the triggering click fails after dispatch.
      try {
        const [download] = await Promise.all([
          page
            .waitForEvent("download", { signal, timeout: 0 })
            .then((d) => (item = d)),
          click(),
        ]);
        return await collect(download, s, signal);
      } finally {
        if (item) {
          await item.cancel().catch(() => {});
          await item.delete().catch(() => {});
        }
      }
    }
    case "dialog": {
      // A synchronous dialog blocks click completion. Handle the first event
      // as it arrives, never accept an unexpected or expired prompt.
      await Promise.all([
        page
          .waitForEvent("dialog", { signal, timeout: 0 })
          .then(async (dialog) => {
            if (
              signal.aborted ||
              dialog.page() !== page ||
              !sameOrigin(page, s.origin) ||
              dialog.type() !== s.kind ||
              dialog.message() !== s.message ||
              page.frames().some((f) => !matchesOrigin(f.url(), s.origin))
            ) {
              await dialog.dismiss();
              throw Error();
            }
            if (s.accept) await dialog.accept(s.promptText);
            else await dialog.dismiss();
          }),
        click(),
      ]);
      return receipt({ kind: s.kind, accepted: s.accept });
    }
  }
}

export class FileActions {
  async run(
    page: Page,
    s: FileStep,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<Reply> {
    if (!sameOrigin(page, s.origin)) return fail("Unexpected page origin.");
    if (
      s.op === "dialog" &&
      s.promptText !== undefined &&
      !(s.accept && s.kind === "prompt")
    )
      return fail("Only accepted prompts take promptText.");
    const scope = new AbortController();
    const active = AbortSignal.any([
      scope.signal,
      AbortSignal.timeout(s.timeout ?? timeout),
      ...(signal ? [signal] : []),
    ]);
    let dispatched = false;
    const operation = async () => {
      active.throwIfAborted();
      if (s.op === "pdf") return print(page, s, active);
      // Pin one element in the currently authorized main document. Never
      // resolve the selector again after a redirect or renderer replacement.
      const frame = page.mainFrame();
      const css = "css=" + s.selector;
      // Resolve an attached control without starting an auto-wait loop on
      // the common path. Retain strict selection and auto-wait for late UI.
      const target =
        (await frame.$(css, { strict: true })) ??
        (await frame
          .locator(css)
          .elementHandle({ signal: active, timeout: 0 }));
      try {
        active.throwIfAborted();
        if (!sameOrigin(page, s.origin)) return fail("Unexpected target.");
        // A trial never arms a handler. Overlap its actionability checks with
        // the owner lookup and complete both before dispatching a real click.
        const [owner] = await Promise.all([
          target.ownerFrame(),
          s.op === "dialog"
            ? target.click({ trial: true, signal: active, timeout: 0 })
            : undefined,
        ]);
        if (owner !== frame || !sameOrigin(page, s.origin))
          return fail("Unexpected target.");
        active.throwIfAborted();
        dispatched = true;
        return await trigger(page, target, s, active);
      } finally {
        await target.dispose().catch(() => {});
      }
    };
    try {
      const stopped = new Promise<never>((_, reject) => {
        active.addEventListener("abort", () => reject(Error()), { once: true });
      });
      return await Promise.race([operation(), stopped]);
    } catch {
      return dispatched
        ? {
            status: "unconfirmed",
            text: "File or dialog action unconfirmed. Check the page before retrying.",
          }
        : fail("Check the page, selector and browser support.");
    } finally {
      scope.abort();
    }
  }
}
