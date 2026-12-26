import { afterAll, beforeAll, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Webpilot } from "../../src/sdk.js";

const engines = process.env.WP_ALL_BROWSERS
  ? (["chromium", "firefox", "webkit"] as const)
  : (["chromium"] as const);
const receipt = Buffer.from("Draft A, file attached\n");
const digest = createHash("sha256").update(receipt).digest("hex");
let origin: string;
const server = createServer((req, res) => {
  if (req.url === "/receipt") {
    res.writeHead(200, {
      "content-disposition": 'attachment; filename="draft.txt"',
      "content-type": "application/octet-stream",
    });
    return res.end(receipt);
  }
  if (req.url === "/save" && req.method === "POST") {
    res.writeHead(201, { "content-type": "application/json" });
    return res.end('{"saved":true}');
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html><body>
  <input type="file" hidden id="document">
  <button id="add" onclick="document.querySelector('#document').click()">Attach</button>
  <button id="edit" onclick="document.querySelector('output').textContent=prompt('Label?')">Label</button>
  <output></output>
  <button onclick="fetch('/save',{method:'POST'}).then(r=>r.json()).then(data=>{if(data.saved)this.textContent='Saved'})">Save</button>
  <a href="/receipt">Download</a>
  <script>
    window.counts={};
    document.addEventListener('click', event=>{
      if(!event.isTrusted || !['BUTTON','A'].includes(event.target.tagName))return;
      const key=event.target.textContent;
      window.counts[key]=(window.counts[key]||0)+1
    },true);
  </script></body></html>`);
});
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

test.each(engines)(
  "real %s chooser, JS prompt, response and download all dispatch once",
  async (browser) => {
    const app = await Webpilot.launch({ browser, timeout: 9000 });
    try {
      await app.open(origin, { snapshot: false });
      const selected = await app.request({
        op: "upload",
        origin,
        selector: "#add",
        chooser: true,
        files: [
          {
            name: "draft.txt",
            mimeType: "text/plain",
            base64: receipt.toString("base64"),
          },
        ],
      });
      expect(selected.status).toBe("verified");
      expect(
        await app.withPage((page) =>
          page
            .locator("#document")
            .evaluate(async (el) => (el as HTMLInputElement).files![0].text()),
        ),
      ).toBe(receipt.toString());
      const dialog = await app.request({
        op: "dialog",
        origin,
        selector: "#edit",
        kind: "prompt",
        accept: true,
        message: "Label?",
        promptText: "Draft A",
      });
      expect(dialog.status).toBe("verified");
      expect(
        await app.withPage((page) => page.locator("output").textContent()),
      ).toBe("Draft A");
      const saved = await app.request({
        op: "wait_response",
        click: "Save",
        method: "POST",
        status: 201,
        url: origin + "/save",
      });
      expect(saved.status).toBe("verified");
      await app.withPage((page) =>
        page.getByRole("button", { name: "Saved", exact: true }).waitFor(),
      );
      const result = await app.request({
        op: "download",
        origin,
        selector: "a",
        filename: "draft.txt",
        includeBase64: true,
      });
      expect(result.status).toBe("verified");
      expect(JSON.parse(result.text)).toEqual({
        name: "draft.txt",
        bytes: receipt.length,
        sha256: digest,
        base64: receipt.toString("base64"),
      });
      const clicks = await app.withPage((page) =>
        page.evaluate(() => Reflect.get(window, "counts")),
      );
      expect(clicks).toEqual({ Attach: 1, Label: 1, Save: 1, Download: 1 });
    } finally {
      await app.close();
    }
  },
  50000,
);

test("Chromium reuses its own warmed tab connection across PDF calls", async () => {
  const { warmSession } = await import("../../src/core/fast.js");
  const app = await Webpilot.launch();
  try {
    await app.open(origin, { snapshot: false });
    await expect
      .poll(() => app.withPage(async (page) => !!warmSession(page)))
      .toBe(true);
    const session = await app.withPage(async (page) => warmSession(page)!);
    const first = await app.request({ op: "pdf", origin });
    expect(first.status).toBe("verified");
    const second = await app.request({
      op: "pdf",
      origin,
      includeBase64: true,
    });
    expect(second.status).toBe("verified");
    expect(
      await app.withPage(async (page) => warmSession(page) === session),
    ).toBe(true);
    expect((await session.send("Page.getFrameTree")).frameTree.frame.url).toBe(
      origin + "/",
    );
  } finally {
    await app.close();
  }
});
