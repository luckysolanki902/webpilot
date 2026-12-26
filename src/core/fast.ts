import type { CDPSession, Page } from "playwright";
import type { Step } from "./commands.js";

type Form = Extract<Step, { op: "fill_form" }>;
type Field = { fieldName: string; value: string };
type Driver = {
  session: CDPSession;
  frameId: string;
  prepareId?: string;
  revision: number;
};

// Executed in a Chromium isolated world. Keep field data out of source code,
// page globals, protocol errors returned to callers and the reusable driver.
export function prepare(fields: Field[]) {
  type Control = HTMLInputElement | HTMLTextAreaElement;
  const find = (name: string) => {
    const found = document.getElementsByName(name);
    return found.length === 1 ? found[0] : null;
  };
  // Let Playwright resolve shadow DOM and complex frame trees.
  if (
    document.querySelector("iframe,frame") ||
    Array.from(document.querySelectorAll("*")).some((n) => n.shadowRoot)
  )
    return null;
  const keys = ["data-key", "data-id", "data-row-key", "data-row-id"];
  const selector = keys.map((k) => "[" + k + "]").join(",");
  const ancestors = (node: Element) => {
    const result: Element[] = [];
    for (
      let item = node.closest(selector);
      item;
      item = item.parentElement?.closest(selector) ?? null
    )
      result.push(item);
    return result;
  };
  const records = Array.from(document.querySelectorAll(selector), (node) => ({
    node,
    values: keys.map((k) => node.getAttribute(k)),
  }));
  const nodes: Control[] = [];
  for (const { fieldName } of fields) {
    const node = find(fieldName);
    if (!node) throw Error();
    if (!(
      node instanceof HTMLTextAreaElement ||
      (node instanceof HTMLInputElement &&
        ["text", "email", "url", "search", "tel"].includes(node.type))
    ))
      return null;
    nodes.push(node);
  }
  const owner = nodes[0].form;
  const initial = nodes.map((n) => ({
    parents: ancestors(n),
    id: n.id,
    label: n.getAttribute("aria-label"),
    type: n.type,
  }));
  const originalURL = location.href;
  function intact() {
    return (
      location.href === originalURL &&
      records.every(
        ({ node, values }) =>
          node.isConnected &&
          keys.every((key, i) => node.getAttribute(key) === values[i]),
      ) &&
      nodes.every((n, i) => {
        const box = n.getBoundingClientRect();
        const parents = ancestors(n);
        return (
          n.isConnected &&
          parents.length === initial[i].parents.length &&
          parents.every((item, j) => item === initial[i].parents[j]) &&
          n.form === owner &&
          n.id === initial[i].id &&
          n.type === initial[i].type &&
          n.getAttribute("aria-label") === initial[i].label &&
          find(fields[i].fieldName) === n &&
          !n.readOnly &&
          !n.matches(":disabled") &&
          !n.closest(
            '[inert],[aria-disabled="true" i],[aria-readonly="true" i]',
          ) &&
          n.checkVisibility({ visibilityProperty: true }) &&
          box.width > 0 &&
          box.height > 0
        );
      })
    );
  }
  if (!intact()) throw Error();
  const valid = (count: number) =>
    nodes.every(
      (n, i) =>
        i >= count ||
        (n.value === fields[i].value &&
          n.validity.valid &&
          n.getAttribute("aria-invalid") !== "true"),
    );
  // Chromium dispatches insertText to the focused element. Block edits if a
  // page moved focus between the selection and the native input command.
  let target: Control | undefined;
  let delivered = false;
  function observe(e: Event) {
    if (e.isTrusted && e.target === target) delivered = true;
  }
  function protect(e: Event) {
    if (e.target !== target || !intact()) e.preventDefault();
  }
  return function (index: number, checkOnly = false) {
    if (checkOnly)
      return (
        target === nodes[index] &&
        document.activeElement === target &&
        intact() &&
        valid(index) &&
        !nodes.some((node) => node.closest('[aria-busy="true" i]'))
      );
    window.removeEventListener("beforeinput", protect, true);
    window.removeEventListener("input", observe, true);
    if (index < 0) return true;
    if (target && !delivered) throw Error();
    target = undefined;
    delivered = false;
    if (!intact()) throw Error();
    // Wait for explicit pending validation, even on immediate readback.
    if (nodes.some((node) => node.closest('[aria-busy="true" i]')))
      return false;
    if (index === nodes.length) return valid(index);
    if (!valid(index)) throw Error();
    const n = nodes[index];
    n.focus();
    n.select();
    if (document.activeElement !== n || !intact() || !valid(index))
      throw Error();
    target = n;
    window.addEventListener("beforeinput", protect, true);
    window.addEventListener("input", observe, true);
    return true;
  };
}

