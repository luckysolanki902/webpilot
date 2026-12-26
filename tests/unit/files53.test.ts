import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { test, expect, vi } from "vitest";
import { FileActions } from "../../src/core/files.js";
vi.mock("../../src/core/fast.js", () => ({
  warmSession: (page: { session: unknown }) => page.session,
  warmFrame: (page: { session: unknown }) => ({
    session: page.session,
    frameId: "main",
  }),
}));
const origin = "https://test.example";
const run = new FileActions();
type Params = Record<string, unknown>;
const request = {
  op: "upload" as const,
  origin,
  selector: "#draft",
  files: [{ name: "sample.txt", mimeType: "text/plain", base64: "eHl6" }],
};
const dialog = {
  op: "dialog" as const,
  origin,
  selector: "#ask",
  kind: "prompt" as const,
  message: "Name?",
  accept: true,
  promptText: "private",
};
const pdf = { op: "pdf" as const, origin, includeBase64: true };
function sessionPage(
  send: (method: string, params: Params) => Promise<unknown>,
) {
  const session = Object.assign(new EventEmitter(), {
    send: vi.fn(send),
    detach: vi.fn(),
  });
  const frame = { $: vi.fn() };
  const page = {
    session,
    url: () => origin,
    isClosed: () => false,
    mainFrame: () => frame,
    frames: () => [],
    waitForEvent: vi.fn(),
  };
  return {
    page: page as unknown as Page,
    session,
    frame,
    wait: page.waitForEvent,
  };
}
function setup(method: string) {
  if (method === "Page.getFrameTree")
    return { frameTree: { frame: { id: "main" } } };
  if (method === "Page.createIsolatedWorld") return { executionContextId: 43 };
  if (method === "Runtime.evaluate")
    return { result: { objectId: "unique-object" } };
  return {};
}
test.each(["throw", "exception", "unknown", "false", "abort"])(
  "an ambiguous upload (%s) never falls through to a second write",
  async (mode) => {
    const ctrl = new AbortController();
    const { page, session, frame } = sessionPage(async (method) => {
      if (method === "Runtime.callFunctionOn") {
        if (mode === "throw") throw Error("data on wire");
        if (mode === "abort") ctrl.abort();
        if (mode === "exception")
          return { exceptionDetails: {}, result: { value: null } };
        return { result: { value: mode === "false" ? false : undefined } };
      }
      return setup(method);
    });
    const reply = await run.run(page, request, 500, ctrl.signal);
    expect(reply.status).toBe("unconfirmed");
    expect(reply.text).not.toContain("sample.txt");
    expect(frame.$).not.toHaveBeenCalled();
    expect(
      session.send.mock.calls.filter(
        ([method]) => method === "Runtime.callFunctionOn",
      ),
    ).toHaveLength(1);
    expect(
      session.send.mock.calls.some(
        ([method]) => method === "Runtime.releaseObject",
      ),
    ).toBe(true);
    expect(session.detach).not.toHaveBeenCalled();
  },
);
test("an explicit no-write result allows one normal lookup", async () => {
  const { page, session, frame } = sessionPage(async (method) =>
    method === "Runtime.callFunctionOn"
      ? { result: { value: null } }
      : setup(method),
  );
  frame.$.mockRejectedValue(new Error("ambiguous target"));
  expect((await run.run(page, request, 500)).status).toBe("failed");
  expect(frame.$).toHaveBeenCalledWith("css=#draft", { strict: true });
  expect(session.detach).not.toHaveBeenCalled();
});
test.each(["context", "nonce", "name", "stale"])(
  "a wrong or expired %s cannot authorize an otherwise matching dialog",
  async (mode) => {
    let nonce: string | undefined;
    const { page, session, frame, wait } = sessionPage(
      async (method, params) => {
        if (method === "Runtime.callFunctionOn" && params.arguments) {
          nonce = (params.arguments as { value: string }[])[2]?.value;
          if (mode === "stale")
            session.emit("Runtime.bindingCalled", {
              executionContextId: 43,
              name: "__wpPress",
              payload: nonce,
            });
          return { result: { value: true } };
        }
        return setup(method);
      },
    );
    let resolveDialog!: (value: unknown) => void;
    const opened = new Promise<unknown>((resolve) => {
      resolveDialog = resolve;
    });
    const d = {
      page: () => page,
      type: () => "prompt",
      message: () => "Name?",
      accept: vi.fn(),
      dismiss: vi.fn(),
    };
    wait.mockReturnValue(opened);
    frame.$.mockResolvedValue({
      ownerFrame: async () => frame,
      click: async () => {
        if (mode !== "stale")
          session.emit("Runtime.bindingCalled", {
            executionContextId: mode === "context" ? 44 : 43,
            name: mode === "name" ? "other" : "__wpPress",
            payload: mode === "nonce" ? "wrong" : nonce,
          });
        resolveDialog(d);
      },
      dispose: async () => {},
    });
    expect((await run.run(page, dialog, 500)).status).toBe("unconfirmed");
    expect(d.accept).not.toHaveBeenCalled();
    expect(d.dismiss).toHaveBeenCalledOnce();
    expect(session.listenerCount("Runtime.bindingCalled")).toBe(0);
    expect(
      session.send.mock.calls.some(([m]) => m === "Runtime.removeBinding"),
    ).toBe(true);
  },
);
test.each([
  ["late", "verified"],
  ["never", "unconfirmed"],
])(
  "a press report that arrives %s after the dialog is bounded",
  async (mode, status) => {
    let nonce = "";
    const { page, session, frame, wait } = sessionPage(
      async (method, params) => {
        if (method === "Runtime.callFunctionOn" && params.arguments) {
          nonce = (params.arguments as { value: string }[])[2].value;
          return { result: { value: true } };
        }
        return setup(method);
      },
    );
    const d = {
      page: () => page,
      type: () => "prompt",
      message: () => "Name?",
      accept: vi.fn(),
      dismiss: vi.fn(),
    };
    wait.mockResolvedValue(d);
    frame.$.mockResolvedValue({
      ownerFrame: async () => frame,
      click: async () => {
        if (mode === "late")
          setTimeout(
            () =>
              session.emit("Runtime.bindingCalled", {
                executionContextId: 43,
                name: "__wpPress",
                payload: nonce,
              }),
            20,
          );
      },
      dispose: async () => {},
    });
    expect((await run.run(page, dialog, 1000)).status).toBe(status);
    expect(d.accept).toHaveBeenCalledTimes(mode === "late" ? 1 : 0);
    expect(d.dismiss).toHaveBeenCalledTimes(mode === "late" ? 0 : 1);
    expect(session.listenerCount("Runtime.bindingCalled")).toBe(0);
  },
);
test("an ineligible trigger is reported as failed because no click was sent", async () => {
  const { page, frame, session, wait } = sessionPage(async (method, params) =>
    method === "Runtime.callFunctionOn" && params.arguments
      ? { result: { value: false } }
      : setup(method),
  );
  const click = vi.fn(async () => {
    throw Error("not actionable");
  });
  frame.$.mockResolvedValue({
    ownerFrame: async () => frame,
    click,
    dispose: async () => {},
  });
  expect((await run.run(page, dialog, 500)).status).toBe("failed");
  expect(click).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ trial: true }),
  );
  expect(wait).not.toHaveBeenCalled();
  expect(
    session.send.mock.calls.filter(([m]) => m === "Runtime.removeBinding"),
  ).toHaveLength(1);
});
test("successive prompts reuse one binding name without accepting the preceding nonce", async () => {
  const presses: string[] = [];
  const { page, session, frame, wait } = sessionPage(async (method, params) => {
    if (method === "Runtime.callFunctionOn" && params.arguments) {
      presses.push((params.arguments as { value: string }[])[2].value);
      return { result: { value: true } };
    }
    return setup(method);
  });
  const accept = vi.fn(),
    dismiss = vi.fn();
  wait.mockResolvedValue({
    page: () => page,
    type: () => dialog.kind,
    message: () => dialog.message,
    accept,
    dismiss,
  });
  frame.$.mockResolvedValue({
    ownerFrame: async () => frame,
    click: async () => {
      // Replay the first valid payload for the second prompt.
      session.emit("Runtime.bindingCalled", {
        name: "__wpPress",
        executionContextId: 43,
        payload: presses[0],
      });
    },
    dispose: async () => {},
  });
  expect((await run.run(page, dialog, 1000)).status).toBe("verified");
  expect((await run.run(page, dialog, 1000)).status).toBe("unconfirmed");
  expect(new Set(presses).size).toBe(2);
  expect(accept).toHaveBeenCalledExactlyOnceWith(dialog.promptText);
  expect(dismiss).toHaveBeenCalledOnce();
  expect(session.listenerCount("Runtime.bindingCalled")).toBe(0);
  expect(
    session.send.mock.calls
      .filter(([m]) => m.endsWith("Binding"))
      .map(([m, args]) => [m, args.name]),
  ).toEqual([
    ["Runtime.addBinding", "__wpPress"],
    ["Runtime.removeBinding", "__wpPress"],
    ["Runtime.addBinding", "__wpPress"],
    ["Runtime.removeBinding", "__wpPress"],
  ]);
});
test.each(["missing", "trailing", "empty", "corrupt"])(
  "PDF rejects %s trailer and releases the borrowed stream",
  async (mode) => {
    const content =
      "%PDF-1.4\n" +
      ({
        missing: "%%EO",
        trailing: "%%EOF\nextra",
        empty: "",
        corrupt: "%EOF",
      }[mode] ?? "");
    const { page, session } = sessionPage(async (m) =>
      m === "Page.printToPDF" ? { stream: "h" } : { data: content, eof: true },
    );
    const result = await run.run(page, pdf, 500);
    expect(result.status).toBe("failed");
    expect(result.text).not.toContain("base64");
    expect(session.send.mock.calls.at(-1)).toEqual([
      "IO.close",
      { handle: "h" },
      expect.anything(),
    ]);
    expect(session.detach).not.toHaveBeenCalled();
  },
);
test.each([1, 2, 3, 4, 5, 6])(
  "PDF trailer split at offset %i preserves every byte",
  async (len) => {
    const body = Buffer.from("%PDF-1.4\nbody\n%%EOF\r\n");
    const chunks = [
      body.subarray(0, -len),
      body.subarray(-len),
      Buffer.alloc(0),
    ];
    const { page } = sessionPage(async (m) =>
      m === "Page.printToPDF"
        ? { stream: "h" }
        : m === "IO.read"
          ? {
              data: chunks.shift()!.toString("base64"),
              base64Encoded: true,
              eof: chunks.length === 0,
            }
          : {},
    );
    const r = await run.run(page, pdf, 500);
    expect(r.status).toBe("verified");
    expect(JSON.parse(r.text)).toEqual({
      name: "page.pdf",
      bytes: body.length,
      sha256: createHash("sha256").update(body).digest("hex"),
      base64: body.toString("base64"),
    });
  },
);
