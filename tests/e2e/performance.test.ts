import { test, expect } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { Engine } from "../../src/core/engine";
import { count, percentile } from "../../src/core/view";
test("100-product task verifies every result including updates slower than 500ms", async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    if (req.url === "/receipt") {
      hits++;
      res.end("ok");
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<title>Store</title><button onclick="advance()">Next</button><h2>Page 0</h2>' +
        Array.from(
          { length: 100 },
          (_, i) =>
            "<article><h3>Product " +
            i +
            "</h3><p>Blue item " +
            i +
            " costs $" +
            i +
            "</p><button>Add " +
            i +
            "</button></article>",
        ).join("") +
        '<script>let n=0;function advance(){fetch("/receipt");const next=++n;setTimeout(()=>document.querySelector("h2").textContent="Page "+next, next===22?900:next===21?350:0)}</script>',
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  if (!a || typeof a === "string") throw Error();
  const engine = new Engine({ timeout: 5000 });
  try {
    const view = await engine.request({
      op: "navigate",
      url: "http://127.0.0.1:" + a.port,
      focus: "Next",
      budget: 100,
    });
    const id = Number(view.text.match(/@(\d+) button Next/)?.[1]);
    expect(id).toBeGreaterThan(0);
    const times: number[] = [],
      delays: number[] = [];
    for (let i = 1; i <= 22; i++) {
      const start = performance.now();
      const result = await engine.request({
        op: "click",
        elementId: id,
        expect: { heading: "Page " + i },
      });
      const ms = Math.round(performance.now() - start);
      expect(result.status).toBe("verified");
      expect(count(result.text)).toBeLessThanOrEqual(24);
      if (i <= 20) times.push(ms);
      else delays.push(ms);
    }
    expect(hits).toBe(22);
    const p50 = percentile(times, 0.5),
      p95 = percentile(times, 0.95);
    console.log(
      JSON.stringify({
        times,
        p50,
        p95,
        delays,
        hits,
        openTokens: count(view.text),
      }),
    );
    expect(p50).toBeLessThan(350);
    expect(p95).toBeLessThan(750);
    expect(delays[0]).toBeGreaterThanOrEqual(340);
    expect(delays[1]).toBeGreaterThanOrEqual(890);
  } finally {
    await engine.close();
    server.close();
  }
}, 60000);

test("named three-field actions stay under 25 ms at the median with independent DOM readback", async () => {
  const { Webpilot } = await import("../../src/sdk");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.WP_CHROMIUM,
  });
  try {
    const context = await browser.newContext();
    const pilot = Webpilot.attach(context, async () => {});
    await context.route("https://fixture.test/**", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: '<form><input name="first"><input name="mail" type="email"><textarea name="memo"></textarea></form>',
      }),
    );
    await pilot.open("https://fixture.test/", { snapshot: false });
    const page = context.pages()[0];
    const times: number[] = [];
    for (let i = 0; i < 41; i++) {
      const fields = {
        first: "Ada-" + i,
        mail: "name" + i + "@example.org",
        memo: "Notes " + i,
      };
      const start = performance.now();
      const receipt = await pilot.fillNamed(fields, { stableMs: 0 });
      times.push(performance.now() - start);
      expect(JSON.parse(receipt.text).path).toBe("cdp");
      expect(
        await page.evaluate(() =>
          Object.fromEntries(new FormData(document.forms[0])),
        ),
      ).toEqual(fields);
    }
    const p50 = percentile(times, 0.5),
      p95 = percentile(times, 0.95);
    console.log(
      JSON.stringify({
        form: "named",
        samples: times.length,
        first: times[0],
        p50,
        p95,
      }),
    );
    expect(p50).toBeLessThan(25);
    await pilot.close();
  } finally {
    await browser.close();
  }
}, 30000);