// Sent as a fixed CDP function declaration. This path requires an explicit
// origin grant and immediate verification. No automatic replay after edits.
export function synchronousBatch(
  this: typeof prepare,
  fields: Field[],
  origin: string,
  timeout: number,
) {
  const deadline = performance.now() + timeout;
  let attempted = 0;
  let step: ReturnType<typeof prepare> = null;
  try {
    if (location.origin !== origin) return { ok: false, attempted };
    if (!document.queryCommandSupported("insertText")) return null;
    step = this(fields);
    if (!step) return null;
    for (const [i, field] of fields.entries()) {
      if (!step(i)) return attempted ? { ok: false, attempted } : null;
      const node = document.activeElement;
      if (!node || performance.now() >= deadline) throw Error();
      attempted++;
      const event = new InputEvent("beforeinput", {
        inputType: "insertText",
        data: field.value,
        cancelable: true,
        bubbles: true,
        composed: true,
      });
      if (
        !node.dispatchEvent(event) ||
        !step(i, true) ||
        performance.now() >= deadline ||
        !document.execCommand("insertText", false, field.value)
      )
        throw Error();
    }
    return { ok: step(fields.length), attempted };
  } catch {
    return { ok: false, attempted };
  } finally {
    step?.(-1);
  }
}

// A session belongs to one tab, never a pool. The compiled driver belongs
// to one document. Navigation invalidates it even if the frame ID survives.
const drivers = new WeakMap<Page, Driver>();
/** A borrowed connection belongs to this tab. Only its owner may detach it. */
export function warmFrame(page: Page) {
  const entry = drivers.get(page);
  if (entry) return { session: entry.session, frameId: entry.frameId };
}
export function warmSession(page: Page) {
  return drivers.get(page)?.session;
}
// Reuse the prepared isolated world for a single mounted text target. Avoid
// a second selector runtime on small pages. Defer shadow DOM, large documents,
// non-native selectors, ambiguity and late targets to Playwright.
export async function mountedText(
  page: Page,
  selector: string,
  signal: AbortSignal,
) {
  const entry = drivers.get(page);
  if (
    !entry ||
    selector.length > 512 ||
    selector.includes(">>") ||
    !/^(?:[\w\s.#>+~-]|:(?:first|last|only)-of-type\b|:nth-(?:last-)?of-type\(\d{1,6}\)|\[[\w-]+(?:=(?:[\w-]+|"[\w .-]*"|'[\w .-]*'))?\])+$/.test(
      selector,
    )
  )
    return;
  const { revision, session } = entry;
  try {
    // DOMContentLoaded can race the pooled tab's isolated-world setup.
    // Join work already in flight rather than installing a second runtime.
    // Both paths wait for the same busy renderer, so giving up early only adds
    // the fallback's cost on large pages. The bound covers a stalled session.
    if (!entry.prepareId) {
      const pending = preparing.get(page);
      if (!pending) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pending,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 100);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    signal.throwIfAborted();
    const { prepareId } = entry;
    if (!prepareId || revision !== entry.revision) return;
    const { result, exceptionDetails } = await session.send(
      "Runtime.callFunctionOn",
      {
        objectId: prepareId,
        functionDeclaration: directText.toString(),
        arguments: [{ value: selector }],
        returnByValue: true,
      },
      { signal, timeout: 1000 },
    );
    if (
      !exceptionDetails &&
      entry.revision === revision &&
      entry.prepareId === prepareId &&
      typeof result.value === "string"
    )
      return result.value.split("\n");
  } catch {
    signal.throwIfAborted();
  }
}
function directText(selector: string) {
  const nodes = document.getElementsByTagName("*");
  if (nodes.length > 2048) return;
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1 || !(matches[0] instanceof HTMLElement)) return;
  for (const node of nodes) if (node.shadowRoot) return;
  return matches[0].innerText;
}
async function attach(page: Page): Promise<Driver> {
  const session = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await session.send("Page.getFrameTree");
    const entry: Driver = { session, frameId: frameTree.frame.id, revision: 0 };
    const invalidate = (frame: ReturnType<Page["mainFrame"]>) => {
      if (frame !== page.mainFrame()) return;
      entry.revision++;
      // A new document must not join the old compilation. Its callback can
      // still finish later and must release only its own stale handle.
      preparing.delete(page);
      if (entry.prepareId)
        void session
          .send("Runtime.releaseObject", { objectId: entry.prepareId })
          .catch(() => {});
      entry.prepareId = undefined;
    };
    drivers.set(page, entry);
    page.on("framenavigated", invalidate);
    page.once("close", () => {
      drivers.delete(page);
      page.off("framenavigated", invalidate);
      void session.detach().catch(() => {});
    });
    return entry;
  } catch (error) {
    await session.detach().catch(() => {});
    throw error;
  }
}
// Coalesce concurrent pool initialization with the first caller. Failed
// setup is never cached. The per-document function carries no user data.
const attaching = new WeakMap<Page, Promise<Driver>>();
const preparing = new WeakMap<
  Page,
  Promise<Awaited<ReturnType<typeof compile>>>
