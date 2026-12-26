import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { BrowserPool, type Webpilot } from "../../src/sdk.js";

const server = createServer((req, res) => {
  if (req.method !== "GET") return res.writeHead(405).end();
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<!doctype html><form data-key="${req.url === "/new" ? "new" : "old"}">
    <input name="first"><textarea name="note"></textarea><input type="number" name="amount">
    ${Array.from({ length: 32 }, (_, i) => `<input name="f${i}">`).join("")}
    </form><script>
      const form = document.forms[0];
      form.dataset.edits = "";
      form.oninput = e => form.dataset.edits += e.target.name + " ";
      form.onsubmit = e => { e.preventDefault(); form.dataset.submitted = "yes"; };
    </script>`);
});
let origin: string;
const pool = new BrowserPool({
  capacity: 3,
  timeout: 8000,
  autoInstall: false,
});
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await pool.close();
  server.closeAllConnections();
  server.close();
});

// A different test can initialize the tokenizer in the Vitest worker. Check
// the installed JS path in a fresh process, then load the oracle in the parent.
test.each(["cdp", "batch"])(
  "cold %s and fallback receipts stay exact without loading the tokenizer",
  async (path) => {
    const script = `
    import { createRequire } from "node:module";
    import { resolve } from "node:path";
    import assert from "node:assert/strict";
    const req = createRequire(resolve("dist/core/view.js"));
    const encoder = req.resolve("js-tiktoken");
    const ranks = req.resolve("js-tiktoken/ranks/o200k_base");
    const cold = () => {
      assert.equal(req.cache[encoder], undefined, "Loaded the tokenizer early");
      assert.equal(req.cache[ranks], undefined, "Loaded the rank table early");
    };
    const { Webpilot } = await import("./dist/sdk.js");
    cold();
    const origin = process.argv[1];
    const batch = process.argv[2] === "batch";
    const pilot = await Webpilot.launch({
      autoInstall: false,
      timeout: 8000,
      ...(batch && { synchronousFormOrigins: [origin] }),
    });
    try {
      cold();
      await pilot.open(origin, {snapshot: false});
      cold();
      const receipts = [];
      async function fill(fields, path) {
        const entries = Object.entries(fields);
        const reply = path
          ? await pilot.fillNamed(fields, {stableMs: 0})
          : await pilot.request({op: "fill_form", stableMs: 0, groups: [{
              fields: entries.map(([fieldName,value]) => ({fieldName,value}))
            }]});
        cold();
        assert.equal(reply.status, "verified");
        const total = entries.length;
        assert.equal(reply.text, JSON.stringify({
          completed: total, attempted: total, path, fields: Array(total).fill("checked"), total
        }));
        receipts.push(reply.text);
        await pilot.withPage(async page => {
          assert.equal(await page.evaluate(entries => {
            const form = document.forms[0];
            return !form.dataset.submitted && entries.every(([key, value]) => {
              const nodes = document.getElementsByName(key);
              return nodes.length === 1 && nodes[0].value === value &&
                nodes[0].validity.valid && nodes[0].getAttribute("aria-invalid") !== "true";
            });
          }, entries), true);
        });
      }
      await fill({first:"Zoë 🌱",note:"第一行"},batch ? "batch" : "cdp");
      if (!batch) {
        await fill(Object.fromEntries(Array.from({length:32},(_,i)=>["f"+i,"field-"+i])), "cdp");
        await fill({amount:"123"}, "playwright");
        await fill({first:"next"});
      }
      cold();
      // History itself is arbitrary text, so read it only after the cold check.
      const history = JSON.parse((await pilot.request({op:"history"})).text);
      console.log(JSON.stringify({receipts,history}));
    } finally {
      await pilot.close();
    }
  `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "--eval", script, origin, path],
      { timeout: 45000 },
    );
    const { receipts, history }: { receipts: string[]; history: unknown[] } =
      JSON.parse(stdout);
    expect(new Set(receipts).size).toBe(path === "batch" ? 1 : 4);
    const reference = (await import("js-tiktoken")).getEncoding("o200k_base");
    expect(history.slice(1)).toMatchObject(
      receipts.map((receipt) => ({
        op: "fill_form",
        status: "verified",
        tokens: reference.encode(receipt, [], []).length,
      })),
    );
  },
  60000,
);

async function open(pilot: Webpilot) {
  await pilot.open(origin, { snapshot: false });
  return pilot.withPage(async (page) => page);
}

test.each(["reset", "replace"])(
  "default stability rejects delayed %s without repeating the input",
  async (mode) => {
    await pool.use(async (pilot) => {
      const page = await open(pilot);
      await page.evaluate((mode) => {
        const node = document.querySelector("input")!;
        node.oninput = () =>
          setTimeout(() => {
            if (mode === "reset") node.form!.reset();
            else {
              const replacement = node.cloneNode() as HTMLInputElement;
              replacement.value = node.value;
              node.replaceWith(replacement);
            }
            document.forms[0].dataset.changed = "yes";
          }, 20);
      }, mode);
      await expect(
        pilot.fillNamed({ first: "sensitive draft" }),
      ).rejects.toMatchObject({ code: "UNCONFIRMED" });
      await page.locator("[data-changed=yes]").waitFor();
      expect(await page.inputValue("[name=first]")).toBe(
        mode === "reset" ? "" : "sensitive draft",
      );
      expect(await page.locator("form").getAttribute("data-edits")).toBe(
        "first ",
      );
      const history = await pilot.request({ op: "history" });
      expect(history.text).not.toContain("sensitive draft");
      expect(JSON.parse(history.text).at(-1).status).toBe("unconfirmed");
    });
  },
);

test("cancellation before the first request and between edits never dispatches later fields", async () => {
  await pool.use(async (pilot) => {
    const page = await open(pilot);
    await expect(
      pilot.fillNamed({ first: "never" }, {}, AbortSignal.abort()),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    expect(await page.inputValue("[name=first]")).toBe("");
    await page.evaluate(() => {
      document.querySelector("input")!.oninput = () =>
        document.forms[0].setAttribute("aria-busy", "true");
    });
    const controller = new AbortController();
    const result = pilot.fillNamed(
      { first: "one", note: "must stay blank" },
      {},
      controller.signal,
    );
    const rejected = expect(result).rejects.toMatchObject({
      code: "UNCONFIRMED",
    });
    await page.locator("form[aria-busy=true]").waitFor();
    controller.abort();
    await rejected;
    expect(await page.inputValue("[name=note]")).toBe("");
    expect(await page.locator("form").getAttribute("data-edits")).toBe(
      "first ",
    );
  });
});

test("parallel first fills isolate values and never reuse a field handle across contexts", async () => {
  const sessions = await Promise.all(
    Array.from({ length: 3 }, () => pool.acquire()),
  );
  try {
    const pages = await Promise.all(sessions.map(open));
    const values = ["Ana", "アキ", "علي"];
    await Promise.all(
      sessions.map(async (pilot, i) => {
        const result = await pilot.fillNamed(
          { first: values[i] },
          { stableMs: 0 },
        );
        expect(result.status).toBe("verified");
        expect(JSON.parse(result.text).path).toBe("cdp");
      }),
    );
    expect(
      await Promise.all(pages.map((p) => p.inputValue("[name=first]"))),
    ).toEqual(values);
  } finally {
    await Promise.all(sessions.map((p) => p.close()));
  }
});

test("single-session prewarming discards a handle compiled for a previous document", async () => {
  let unblock!: () => void;
  const gate = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  let held = false,
    discarded = false;
  const single = new BrowserPool(
    { capacity: 1, autoInstall: false },
    {
      prepare: async (ctx) => {
        const attach = ctx.newCDPSession.bind(ctx);
        ctx.newCDPSession = async (target) => {
          const session = await attach(target);
          const send = session.send;
          session.send = (async (method: string, ...args: unknown[]) => {
            if (held && method === "Runtime.releaseObject") discarded = true;
            const reply = await Reflect.apply(send, session, [method, ...args]);
            // Pause delivery of the real compiled function to the SDK. The
            // renderer can still navigate while the previous result is in flight.
            if (!held && method === "Runtime.evaluate") {
              held = true;
              await gate;
            }
            return reply;
          }) as typeof session.send;
          return session;
        };
      },
    },
  );
  try {
    await single.use(async (pilot) => {
      const page = await open(pilot);
      await expect.poll(() => held, { timeout: 5000 }).toBe(true);
      expect(await page.locator("form").getAttribute("data-edits")).toBe("");
      await pilot.open(origin + "/new", { snapshot: false });
      unblock();
      await expect.poll(() => discarded, { timeout: 5000 }).toBe(true);
      const result = await pilot.fillNamed(
        { first: "new document" },
        { stableMs: 0 },
      );
      expect(JSON.parse(result.text).path).toBe("cdp");
      expect(
        await page.locator("form[data-key=new] input[name=first]").inputValue(),
      ).toBe("new document");
      expect(await page.locator("form").getAttribute("data-edits")).toBe(
        "first ",
      );
    });
  } finally {
    unblock();
    await single.close();
  }
});
