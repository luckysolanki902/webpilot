import { fastForm } from "./fast.js";
import type { Page, Locator, ElementHandle } from "playwright";
import { revision, wake } from "./live.js";
import { urlFor, type Step } from "./commands.js";
import type { Reply } from "./engine.js";
import { clip, clean } from "./view.js";
type Operation = Extract<
  Step,
  {
    op:
      | "fill_form"
      | "parallel_read"
      | "drag"
      | "gesture"
      | "site_call"
      | "site_tools";
  }
>;
type Resolve = (id: number) => Promise<Locator>;
type Tick = () => number;
const fail = (text: string): Reply => ({ status: "failed", text });
const uncertain = (text: string): Reply => ({ status: "unconfirmed", text });
const success = (text: string): Reply => ({ status: "verified", text });

async function reads(
  p: Page,
  s: Extract<Operation, { op: "parallel_read" }>,
  signal: AbortSignal,
  tick: Tick,
): Promise<Reply> {
  const browser = p.context().browser()!;
  let next = 0,
    winner = -1;
  const rows = s.tasks.map((_, i) => ({ i, status: "skipped", text: "" }));
  const active = new Set<Page>();
  function stop() {
    for (const tab of active) void tab.close().catch(() => {});
  }
  signal.addEventListener("abort", stop, { once: true });
  async function worker() {
    while (next < rows.length && !signal.aborted && winner < 0) {
      const i = next++,
        row = rows[i],
        task = s.tasks[i];
      let tab: Page | undefined;
      try {
        tick();
        tab = await browser.newPage({
          javaScriptEnabled: false,
          serviceWorkers: "block",
          acceptDownloads: false,
        });
        active.add(tab);
        if (winner >= 0) return;
        await tab.route("**/*", (r) =>
          r.request().resourceType() === "document" &&
          r.request().method() === "GET" &&
          r.request().frame() === tab!.mainFrame()
            ? r.continue()
            : r.abort(),
        );
        const response = await tab.goto(urlFor(task.url), {
          waitUntil: "domcontentloaded",
          timeout: tick(),
        });
        if (!response?.ok()) throw Error();
        const snippet = await tab
          .locator("body")
          .evaluate(findSnippet, task.contains, { timeout: tick() });
        tick();
        if (winner >= 0) return;
        if (snippet === null) row.status = "miss";
        else {
          row.status = "matched";
          row.text = clip(clean(snippet), s.budget ?? 80);
          if (s.firstMatch) {
            winner = i;
            stop();
          }
        }
      } catch {
        if (winner < 0) row.status = "error";
      } finally {
        if (tab) {
          active.delete(tab);
          await tab.close().catch(() => {});
        }
      }
    }
  }
  try {
    await Promise.all(
      Array.from({ length: Math.min(rows.length, s.concurrency ?? 3) }, worker),
    );
  } finally {
    signal.removeEventListener("abort", stop);
  }
  return (
    !signal.aborted &&
      (winner >= 0 || rows.every((r) => r.status === "matched"))
      ? success
      : uncertain
  )(JSON.stringify(rows));
}
export async function plan(
  p: Page,
  s: Operation,
  signal: AbortSignal,
  resolve: Resolve,
  guard: (pinnedOnly?: boolean) => Promise<void>,
  fallback: number,
): Promise<Reply> {
  const end = performance.now() + (("timeout" in s && s.timeout) || fallback);
  const tick = () => {
    signal.throwIfAborted();
    const ms = Math.ceil(end - performance.now());
    if (ms <= 0) throw Error("deadline");
    return ms;
  };
  const visible = (text: string) =>
    p
      .getByText(text, { exact: true })
      .filter({ visible: true })
      .first()
      .isVisible();
  const wait = async (check: () => Promise<boolean>, stable = 0) => {
    let first: number | undefined;
    while (true) {
      tick();
      const rev = await revision(p);
      if (await check()) {
        first ??= performance.now();
        tick();
        if (performance.now() - first >= stable) return;
      } else if (first !== undefined) throw Error("Reverted");
      await wake(
        p,
        rev,
        Math.min(
          tick(),
          first === undefined
            ? 60
            : Math.min(20, stable - performance.now() + first),
        ),
        signal,
      );
    }
  };
  if (s.op === "parallel_read") return reads(p, s, signal, tick);
  const handles: ElementHandle[] = [];
  let attempted = 0,
    done = 0;
  let path: "batch" | "cdp" | "playwright" = "playwright";
  const report = () =>
    JSON.stringify({
      completed: done,
      attempted,
      ...(s.op === "fill_form"
        ? {
            ...(s.fast ? { path } : {}),
            fields: s.groups
              .flatMap((g) => g.fields)
              .map((_, i) =>
                i < done
                  ? "checked"
                  : i < attempted
                    ? "unconfirmed"
                    : "skipped",
              ),
          }
        : {}),
      total:
        s.op === "fill_form"
          ? s.groups.flatMap((g) => g.fields).length
          : s.op === "drag"
            ? s.moves.length
            : 1,
    });
  try {
    if (s.op === "fill_form") {
      const fields = s.groups.flatMap((g) => g.fields);
      if (
        s.fast &&
        p.context().browser()?.browserType().name() === "chromium" &&
        (await fastForm(
          p,
          s,
          tick,
          guard,
          wait,
          (batchCount) => {
            path = batchCount === undefined ? "cdp" : "batch";
            attempted = batchCount ?? attempted + 1;
          },
          signal,
        ))
      ) {
        done = attempted;
        return success(report());
      }
      path = "playwright";
      const locators: Locator[] = [];
      for (const f of fields) {
        const loc = f.elementId
          ? await resolve(f.elementId)
          : "fieldName" in f && f.fieldName
            ? p.locator('[name="' + f.fieldName + '"]')
            : p.getByLabel(f.label!, { exact: true });
        locators.push(loc);
      }
      // Resolve independent fields together. Drain and dispose successful
      // acquisitions even if another field failed preflight.
      const acquired = await Promise.allSettled(
        locators.map(async (loc) => {
          const [count, visible] = await Promise.all([
            loc.count(),
            loc.isVisible(),
          ]);
          if (count !== 1 || !visible) throw Error();
          return loc.elementHandle({ timeout: tick() });
        }),
      );
      for (const item of acquired)
        if (item.status === "fulfilled") handles.push(item.value);
      if (handles.length !== fields.length) throw Error();
      const kinds = fields.map((f) => f.kind ?? "text");
      const initial = await p.evaluate(
        (nodes) =>
          nodes.map((n) => [
            n.getAttribute("name"),
            n.getAttribute("aria-label"),
            n.id,
          ]),
        handles as ElementHandle<HTMLInputElement>[],
      );
      const check = async (n: number) =>
        p.evaluate(
          ({ nodes, kinds, values, n, initial }) => {
            const inputs = nodes as (
              HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
            )[];
            if (new Set(inputs).size !== inputs.length) return false;
            return inputs.every((el, i) => {
              if (
                !el.isConnected ||
                el.form !== inputs[0].form ||
                el.getAttribute("name") !== initial[i][0] ||
                el.getAttribute("aria-label") !== initial[i][1] ||
                el.id !== initial[i][2]
              )
                return false;
              const kind = kinds[i];
              if (
                kind === "checkbox"
                  ? !(el instanceof HTMLInputElement && el.type === "checkbox")
                  : kind === "select"
                    ? !(el instanceof HTMLSelectElement && !el.multiple)
                    : !(
                        el instanceof HTMLTextAreaElement ||
                        (el instanceof HTMLInputElement &&
                          [
                            "email",
                            "text",
                            "tel",
                            "number",
                            "url",
                            "search",
                            "password",
                          ].includes(el.type))
                      )
              )
                return false;
              if (i >= n) return true;
              if (
                !el.validity.valid ||
                el.getAttribute("aria-invalid") === "true"
              )
                return false;
              return el instanceof HTMLSelectElement
                ? el.selectedOptions[0]?.label === values[i]
                : el instanceof HTMLInputElement && kind === "checkbox"
                  ? el.checked === values[i]
                  : el.value === values[i];
            });
          },
          {
            nodes: handles,
            initial,
            kinds,
            values: fields.map((f) => f.value),
            n,
          },
        );
      if (!(await check(0))) throw Error();
      const receipts: string[] = [];
      for (const group of s.groups) {
        if (group.verifyOnly) {
          await guard();
          if (!(await check(group.fields.length))) throw Error();
          for (const t of group.until ?? []) {
            if (!(await visible(t))) throw Error();
            receipts.push(t);
          }
          done = attempted = group.fields.length;
          continue;
        }
        for (const t of group.until ?? []) {
          if (await visible(t)) throw Error();
          receipts.push(t);
        }
        for (const f of group.fields) {
          await guard();
          const el = handles[attempted],
            loc = locators[attempted];
          if (
            !(await loc.evaluate((node, prev) => node === prev, el, {
              timeout: tick(),
            })) ||
            !(await check(attempted))
          )
            throw Error();
          if (
            s.fast &&
            typeof f.value === "string" &&
            (!f.kind || f.kind === "text")
          ) {
            // Complex forms can redirect focus too. Never let the fallback
            // send text after a focus handler switches targets or records.
            tick();
            await el.focus();
            await guard();
            if (
              !(await el.evaluate(
                (node) => node instanceof Element && node.matches(":focus"),
              )) ||
              !(await check(attempted))
            )
              throw Error();
          }
          const opts = { timeout: tick(), signal };
          attempted++;
          if (typeof f.value === "boolean") await el.setChecked(f.value, opts);
          else if (f.kind === "select")
            await el.selectOption({ label: f.value }, opts);
          else await el.fill(f.value, opts);
        }
        await wait(
          async () => {
            await guard();
            return (
              (await Promise.all(receipts.map(visible))).every(Boolean) &&
              (await check(attempted))
            );
          },
          group === s.groups.at(-1) ? (s.stableMs ?? 100) : 0,
        );
        done = attempted;
      }
      return success(report());
    }
    if (s.op === "site_tools" || s.op === "site_call") {
      const allowed = process.env.WEBPILOT_WEBMCP?.split(",") ?? [];
      const origin = new URL(p.url()).origin;
      if (!allowed.includes(origin) || origin === "null")
        return fail("WebMCP disabled for origin");
      const tools = await p.webmcp.tools({ timeout: tick() });
      if (s.op === "site_tools")
        return {
          status: "ok",
          text: clip(clean(JSON.stringify(tools).slice(0, 16000)), 1500),
        };
      if (
        s.origin !== origin ||
        !tools.some((t) => t.name === s.tool) ||
        (await visible(s.expect))
      )
        throw Error();
      await guard();
      if (new URL(p.url()).origin !== origin) throw Error();
      attempted++;
      const result = await p.webmcp.callTool(s.tool, s.input, {
        timeout: tick(),
      });
      if (
        result &&
        typeof result === "object" &&
        "isError" in result &&
        result.isError
      )
        throw Error();
      await wait(async () => {
        await guard();
        return visible(s.expect);
      }, 300);
      return success("Site receipt observed");
    }
    if (s.op === "drag") {
      for (const move of s.moves) {
        const a = await resolve(move.from),
          b = await resolve(move.to);
        if (await visible(move.expect)) throw Error();
        await guard();
        attempted++;
        await a.dragTo(b, { timeout: tick(), signal });
        await wait(async () => {
          await guard();
          return visible(move.expect);
        }, 300);
        done++;
      }
      return success(report());
    }
    const target = p.locator("css=" + s.surface);
    const expected = s.expect;
    const receipt = async () => {
      if (typeof expected === "string") return visible(expected);
      return target.evaluate(
        (el, pixels) => {
          if (!(el instanceof HTMLCanvasElement)) throw Error();
          const ctx = el.getContext("2d");
          if (
            !ctx ||
            pixels.some(({ x, y }) => x >= el.width || y >= el.height)
          )
            throw Error();
          return pixels.every(({ x, y, rgba }) =>
            ctx
              .getImageData(x, y, 1, 1)
              .data.every((byte, i) => byte === rgba[i]),
          );
        },
        expected.pixels,
        { timeout: tick() },
      );
    };
    const box = await target.boundingBox({ timeout: tick() });
    if (!box || (await receipt())) throw Error();
    const points = (t: number) => interpolate(s.paths, box, t);
    if (!inside(s.paths, box)) throw Error("Path outside surface");
    if (
      !(await target.evaluate(
        hitTest,
        Array.from({ length: 11 }, (_, i) => points(i / 10)).flat(),
        { timeout: tick() },
      ))
    )
      throw Error();
    await guard();
    tick();
    if (s.device === "touch") {
      const session = await p.context().newCDPSession(p);
      try {
        attempted++;
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: points(0),
        });
        for (let i = 1; i <= 10; i++) {
          tick();
          await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: points(i / 10),
          });
        }
      } finally {
        await session
          .send("Input.dispatchTouchEvent", {
            type: "touchEnd",
            touchPoints: [],
          })
          .catch(() => {});
        await session.detach().catch(() => {});
      }
    } else {
      const [a] = points(0);
      await p.mouse.move(a.x, a.y);
      await guard();
      if (!(await target.evaluate(hitTest, [a], { timeout: tick() })))
        throw Error();
      tick();
      attempted++;
      try {
        await p.mouse.down();
        for (let i = 1; i <= 10; i++) {
          tick();
          const [pt] = points(i / 10);
          await p.mouse.move(pt.x, pt.y);
        }
      } finally {
        await p.mouse.up();
      }
    }
    await wait(async () => {
      await guard();
      return receipt();
    }, 300);
    return success("Gesture receipt observed");
  } catch {
    return attempted
      ? uncertain(report() + " Inspect before continuing.")
      : fail(
          "Plan stopped before dispatch. Check targets, capability and conditions.",
        );
  } finally {
    await Promise.all(handles.map((h) => h.dispose().catch(() => {})));
  }
}

type Paths = Extract<Operation, { op: "gesture" }>["paths"];
export function inside(paths: Paths, box: { width: number; height: number }) {
  return paths.every((path) =>
    [path.from, path.to].every(
      ({ x, y }) => x >= 0 && y >= 0 && x < box.width && y < box.height,
    ),
  );
}
export function interpolate(
  paths: Paths,
  box: { x: number; y: number },
  fraction: number,
) {
  return paths.map(({ from, to }, id) => ({
    id,
    x: box.x + from.x + (to.x - from.x) * fraction,
    y: box.y + from.y + (to.y - from.y) * fraction,
  }));
}

// Passed by value into the renderer. Do not close over Node state.
export function findSnippet(body: Element, query: string) {
  const text = (body as HTMLElement).innerText.replace(/\s+/g, " ");
  const index = text.indexOf(query);
  return index < 0 ? null : text.slice(index, index + 1024);
}
export function hitTest(surface: Element, points: { x: number; y: number }[]) {
  return (
    points.length > 0 &&
    points.every(({ x, y }) =>
      surface.contains(surface.ownerDocument.elementFromPoint(x, y)),
    )
  );
}