>();
function connection(page: Page) {
  const entry = drivers.get(page);
  if (entry) return Promise.resolve(entry);
  let pending = attaching.get(page);
  if (!pending) {
    pending = attach(page).finally(() => attaching.delete(page));
    attaching.set(page, pending);
  }
  return pending;
}
/** Keep the synthetic local storage probe offline on Back or Reload.
 * Use the page's existing Chromium session so later requests retain HTTP caching. */
export async function blockProbe(page: Page, url: string) {
  const { session } = await connection(page);
  session.on("Fetch.requestPaused", ({ requestId }) => {
    void session
      .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
      .catch(() => {});
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: url }] });
}
function driver(page: Page) {
  let task = preparing.get(page);
  if (!task) {
    task = compile(page).finally(() => {
      if (preparing.get(page) === task) preparing.delete(page);
    });
    preparing.set(page, task);
  }
  return task;
}
const synchronous = new WeakMap<Page, readonly string[]>();
export function warm(
  page: Page,
  origins: readonly string[] | undefined,
  _pooled: boolean,
) {
  if (origins?.length) synchronous.set(page, origins);
  // Begin isolated-world setup during navigation for single sessions too.
  // This is the same preflight used by pools. No page fields are read until
  // the caller issues an action. A new document invalidates the handle.
  void connection(page).catch(() => {});
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame() && /^https?:/.test(frame.url())) {
      queueMicrotask(() => void driver(page).catch(() => {}));
    }
  });
}
async function compile(page: Page) {
  const entry = await connection(page);
  const { session, frameId, revision } = entry;
  if (!entry.prepareId) {
    const { executionContextId } = await session.send(
      "Page.createIsolatedWorld",
      { frameId, worldName: "webpilot.fields" },
    );
    const { result } = await session.send("Runtime.evaluate", {
      expression:
        "Object.assign((" +
        prepare.toString() +
        "),{batch:(" +
        synchronousBatch.toString() +
        ")})",
      contextId: executionContextId,
    });
    if (
      revision !== entry.revision ||
      result.type !== "function" ||
      !result.objectId
    ) {
      if (result.objectId)
        await session
          .send("Runtime.releaseObject", { objectId: result.objectId })
          .catch(() => {});
      throw Error();
    }
    entry.prepareId = result.objectId;
  }
  return {
    session,
    prepareId: entry.prepareId,
    current: () => revision === entry.revision,
  };
}

