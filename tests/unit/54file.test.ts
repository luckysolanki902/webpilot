import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { expect, test, vi } from "vitest";
import { FileActions } from "../../src/core/files.js";

vi.mock("../../src/core/fast.js", () => ({
  warmFrame: (page: { driver: unknown }) => page.driver,
}));

const origin = "https://demo.example";
const dialog = {
  op: "dialog" as const,
  kind: "prompt" as const,
  selector: "#ask",
  origin,
  message: "Your name",
  accept: true,
  promptText: "Only after a trusted press",
};

function fixture(
  handler: (method: string, args: Record<string, unknown>) => Promise<unknown>,
) {
  const session = Object.assign(new EventEmitter(), { send: vi.fn(handler) });
  const frame = { $: vi.fn() };
  const target = {
    ownerFrame: vi.fn(async () => frame),
    click: vi.fn(async (): Promise<void> => {
      throw Error("stop before dispatch");
    }),
    dispose: vi.fn(async () => {}),
  };
  frame.$.mockResolvedValue(target);
  const wait = vi.fn();
  const page = {
    driver: { frameId: "borrowed-main", session },
    url: () => origin,
    isClosed: () => false,
    mainFrame: () => frame,
    frames: () => [],
    waitForEvent: wait,
  } as unknown as Page;
  const methods = () => session.send.mock.calls.map(([method]) => method);
  return { page, methods, session, target, wait };
}

test("each upload pins its own document without another frame-tree query", async () => {
  let next = 0;
  const { page, session, methods } = fixture(async (method, args) => {
    if (method === "Page.createIsolatedWorld") {
      expect(args).toEqual({
        frameId: "borrowed-main",
        worldName: "webpilot.actions",
      });
      return { executionContextId: ++next };
    }
    if (method === "Runtime.evaluate")
      return { result: { objectId: "doc-" + args.contextId } };
    if (method === "Runtime.callFunctionOn") {
      expect(args.objectId).toEqual("doc-" + next);
      return { result: { value: true } };
    }
    return {};
  });
  for (let i = 0; i < 2; i++) {
    const result = await new FileActions().run(
      page,
      {
        op: "upload",
        origin,
        selector: "#draft",
        files: [{ name: "demo.txt", mimeType: "text/plain", base64: "YWJj" }],
      },
      1000,
    );
    expect(result.status).toBe("verified");
  }
  expect(methods()).not.toContain("Page.getFrameTree");
  expect(methods()).not.toContain("Runtime.addBinding");
  expect(
    session.send.mock.calls
      .filter(([m]) => m === "Runtime.releaseObject")
      .map(([, a]) => a.objectId),
  ).toEqual(["doc-1", "doc-2"]);
});

test.each(["evaluate", "addBinding", "exception"])(
  "cleans up partial dialog setup on %s failure before the trial click",
  async (mode) => {
    const { page, session, target, wait, methods } = fixture(async (method) => {
      if (method === "Page.createIsolatedWorld")
        return { executionContextId: 8 };
      if (method === "Runtime." + mode) throw Error();
      if (method === "Runtime.evaluate")
        return {
          result: { objectId: "pin" },
          ...(mode === "exception" ? { exceptionDetails: {} } : {}),
        };
      return {};
    });
    const result = await new FileActions().run(page, dialog, 1000);
    expect(result.status).toBe("failed");
    expect(methods()).not.toContain("Runtime.callFunctionOn");
    expect(methods().filter((m) => m === "Runtime.removeBinding")).toHaveLength(
      1,
    );
    expect(methods().includes("Runtime.releaseObject")).toBe(
      mode !== "evaluate",
    );
    expect(session.listenerCount("Runtime.bindingCalled")).toBe(0);
    expect(target.click).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ trial: true }),
    );
    expect(target.click.mock.invocationCallOrder[0]).toBeGreaterThan(
      session.send.mock.invocationCallOrder.at(-1)!,
    );
    expect(wait).not.toHaveBeenCalled();
  },
);

