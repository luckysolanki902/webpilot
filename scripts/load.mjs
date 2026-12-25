import { BrowserPool } from "../dist/sdk.js";
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
const capacity = Number(process.env.CONCURRENCY ?? 4);
const pool = new BrowserPool({ capacity, timeout: 10000 });
const waves = Number(process.env.WAVES ?? 10);
assert.ok(Number.isInteger(waves) && waves >= 1 && waves <= 1000);
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  res.setHeader("Set-Cookie", "seen=1; HttpOnly");
  res.end(
    "<main>" +
      (req.headers.cookie ? "leaked" : req.url.slice(1)) +
      "</main><label>Field<input></label><button onclick=\"document.querySelector('main').textContent=document.querySelector('input').value\">Save</button>",
  );
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port + "/";
const latencies = [],
  start = performance.now(),
  rss = [];
try {
  for (let i = 0; i < waves; i++) {
    const jobs = Array.from({ length: capacity }, (_, j) =>
      pool.use(async (session) => {
        const t = performance.now(),
          id = "job-" + i + "-" + j;
        await session.open(base + id);
        assert.equal((await session.extract({ selector: "main" })).text, id);
        await session.fill({ Field: "saved-" + id });
        await session.click("Save", { expect: "saved-" + id });
        assert.equal(
          (await session.extract({ selector: "main" })).text,
          "saved-" + id,
        );
        latencies.push(Math.round(performance.now() - t));
      }),
    );
    assert.equal(pool.active, capacity);
    await assert.rejects(pool.acquire(), { code: "BUSY" });
    await Promise.all(jobs);
    assert.equal(pool.active, 0);
    rss.push(Math.round(process.memoryUsage().rss / 1048576));
  }
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1];
  console.log(
    JSON.stringify({
      capacity,
      waves,
      verified: latencies.length,
      overflowRejected: waves,
      elapsedMs: Math.round(performance.now() - start),
      p50ms: latencies[Math.ceil(latencies.length * 0.5) - 1],
      p95ms: p95,
      maxMs: latencies.at(-1),
      nodeRssMiB: rss,
    }),
  );
  assert.equal(latencies.length, waves * capacity);
  assert.ok(p95 < 15000);
} finally {
  await pool.close();
  server.close();
}
