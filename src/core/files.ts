import { createHash, randomUUID } from "node:crypto";
import type { Download, ElementHandle, Page } from "playwright";
import { z } from "zod";
import { warmFrame, warmSession } from "./fast.js";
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
  let singleEncoded: string | undefined;
  return {
    append(data: Buffer, encoded?: string) {
      if (!data.length) return;
      bytes += data.length;
      if (bytes > LIMIT) throw Error();
      hash.update(data);
      if (includeBase64) {
        singleEncoded = parts.length === 0 ? encoded : undefined;
        parts.push(data);
      }
    },
    finish(name: string) {
      return receipt({
        name,
        bytes,
        sha256: hash.digest("hex"),
        base64: includeBase64
          ? (singleEncoded ??
            (parts.length === 1
              ? parts[0]
              : Buffer.concat(parts, bytes)
            ).toString("base64"))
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
    let prefix = "",
      trailer = "";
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
      // Keep only a short rolling tail, including split EOF markers. When
      // Chromium supplies the entire PDF in one encoded chunk, reuse it.
      trailer = (trailer + data.subarray(-64).toString("latin1")).slice(-64);
      writer.append(data, chunk.base64Encoded ? chunk.data : undefined);
      if (chunk.eof) break;
    }
    signal.throwIfAborted();
    if (
      !sameOrigin(page, s.origin) ||
      prefix !== "%PDF-" ||
      !/%%EOF[\t\n\f\r ]*$/.test(trailer)
    )
      throw Error();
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

// These functions run in a Chromium isolated world. No caller data is embedded
// in source text. Unknown selectors, shadow trees and late UI use Playwright.
function mounted(selector: string, origin: string) {
  if (window !== top || location.origin !== origin) throw Error();
  const nodes = document.getElementsByTagName("*");
  if (nodes.length > 2048) return;
  for (const node of nodes) if (node.shadowRoot) return;
  const targets = document.querySelectorAll(selector);
  return targets.length === 1 ? targets[0] : undefined;
}
async function putFiles(
  this: typeof mounted,
  selector: string,
  origin: string,
  files: FileOp<"upload">["files"],
) {
  const transfer = new DataTransfer();
  let el: Element | undefined;
  // Nothing is written in this block, so any failure is an explicit no-write.
  try {
    el = this(selector, origin);
    const decode = (
      Uint8Array as typeof Uint8Array & {
        fromBase64?: (s: string) => Uint8Array<ArrayBuffer>;
      }
    ).fromBase64;
    if (
      !decode ||
      !(el instanceof HTMLInputElement) ||
      el.type !== "file" ||
      el.webkitdirectory ||
      (!el.multiple && files.length > 1)
    )
      return null;
    for (const f of files)
      transfer.items.add(
        new File([decode(f.base64)], f.name, { type: f.mimeType }),
      );
  } catch {
    return null;
  }
  const input = el;
  const intact = () => {
    const selected = input.files;
    return (
      input.isConnected &&
      input.ownerDocument === document &&
      location.origin === origin &&
      selected?.length === files.length &&
      files.every(
        (f, i) =>
          selected[i].name === f.name &&
          selected[i].size === transfer.files[i].size &&
          selected[i].type === f.mimeType,
      )
    );
  };
  input.files = transfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  if (!intact()) return false;
  // Handlers often clear the control in a microtask or zero-delay timer.
  // Read back in a later task, behind any such work already queued.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return intact();
}

// Only a control that could take a click right now is eligible. Hidden,
// disabled, covered, off-screen and late triggers keep the trial click, so a
// press that never happened is still reported as failed.
function markTrigger(
  this: typeof mounted,
  selector: string,
  origin: string,
  nonce: string,
) {
  const world = window as typeof window & {
    __wpPress: (nonce: string) => void;
    __wpCancel?: () => void;
  };
  let button: Element | undefined;
  try {
    button = this(selector, origin);
  } catch {
    return false;
  }
  if (
    !(button instanceof HTMLButtonElement) ||
    typeof world.__wpPress !== "function"
  )
    return false;
  const target = button;
  const box = target.getBoundingClientRect();
  const hit = document.elementFromPoint(
    box.x + box.width / 2,
    box.y + box.height / 2,
  );
  if (
    !target.checkVisibility({ visibilityProperty: true }) ||
    target.matches(":disabled") ||
    target.closest('[inert],[aria-disabled="true" i]') ||
    !hit ||
    !target.contains(hit)
  )
    return false;
  world.__wpCancel?.();
  // Mark the trusted press itself. Pages may open a dialog on pointerdown,
  // mousedown, focus or mouseup, all of which precede the click event.
  const pressed = (event: PointerEvent) => {
    if (
      event.isTrusted &&
      event.isPrimary &&
      event.button === 0 &&
      event.composedPath().includes(target) &&
      !target.matches(":disabled") &&
      this(selector, origin) === target
    ) {
      world.__wpPress(nonce);
      cancel();
    }
  };
  const cancel = () => {
    window.removeEventListener("pointerdown", pressed, true);
    delete world.__wpCancel;
  };
  world.__wpCancel = cancel;
  window.addEventListener("pointerdown", pressed, true);
  return true;
}

const actionsWorld = "webpilot.actions";
const pressBinding = "__wpPress";
const mountedSource = "(" + mounted.toString() + ")";

async function isolatedTarget(
  page: Page,
  s: FileOp<"upload" | "dialog">,
  signal: AbortSignal,
) {
  const frame = warmFrame(page);
  if (
    !frame ||
    s.selector.length > 512 ||
    !/^[\w\s.#>+\-\[\]="'()*]+$/.test(s.selector)
  )
    return;
  // Reuse the tab's main frame ID only. Resolve the current document and
  // pin its isolated-world object afresh, including after a renderer swap.
  const { session, frameId } = frame;
  try {
    const { executionContextId } = await session.send(
      "Page.createIsolatedWorld",
      { frameId, worldName: actionsWorld },
      { signal },
    );
    // Installing the scoped binding and compiling the pure selector helper
    // are independent. Settle both before arming or releasing either resource.
    const [compiled, bound] = await Promise.allSettled([
      session.send(
        "Runtime.evaluate",
        {
          contextId: executionContextId,
          expression: mountedSource,
        },
        { signal },
      ),
      s.op === "dialog"
        ? session.send(
            "Runtime.addBinding",
            { name: pressBinding, executionContextName: actionsWorld },
            { signal },
          )
        : undefined,
    ]);
    const evaluated =
      compiled.status === "fulfilled" ? compiled.value : undefined;
    const objectId = evaluated?.result.objectId;
    if (
      objectId &&
      !evaluated?.exceptionDetails &&
      bound.status === "fulfilled"
    )
      return { session, executionContextId, objectId };
    // Failed setup has not dispatched an action. Release even partial state
    // before falling back to Playwright's trial click or native upload.
    await Promise.all([
      s.op === "dialog" &&
        session
          .send(
            "Runtime.removeBinding",
            { name: pressBinding },
            { timeout: 500 },
          )
          .catch(() => {}),
      objectId &&
        session
          .send("Runtime.releaseObject", { objectId }, { timeout: 500 })
          .catch(() => {}),
    ]);
    signal.throwIfAborted();
  } catch {
    signal.throwIfAborted();
  }
}

async function directUpload(
  page: Page,
  s: FileOp<"upload">,
  signal: AbortSignal,
  dispatch: (flag: boolean) => void,
) {
  const prepared = await isolatedTarget(page, s, signal);
  if (!prepared) return;
  const { session, objectId } = prepared;
  try {
    signal.throwIfAborted();
    if (!sameOrigin(page, s.origin)) return fail("Unexpected target.");
    // A disconnect after sending is ambiguous. Only an explicit null result
    // means no write happened, allowing the normal auto-wait path to run.
    dispatch(true);
    const { result, exceptionDetails } = await session.send(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: putFiles.toString(),
        arguments: [s.selector, s.origin, s.files].map((value) => ({ value })),
        awaitPromise: true,
        returnByValue: true,
      },
      { signal },
    );
    signal.throwIfAborted();
    if (exceptionDetails || !sameOrigin(page, s.origin)) throw Error();
    if (result.value === null) {
      dispatch(false);
      return;
    }
    if (result.value !== true) throw Error();
    return receipt({
      selected: s.files.map((f) => ({
        name: f.name,
        size: Buffer.byteLength(f.base64, "base64"),
      })),
    });
  } finally {
    await session
      .send("Runtime.releaseObject", { objectId }, { timeout: 500 })
      .catch(() => {});
  }
}

// A prompt handler is only eligible after Chromium reports a trusted primary
// press on this exact button. The binding lives in an isolated world. Its
// invocation must also carry this operation's token and execution context.
async function guardedPress(
  page: Page,
  s: FileOp<"dialog">,
  signal: AbortSignal,
) {
  const prepared = await isolatedTarget(page, s, signal);
  if (!prepared) return;
  const { session, objectId, executionContextId } = prepared;
  const name = pressBinding,
    nonce = randomUUID();
  let active = false,
    installed = false,
    press!: (matched: boolean) => void;
  const pressed = new Promise<boolean>((resolve) => {
    press = resolve;
  });
  const marker = (e: {
    name: string;
    executionContextId: number;
    payload: string;
  }) => {
    if (
      active &&
      e.name === name &&
      e.executionContextId === executionContextId &&
      e.payload === nonce
    )
      press(true);
  };
  let cleaned = false;
  const cleanup = async () => {
    active = false;
    if (cleaned) return;
    cleaned = true;
    session.off("Runtime.bindingCalled", marker);
    await Promise.all([
      session
        .send(
          "Runtime.callFunctionOn",
          {
            objectId,
            functionDeclaration: "function(){window.__wpCancel?.()}",
          },
          { timeout: 500 },
        )
        .catch(() => {}),
      session
        .send("Runtime.removeBinding", { name }, { timeout: 500 })
        .catch(() => {}),
    ]);
    await session
      .send("Runtime.releaseObject", { objectId }, { timeout: 500 })
      .catch(() => {});
  };
  try {
    session.on("Runtime.bindingCalled", marker);
    const { result, exceptionDetails } = await session.send(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: markTrigger.toString(),
        arguments: [s.selector, s.origin, nonce].map((value) => ({ value })),
        returnByValue: true,
      },
      { signal },
    );
    if (exceptionDetails || result.value !== true) return;
    installed = true;
    return {
      arm() {
        active = true;
      },
      // Chromium reports the binding and the dialog from different processes.
      // Allow the earlier press to arrive second. The dialog stays blocked.
      async ready() {
        const timer = setTimeout(() => press(false), 100);
        try {
          return await pressed;
        } finally {
          clearTimeout(timer);
        }
      },
      cleanup,
    };
  } catch {
    signal.throwIfAborted();
  } finally {
    if (!installed) await cleanup();
  }
}

async function trigger(
  page: Page,
  target: ElementHandle,
  s: Exclude<FileStep, { op: "pdf" }>,
  signal: AbortSignal,
  gate?: { ready: () => Promise<boolean> },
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
            const pressed = !gate || (await gate.ready());
            if (
              signal.aborted ||
              !pressed ||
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

// An aborted caller can return before its CDP setup or teardown settles.
// Hold the shared binding and cancel hook until the actual operation ends,
// including failed setup. Other tabs and non-dialog actions stay independent.
const dialogTails = new WeakMap<Page, Promise<void>>();
function exclusiveDialog(page: Page, run: () => Promise<Reply>) {
  const previous = dialogTails.get(page) ?? Promise.resolve();
  const action = previous.then(run);
  const release = () => {
    if (dialogTails.get(page) === tail) dialogTails.delete(page);
  };
  const tail = action.then(release, release);
  dialogTails.set(page, tail);
  return action;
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
      if (s.op === "dialog" && !sameOrigin(page, s.origin))
        return fail("Unexpected page origin.");
      if (s.op === "pdf") return print(page, s, active);
      if (s.op === "upload" && !s.chooser) {
        const result = await directUpload(page, s, active, (v) => {
          dispatched = v;
        });
        if (result) return result;
      }
      // Pin one element in the currently authorized main document. Never
      // resolve the selector again after a redirect or renderer replacement.
      const frame = page.mainFrame();
      const css = "css=" + s.selector;
      // Prepare the press marker while Playwright resolves the target. If the
      // page swaps the element in between, its press cannot match the marker.
      const preparing =
        s.op === "dialog"
          ? guardedPress(page, s, active).catch(() => undefined)
          : undefined;
      let target: ElementHandle | undefined;
      try {
        // Resolve an attached control without starting an auto-wait loop on
        // the common path. Retain strict selection and auto-wait for late UI.
        const attached = await frame.$(css, { strict: true });
        const element =
          attached ??
          (await frame
            .locator(css)
            .elementHandle({ signal: active, timeout: 0 }));
        target = element;
        active.throwIfAborted();
        if (!sameOrigin(page, s.origin)) return fail("Unexpected target.");
        // Frame ownership does not depend on marker setup. Both must
        // resolve before this operation can dispatch or accept a dialog.
        const ownership = element.ownerFrame().catch(() => null);
        const gate = await preparing;
        // A target that appeared late needs the trial below instead.
        if (!attached) await gate?.cleanup();
        const armed = attached ? gate : undefined;
        active.throwIfAborted();
        if (!sameOrigin(page, s.origin)) return fail("Unexpected target.");
        // Keep Playwright's real actionability checks. Outside the guarded
        // Chromium path, preflight the click before arming dialog acceptance.
        const [owner] = await Promise.all([
          ownership,
          s.op === "dialog" && !armed
            ? element.click({ trial: true, signal: active, timeout: 0 })
            : undefined,
        ]);
        if (owner !== frame || !sameOrigin(page, s.origin))
          return fail("Unexpected target.");
        active.throwIfAborted();
        dispatched = true;
        armed?.arm();
        return await trigger(page, element, s, active, armed);
      } finally {
        await Promise.all([
          preparing?.then((gate) => gate?.cleanup()),
          target?.dispose().catch(() => {}),
        ]);
      }
    };
    try {
      active.throwIfAborted();
      const stopped = new Promise<never>((_, reject) => {
        active.addEventListener("abort", () => reject(Error()), { once: true });
      });
      const pending =
        s.op === "dialog" ? exclusiveDialog(page, operation) : operation();
      return await Promise.race([pending, stopped]);
    } catch (error) {
      // Playwright quotes the matched markup. Report only the rule it broke.
      if (!dispatched && String(error).includes("strict mode violation"))
        return fail(
          "Selector must match exactly one element. Narrow it and retry. No action performed.",
        );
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
