import { createHash } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { Webpilot } from "../../src/sdk";
import { FileActions, type FileStep } from "../../src/core/files";

const origin = "https://forms.test";
const text = Buffer.from("résumé 👩🏽‍💻");
const file = {
  name: "Résumé.txt",
  mimeType: "text/plain",
  base64: text.toString("base64"),
};
const actions = new FileActions();
let browser: Browser, page: Page;
const run = (s: FileStep, signal?: AbortSignal) =>
  actions.run(page, s, 3000, signal);
beforeAll(async () => {
  browser = await chromium.launch({ executablePath: process.env.WP_CHROMIUM });
  page = await browser.newPage();
  await page.route("**/*", async (route) => {
    if (route.request().url().endsWith("/huge"))
      return route.fulfill({
        contentType: "application/octet-stream",
        headers: {
          "content-disposition": 'attachment; filename="huge.bin"',
        },
        body: Buffer.alloc(4 * 1024 * 1024 + 1),
      });
    if (route.request().url().endsWith("/receipt"))
      return route.fulfill({
        contentType: "text/plain",
        headers: {
          "content-disposition": 'attachment; filename="receipt.txt"',
        },
        body: text,
      });
    return route.fulfill({
      contentType: "text/html",
      body: `
      <input type=file multiple id=f>
      <button id=choose onclick="f.click()">Choose</button>
      <a id=link href="/receipt">Download</a>
      <a id=large href="/huge">Large</a>
      <button id=prompt onclick="window.answer=prompt('What?')">Prompt</button>
      <button id=confirm onclick="window.answer=confirm('Sure?')">Confirm</button>
      <button id=alert onclick="alert('Hello')">Alert</button>
      <button id=none onclick="window.count=(window.count||0)+1">No effect</button>
    `,
    });
  });
});
beforeEach(async () => {
  await page.goto(origin);
});
afterAll(async () => {
  await browser?.close();
});