let formSequence = 0;
export async function fastForm(
  page: Page,
  form: Form,
  tick: () => number,
  guard: (pinnedOnly?: boolean) => Promise<void>,
  wait: (check: () => Promise<boolean>, stable: number) => Promise<void>,
  attempting: (batchCount?: number) => void,
  signal: AbortSignal,
) {
  const [group] = form.groups;
  if (form.groups.length !== 1 || group.verifyOnly || group.until?.length)
    return false;
  const fields: Field[] = [];
  for (const f of group.fields) {
    if (
      !f.fieldName ||
      (f.kind && f.kind !== "text") ||
      typeof f.value !== "string" ||
      !f.value
    )
      return false;
    fields.push({ fieldName: f.fieldName, value: f.value });
  }
  // CDP has no AbortSignal option. Give normal cancellation and cleanup a
  // brief grace period, then retire a tab stuck inside a browser command.
  const remaining = tick();
  let timer: ReturnType<typeof setTimeout>;
  let abort: () => void;
  const stalled = new Promise<never>((_, reject) => {
    const expire = () => {
      void page.close().catch(() => {});
      reject(Error("Browser stopped responding"));
    };
    timer = setTimeout(expire, remaining + 250);
    abort = () => {
      clearTimeout(timer);
      timer = setTimeout(expire, 250);
    };
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([execute(), stalled]);
  } finally {
    clearTimeout(timer!);
    signal.removeEventListener("abort", abort!);
  }
  async function execute() {
    tick();
    const [{ session, prepareId, current }] = await Promise.all([
      driver(page),
      guard(true),
    ]);
    tick();
    if (!current()) throw Error();
    const origins = synchronous.get(page);
    if (
      origins &&
      form.stableMs === 0 &&
      origins.includes(new URL(page.url()).origin)
    ) {
      // In case of disconnect the number of dispatched fields is unknown.
      const timeout = tick();
      attempting(fields.length);
      const response = await session.send("Runtime.callFunctionOn", {
        objectId: prepareId,
        functionDeclaration:
          "function(fields,origin,timeout){return this.batch(fields,origin,timeout)}",
        arguments: [
          { value: fields },
          { value: new URL(page.url()).origin },
          { value: timeout },
        ],
        returnByValue: true,
      });
      if (response.exceptionDetails) throw Error();
      const state = response.result.value;
      if (state !== null) {
        attempting(state.attempted);
        tick();
        if (!state.ok || !current()) throw Error();
        await guard(true);
        if (!current()) throw Error();
        tick();
        return true;
      }
      attempting(0);
    }
    // A group belongs to this operation alone. Never let a delayed release
    // collect a later command's closure on the same tab.
    const objectGroup = "webpilot.form." + ++formSequence;
    let armed = false;
    let objectId: string | undefined;
    const batchStep = async (index: number) => {
      const reply = await session.send("Runtime.callFunctionOn", {
        objectId,
        objectGroup,
        functionDeclaration:
          "function(index){return (this.step || this)(index)}",
        arguments: [{ value: index }],
        returnByValue: true,
      });
      if (reply.exceptionDetails || typeof reply.result.value !== "boolean")
        throw Error();
      return reply.result.value;
    };
    try {
      const batch = await session.send("Runtime.callFunctionOn", {
        objectId: prepareId,
        objectGroup,
        // The setup call can also focus the first field. A busy field
        // still goes through the normal bounded wait. Store an armed
        // callback only in this isolated world, never on the page.
        functionDeclaration: `function(fields) {
          const step = this(fields);
          if (!step) return null;
          if (step(0)) return step;
          return { step };
        }`,
        arguments: [{ value: fields }],
      });
      if (batch.exceptionDetails) throw Error();
      if (batch.result.subtype === "null") return false;
      objectId = batch.result.objectId;
      if (!objectId) throw Error();
      const focused = batch.result.type === "function";
      if (focused) armed = true;
      for (const [i, f] of fields.entries()) {
        tick();
        if (!current()) throw Error();
        armed = true;
        const focus = async () => {
          tick();
          if (!current()) throw Error();
          return batchStep(i);
        };
        if (!(i === 0 && focused) && !(await focus())) await wait(focus, 0);
        if (!current()) throw Error();
        tick();
        attempting();
        await session.send("Input.insertText", { text: f.value });
      }
      // Immediate mode still checks all values and validity. A delayed match
      // uses the same bounded wait as the standard planner.
      const verify = async () => {
        tick();
        const [matched] = await Promise.all([
          batchStep(fields.length),
          guard(true),
        ]);
        tick();
        if (!current()) throw Error();
        armed = false;
        return matched;
      };
      if (form.stableMs !== 0 || !(await verify()))
        await wait(verify, form.stableMs ?? 100);
      return true;
    } finally {
      if (armed) await batchStep(-1).catch(() => {});
      // Listeners have been disarmed, and the group cannot be reused.
      // Let the browser free its short-lived handle alongside the next call.
      void session
        .send("Runtime.releaseObjectGroup", { objectGroup })
        .catch(() => {});
    }
  }
}
