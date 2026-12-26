import { beforeAll, afterAll, beforeEach, expect, test, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { createHash } from "node:crypto";
import { warm, warmSession } from "../../src/core/fast.js";
import { FileActions } from "../../src/core/files.js";

let page: Page, browser: Browser;
const actions = new FileActions();
const origin = "https://files.test";
const bytes = Buffer.from([0, 255, 1, 240, 65, 28, 7]);
const file = {
  name: "file.bin",
  mimeType: "application/octet-stream",
  base64: bytes.toString("base64"),
};
const upload = {
  op: "upload",
  origin,
  files: [file],
  selector: 'input[type="file"]',
} as const;
const send = (selector = upload.selector as string) =>
  actions.run(page, { ...upload, selector, files: [file] }, 3000);
const dialog = {
  op: "dialog",
  origin,
  selector: "#ask",
  kind: "prompt",
  message: "Name?",
  accept: true,
  promptText: "private",
} as const;
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.WP_CHROMIUM });
  page = await browser.newPage();
  warm(page, undefined, false);
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><input type="file" multiple id="doc">
    <button id="ask" onclick="window.answer=prompt('Name?')"><span>Ask</span></button>
    <button id="other" onclick="window.foreign=prompt('Name?')">Other</button>
    <script>window.events=[];
    for(const name of ["input","change"])document.addEventListener(name,e=>events.push([e.type,e.bubbles,e.composed]));
    </script>`,
    }),
  );
  for (let i = 0; i < 100 && !warmSession(page); i++)
    await new Promise((r) => setTimeout(r, 10));
  expect(warmSession(page)).toBeDefined();
});
beforeEach(async () => {
  await page.goto(origin);
});
afterAll(async () => {
  await browser?.close();
});

test("one guarded direct selection ignores main-world hooks, preserves file bytes, count and DOM event order", async () => {
  await page.evaluate(() => {
    Object.defineProperty(window, "DataTransfer", { value: undefined });
    Object.defineProperty(window, "File", { value: undefined });
    Object.defineProperty(Uint8Array, "fromBase64", {
      value: () => {
        throw Error("main world");
      },
    });
  });
  const spy = vi.spyOn(page.mainFrame(), "$");
  try {
    const files = [file, { ...file, name: "empty.txt", base64: "" }];
    const result = await actions.run(page, { ...upload, files }, 3000);
    expect(result.status).toBe("verified");
    expect(JSON.parse(result.text).selected).toEqual([
      { name: file.name, size: bytes.length },
      { name: "empty.txt", size: 0 },
    ]);
    expect(spy).not.toHaveBeenCalled();
    expect(
      await page.evaluate(async () =>
        Array.from(
          new Uint8Array(
            await document.querySelector("input")!.files![0].arrayBuffer(),
          ),
        ),
      ),
    ).toEqual([...bytes]);
    expect(await page.evaluate(() => Reflect.get(window, "events"))).toEqual([
      ["input", true, true],
      ["change", true, false],
    ]);
  } finally {
    spy.mockRestore();
  }
});
test.each(["clear", "replace", "microtask", "timer"])(
  "never verifies or retries after a %s reset in the change handler",
  async (mode) => {
    await page.evaluate((mode) => {
      const el = document.querySelector("input")!;
      const clear = () => void (el.value = "");
      el.onchange = () => {
        if (mode === "clear") clear();
        else if (mode === "microtask") void Promise.resolve().then(clear);
        else if (mode === "timer") setTimeout(clear, 0);
        else el.replaceWith(el.cloneNode());
      };
    }, mode);
    expect((await send()).status).toBe("unconfirmed");
    expect(
      await page.evaluate(() => Reflect.get(window, "events").length),
    ).toBe(2);
  },
);
test.each(["light", "shadow"])(
  "a duplicate %s target cannot receive a file",
  async (mode) => {
    await page.evaluate((mode) => {
      const host = document.body.appendChild(document.createElement("div"));
      const target =
        mode === "shadow" ? host.attachShadow({ mode: "open" }) : host;
      target.innerHTML = '<input type="file">';
    }, mode);
    expect((await send()).status).toBe("failed");
    expect(await page.evaluate(() => Reflect.get(window, "events"))).toEqual(
      [],
    );
  },
);
test("an invalid selector is a failure with nothing written", async () => {
  expect((await send("input[")).status).toBe("failed");
  expect(await page.evaluate(() => Reflect.get(window, "events"))).toEqual([]);
});
test.each(["pointerdown", "mousedown", "focus", "mouseup", "click"])(
  "accepts one matching prompt opened on %s",
  async (event) => {
    await page.evaluate((event) => {
      const b = document.querySelector<HTMLButtonElement>("#ask")!;
      b.onclick = null;
      b.addEventListener(
        event,
        () => Reflect.set(window, "answer", prompt("Name?")),
        { once: true },
      );
    }, event);
    expect((await actions.run(page, dialog, 3000)).status).toBe("verified");
    expect(await page.evaluate(() => Reflect.get(window, "answer"))).toBe(
      "private",
    );
  },
);
test.each(["hidden", "disabled", "covered"])(
  "a %s trigger that never receives a click is failed, not unconfirmed",
  async (mode) => {
    await page.evaluate((mode) => {
      const b = document.querySelector<HTMLButtonElement>("#ask")!;
      if (mode === "hidden") b.hidden = true;
      else if (mode === "disabled") b.disabled = true;
      else {
        const cover = document.body.appendChild(document.createElement("div"));
        cover.style.cssText = "position:fixed;inset:0;z-index:9";
      }
    }, mode);
    expect((await actions.run(page, dialog, 600)).status).toBe("failed");
    expect(await page.evaluate(() => Reflect.has(window, "answer"))).toBe(
      false,
    );
  },
);
test("an armed prompt handler refuses a matching dialog the click did not open", async () => {
  // A moving control passes the readiness check but never becomes stable, so
  // the handler stays armed while an unrelated script opens the same prompt.
  await page.evaluate(() => {
    const b = document.querySelector<HTMLButtonElement>("#ask")!;
    b.animate([{ translate: "0px" }, { translate: "90px" }], {
      duration: 700,
      iterations: Infinity,
      direction: "alternate",
    });
  });
  const pending = actions.run(page, dialog, 1500);
  await new Promise((r) => setTimeout(r, 250));
  expect(await page.evaluate(() => prompt("Name?"))).toBeNull();
  expect((await pending).status).toBe("unconfirmed");
  expect(await page.evaluate(() => Reflect.has(window, "answer"))).toBe(false);
  expect(await page.evaluate(() => Reflect.has(window, "__wpPress"))).toBe(
    false,
  );
});
test("real prompts use trusted input, clean up the binding and repeat across reloads", async () => {
  const session = warmSession(page)!;
  let armed = 0;
  const observe = () => armed++;
  session.on("Runtime.bindingCalled", observe);
  try {
    for (let i = 0; i < 8; i++) {
      if (i === 4) await page.reload();
      const result = await actions.run(page, dialog, 3000);
      expect(result.status).toBe("verified");
      expect(await page.evaluate(() => Reflect.get(window, "answer"))).toBe(
        "private",
      );
      expect(await page.evaluate(() => Reflect.has(window, "__wpPress"))).toBe(
        false,
      );
    }
    expect(armed).toBe(8);
  } finally {
    session.off("Runtime.bindingCalled", observe);
  }
});
test.each(["synthetic", "different", "hidden", "disabled"])(
  "a %s trigger cannot authorize another prompt",
  async (mode) => {
    await page.evaluate((mode) => {
      const b = document.querySelector<HTMLButtonElement>("#ask")!;
      if (mode === "hidden") b.hidden = true;
      else b.disabled = true;
    }, mode);
    const pending = actions.run(page, dialog, 1200);
    await new Promise((r) => setTimeout(r, 120));
    if (mode === "different") {
      await page.click("#other");
      expect(
        await page.evaluate(() => Reflect.get(window, "foreign")),
      ).toBeNull();
    } else {
      const answer = await page.evaluate((mode) => {
        if (mode === "synthetic") {
          const b = document.querySelector<HTMLButtonElement>("#ask")!;
          b.disabled = false;
          b.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              isPrimary: true,
              button: 0,
            }),
          );
          b.disabled = true;
        }
        return prompt("Name?");
      }, mode);
      expect(answer).toBeNull();
    }
    expect((await pending).status).not.toBe("verified");
    expect(await page.evaluate(() => Reflect.has(window, "answer"))).toBe(
      false,
    );
  },
);
test("production PDF stream has a trailer and full digest", async () => {
  const r = await actions.run(
    page,
    { op: "pdf", origin, includeBase64: true },
    5000,
  );
  expect(r.status).toBe("verified");
  const body = JSON.parse(r.text),
    data = Buffer.from(body.base64, "base64");
  expect(data.subarray(-64).includes("%%EOF")).toBe(true);
  expect(body.sha256).toBe(createHash("sha256").update(data).digest("hex"));
});