test.each([false, true])(
  "file bytes reach the correct input through chooser=%s",
  async (chooser) => {
    const result = await run({
      op: "upload",
      origin,
      selector: chooser ? "#choose" : "#f",
      chooser,
      files: [file, { ...file, name: "empty.txt", base64: "" }],
    });
    expect(result.status).toBe("verified");
    expect(JSON.parse(result.text).selected).toEqual([
      { name: file.name, size: text.length },
      { name: "empty.txt", size: 0 },
    ]);
    expect(
      await page
        .locator("#f")
        .evaluate(async (node) => (node as HTMLInputElement).files?.[0].text()),
    ).toEqual(text.toString());
  },
);
test("rejects ambiguous, stale-origin and cancelled actions before any click", async () => {
  const action = {
    op: "upload",
    origin,
    selector: "#none",
    chooser: true,
    files: [file],
  } as const;
  for (const result of [
    await run({ ...action, selector: "button", files: [file] }),
    await run({ ...action, origin: "https://elsewhere.test", files: [file] }),
    await run({ ...action, files: [file] }, AbortSignal.abort()),
  ])
    expect(result.status).toBe("failed");
  expect(await page.evaluate(() => Reflect.has(window, "count"))).toBe(false);
});
test.each([true, false])(
  "download retrieves exact bytes with optional inline content=%s",
  async (includeBase64) => {
    const r = await run({
      op: "download",
      origin,
      selector: "#link",
      filename: "receipt.txt",
      includeBase64,
    });
    expect(r.status).toBe("verified");
    expect(JSON.parse(r.text)).toStrictEqual({
      name: "receipt.txt",
      bytes: text.length,
      sha256: createHash("sha256").update(text).digest("hex"),
      ...(includeBase64 ? { base64: file.base64 } : {}),
    });
  },
);
test.each(["#link", "#large"])(
  "oversized and mismatched downloads never return contents (%s)",
  async (selector) => {
    const [item, r] = await Promise.all([
      page.waitForEvent("download", { timeout: 3000 }),
      run({
        op: "download",
        origin,
        selector,
        filename: selector === "#link" ? "wrong.txt" : undefined,
        includeBase64: true,
      }),
    ]);
    expect(item.suggestedFilename()).toBe(
      selector === "#link" ? "receipt.txt" : "huge.bin",
    );
    expect(r.status).toBe("unconfirmed");
    expect(r.text).not.toContain("base64");
  },
);
test("a PDF is produced in memory and the default receipt leaves out bytes", async () => {
  for (const includeBase64 of [true, false]) {
    const r = await run({
      op: "pdf",
      origin,
      format: "A4",
      landscape: true,
      printBackground: true,
      includeBase64,
    });
    expect(r.status).toBe("verified");
    const out = JSON.parse(r.text);
    if (includeBase64) {
      const pdf = Buffer.from(out.base64, "base64");
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdf.length).toBe(out.bytes);
    } else expect(out).not.toHaveProperty("base64");
  }
});
test.each([
  ["confirm", "Sure?", true, true],
  ["confirm", "Sure?", false, false],
  ["prompt", "What?", true, "hello"],
  ["prompt", "What?", false, null],
  ["alert", "Hello", true, undefined],
] as const)(
  "handles %s exactly once %#",
  async (kind, message, accept, answer) => {
    const result = await run({
      op: "dialog",
      selector: "#" + kind,
      origin,
      kind,
      message,
      accept,
      promptText: kind === "prompt" && accept ? "hello" : undefined,
    });
    expect(result.status).toBe("verified");
    expect(await page.evaluate(() => Reflect.get(window, "answer"))).toBe(
      answer,
    );
    expect(result.text).not.toContain("hello");
  },
);
test("dismisses a mismatched dialog, rejects invalid prompt text and leaves no handler", async () => {
  const action = {
    op: "dialog",
    selector: "#confirm",
    origin,
    kind: "confirm",
    message: "Wrong",
    accept: true,
  } as const;
  expect((await run({ ...action, promptText: "secret" })).status).toBe(
    "failed",
  );
  expect(await page.evaluate(() => Reflect.has(window, "answer"))).toBe(false);
  expect((await run(action)).status).toBe("unconfirmed");
  expect(await page.evaluate(() => Reflect.get(window, "answer"))).toBe(false);
  expect(await page.evaluate(() => confirm("Wrong"))).toBe(false);
});
test("timeouts release all event listeners and never repeat an uncertain click", async () => {
  const req = { origin, selector: "#none", timeout: 300 };
  for (const s of [
    { op: "dialog", ...req, kind: "alert", message: "None", accept: true },
    { op: "upload", ...req, chooser: true, files: [file] },
    { op: "download", ...req },
  ] as FileStep[]) {
    expect((await run(s)).status).toBe("unconfirmed");
  }
  expect(await page.evaluate(() => Reflect.get(window, "count"))).toBe(3);
  for (const name of ["download", "dialog", "filechooser"])
    expect(
      (page as unknown as import("node:events").EventEmitter).listenerCount(
        name,
      ),
    ).toBe(0);
});
test("the SDK exposes file commands without persisting sensitive arguments or artifact data in history", async () => {
  const sdk = Webpilot.fromPage(page);
  try {
    await expect(
      sdk.request({
        op: "upload",
        origin,
        selector: "#f",
        files: [{ ...file, name: "../../path" }],
      }),
    ).rejects.toMatchObject({ code: "INVALID" });
    const selected = await sdk.request({
      op: "upload",
      origin,
      selector: "#f",
      files: [file],
    });
    expect(selected.status).toBe("verified");
    const receipt = await sdk.request({
      op: "download",
      origin,
      selector: "#link",
      includeBase64: true,
    });
    expect(JSON.parse(receipt.text).base64).toEqual(file.base64);
    const log = (await sdk.request({ op: "history" })).text;
    expect(log).not.toContain(file.base64);
    expect(log).not.toContain(file.name);
    expect(log).not.toContain(origin);
  } finally {
    await sdk.close();
  }
});
test("stops waiting for a chooser on cancellation and cannot attach later", async () => {
  const cancel = new AbortController();
  const action = run(
    { op: "upload", origin, selector: "#none", files: [file], chooser: true },
    cancel.signal,
  );
  await page.waitForFunction(() => Reflect.get(window, "count") === 1);
  cancel.abort();
  expect((await action).status).toBe("unconfirmed");
  await page.click("#choose");
  expect(
    await page
      .locator("#f")
      .evaluate((el) => (el as HTMLInputElement).files?.length),
  ).toBe(0);
});
test("fails closed when an unrelated embedded frame could have opened the prompt", async () => {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const iframe = document.createElement("iframe");
        iframe.src = "https://other.test";
        iframe.onload = () => resolve();
        document.body.append(iframe);
      }),
  );
  const result = await run({
    op: "dialog",
    selector: "#prompt",
    origin,
    kind: "prompt",
    message: "What?",
    accept: true,
    promptText: "private",
  });
  expect(result.status).toBe("unconfirmed");
  expect(await page.evaluate(() => Reflect.get(window, "answer"))).toBeNull();
});

test("an initially missing file input uses strict auto-wait and pins the late target", async () => {
  await page.evaluate(() => {
    setTimeout(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "late";
      document.body.appendChild(input);
    }, 120);
  });
  const result = await run({
    op: "upload",
    origin,
    selector: "#late",
    files: [file],
  });
  expect(result.status).toBe("verified");
  expect(
    await page
      .locator("#f")
      .evaluate((el) => (el as HTMLInputElement).files?.length),
  ).toBe(0);
  expect(
    await page
      .locator("#late")
      .evaluate((el) => (el as HTMLInputElement).files?.[0].name),
  ).toBe(file.name);
});
test("a disabled dialog trigger cannot answer an unrelated same-message prompt", async () => {
  await page.locator("#prompt").evaluate((el) => {
    (el as HTMLButtonElement).disabled = true;
  });
  const ctrl = new AbortController();
  const pending = run(
    {
      op: "dialog",
      origin,
      kind: "prompt",
      selector: "#prompt",
      message: "What?",
      promptText: "private",
      accept: true,
    },
    ctrl.signal,
  );
  try {
    const value = await page.evaluate(
      () =>
        new Promise<string | null>((resolve) =>
          setTimeout(() => resolve(prompt("What?")), 100),
        ),
    );
    expect(value).toBeNull();
  } finally {
    ctrl.abort();
  }
  expect((await pending).status).not.toBe("verified");
});
