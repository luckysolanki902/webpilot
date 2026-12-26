import { test, expect } from "vitest";
import { BrowserPool } from "../../src/sdk.js";
import { mountedText } from "../../src/core/fast.js";
import { createServer } from "node:http";
import { once } from "node:events";

test("isolated text read preserves strictness, shadow lookup and document revisions", async () => {
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(
      `<h1>Ready</h1><main><div class="unique">${req.url === "/next" ? "Second" : "First"}</div></main><div id="host"></div>`,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const pool = new BrowserPool({ capacity: 2, tokenAccounting: "upper-bound" });
  try {
    await pool.use(async (pilot) => {
      await pilot.open(base, { snapshot: false });
      const isolated = (s: string) =>
        pilot.withPage((p) => mountedText(p, s, new AbortController().signal));
      await expect.poll(() => isolated("main > .unique")).toEqual(["First"]);
      const text = async (selector: string) =>
        (await pilot.extract({ selector, full: true })).text;
      expect(await text("main > .unique")).toBe("First");
      expect(await isolated("h1:first-child")).toBeUndefined();
      expect(await isolated("bad:custom()")).toBeUndefined();
      expect(await isolated("text=First")).toBeUndefined();
      await pilot.withPage((p) =>
        p.evaluate(() => {
          const root = document
            .querySelector("#host")!
            .attachShadow({ mode: "open" });
          root.innerHTML = "<h1>Duplicate</h1><p>Shadow text</p>";
        }),
      );
      expect(await isolated("h1")).toBeUndefined();
      await expect(text("h1")).rejects.toMatchObject({ code: "FAILED" });
      expect(await text("p")).toEqual("Shadow text");
      await pilot.open(base + "/next", { snapshot: false });
      expect(await text(".unique")).toBe("Second");
      await pilot.withPage((p) =>
        p.evaluate(() => {
          document.body.insertAdjacentHTML("beforeend", "<i></i>".repeat(2200));
        }),
      );
      expect(await isolated(".unique")).toBeUndefined();
      expect(await text(".unique")).toBe("Second");
      await pilot.withPage((p) =>
        p.evaluate(() => {
          window.setTimeout(
            () =>
              document.body.insertAdjacentHTML(
                "beforeend",
                '<span class="late">Loaded</span>',
              ),
            100,
          );
        }),
      );
      expect(await text(".late")).toBe("Loaded");
    });
  } finally {
    await pool.close();
    server.closeAllConnections();
    server.close();
  }
}, 30000);
test("parsed SDK steps isolate mutable arguments before enqueue and cannot enter a disabled mode", async () => {
  const pool = new BrowserPool({ capacity: 1 });
  try {
    await pool.use(async (pilot) => {
      await pilot.withPage((p) => p.setContent("<input autofocus>"));
      const opts = {
        op: "keyboard" as const,
        events: [{ action: "insert" as const, text: "first" }],
      };
      await pilot.withPage((p) => p.locator("input").focus());
      const task = pilot.request(opts);
      opts.events[0].text = "changed";
      await task;
      expect(await pilot.withPage((p) => p.locator("input").inputValue())).toBe(
        "first",
      );
      for (const op of [
        "source",
        "eval",
        "run",
        "close",
        "playwright",
        "playwright-mcp",
        "playwright-cli",
      ]) {
        await expect(pilot.request({ op } as never)).rejects.toMatchObject({
          code: "INVALID",
        });
      }
      await expect(
        pilot.request({ op: "trace", action: "start" }),
      ).rejects.toMatchObject({ code: "FAILED" });
    });
  } finally {
    await pool.close();
  }
});