test("binding installation and compilation overlap but never arm before ownership and marker checks", async () => {
  let finish!: (v: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  let started!: () => void;
  const binding = new Promise<void>((resolve) => {
    started = resolve;
  });
  const { page, session, target, methods, wait } = fixture(
    async (method, args) => {
      if (method === "Page.createIsolatedWorld")
        return { executionContextId: 4 };
      if (method === "Runtime.evaluate") return pending;
      if (method === "Runtime.addBinding") {
        expect(args).toEqual({
          name: "__wpPress",
          executionContextName: "webpilot.actions",
        });
        started();
      }
      if (method === "Runtime.callFunctionOn")
        return { result: { value: true } };
      return {};
    },
  );
  target.ownerFrame.mockRejectedValueOnce(
    new Error("target no longer on main frame"),
  );
  const run = new FileActions().run(page, dialog, 1000);
  await binding;
  expect(target.ownerFrame).toHaveBeenCalledOnce();
  expect(target.click).not.toHaveBeenCalled();
  expect(methods()).toContain("Runtime.evaluate");
  expect(methods()).not.toContain("Runtime.callFunctionOn");
  finish({ result: { objectId: "doc" } });
  expect((await run).status).toBe("failed");
  expect(target.click).not.toHaveBeenCalled();
  expect(wait).not.toHaveBeenCalled();
  expect(session.listenerCount("Runtime.bindingCalled")).toBe(0);
  expect(methods()).toContain("Runtime.removeBinding");
  expect(methods()).toContain("Runtime.releaseObject");
  expect(target.dispose).toHaveBeenCalledOnce();
});

test.each(["partial setup", "marker cleanup"])(
  "a cancelled dialog in %s cannot tear down the next press on the tab",
  async (stage) => {
    let pause!: () => void, resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      pause = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let attempt = 0,
      nonce = "";
    const events: string[] = [];
    const { page, session, target, wait } = fixture(async (method, args) => {
      if (method === "Page.createIsolatedWorld") {
        events.push("setup " + ++attempt);
        return { executionContextId: 7 };
      }
      if (method === "Runtime.evaluate")
        return { result: { objectId: "pin-" + attempt } };
      if (
        method === "Runtime.addBinding" &&
        attempt === 1 &&
        stage === "partial setup"
      ) {
        pause();
        await blocked;
        throw Error("aborted binding");
      }
      if (method === "Runtime.callFunctionOn") {
        if (args.arguments) {
          nonce = (args.arguments as { value: string }[])[2].value;
          return { result: { value: true } };
        }
        if (attempt === 1 && stage === "marker cleanup") {
          pause();
          await blocked;
        }
      }
      if (method === "Runtime.releaseObject")
        events.push("release " + args.objectId);
      return {};
    });
    if (stage === "marker cleanup")
      target.ownerFrame.mockRejectedValueOnce(Error("detached"));
    const accept = vi.fn();
    wait.mockResolvedValue({
      page: () => page,
      type: () => dialog.kind,
      message: () => dialog.message,
      accept,
      dismiss: vi.fn(),
    });
    target.click.mockImplementation(async () => {
      session.emit("Runtime.bindingCalled", {
        executionContextId: 7,
        name: "__wpPress",
        payload: nonce,
      });
    });
    const stop = new AbortController();
    const first = new FileActions().run(page, dialog, 2000, stop.signal);
    await paused;
    stop.abort();
    expect((await first).status).toBe("failed");
    const skip = new AbortController();
    const cancelled = new FileActions().run(page, dialog, 2000, skip.signal);
    const followup = new FileActions().run(page, dialog, 2000);
    skip.abort();
    expect((await cancelled).status).toBe("failed");
    expect(events).toEqual(["setup 1"]);
    resume();
    expect((await followup).status).toBe("verified");
    expect(events).toEqual([
      "setup 1",
      "release pin-1",
      "setup 2",
      "release pin-2",
    ]);
    expect(accept).toHaveBeenCalledExactlyOnceWith(dialog.promptText);
    expect(target.click).toHaveBeenCalledOnce();
    expect(session.listenerCount("Runtime.bindingCalled")).toBe(0);
  },
);
