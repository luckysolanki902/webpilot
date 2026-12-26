// Loopback-only stress test for queued 5.3 workflows. Twice as many jobs as
// slots arrive together. Each uses the same page and must see only its own data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { BrowserPool } from "../dist/sdk.js";
import { Scheduler } from "../dist/backend/scheduler.js";
import { warmSession } from "../dist/core/fast.js";

const waves = Number(process.env.WAVES ?? 5);
assert(
  Number.isInteger(waves) && waves >= 2 && waves <= 50,
  "WAVES must be 2–50",
);
const slots = 8,
  arrivals = 16,
  maxPending = arrivals - slots;
const html = `<!doctype html><meta charset="utf-8"><title>Draft</title>
<h1 id="title">Ready</h1><input name="owner"><input name="note">
<input type="file" id="keep"><input type="file" id="reset">
<button id="ask" onclick="window.answer=prompt('Name?')">Ask</button>
<button id="route" onclick="setTimeout(()=>history.pushState(null,'','/step?owner='+document.querySelector('[name=owner]').value+'#end'),20)">Continue</button>
<a href="/done">Finish</a>
<script>document.querySelector("#reset").onchange=(e)=>
  Promise.resolve().then(()=>{e.target.value=""});
window.counts={input:0,change:0};
for(const name of ["input","change"])document.querySelector("#keep").addEventListener(name,()=>window.counts[name]++);
</script>`;
let visits = 0;
const server = createServer((req, res) => {
  if (req.url === "/done") visits++;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(html);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const pool = new BrowserPool({
  capacity: slots,
  timeout: 15000,
  tokenAccounting: "upper-bound",
});
const queue = new Scheduler({ capacity: slots, maxPending });
const samples = { queueMs: [], processingMs: [], totalMs: [] };
const closed = new Set();
let refusedResets = 0,
  peak = 0;

async function workflow(app, owner) {
  peak = Math.max(peak, pool.active);
  const base64 = Buffer.from(owner).toString("base64");
  const start = origin + "/start";
  const opened = await app.open(start, { expect: { url: start } });
  assert.equal(opened.status, "verified");
  await app.withPage(async (page) => {
    page.context().once("close", () => closed.add(owner));
  });
  const heading = await app.extract({ selector: "#title", full: true });
  assert.equal(heading.text, "Ready");
  const filled = await app.fillNamed(
    { owner, note: "Draft for " + owner },
    { stableMs: 0 },
  );
  assert.equal(filled.status, "verified");
  const file = { name: "draft.txt", mimeType: "text/plain", base64 };
  const upload = (selector) =>
    app.request({ op: "upload", origin, selector, files: [file] });
  assert.equal((await upload("#keep")).status, "verified");
  // A site that discards the file must never be reported as a success.
  await assert.rejects(upload("#reset"), { code: "UNCONFIRMED" });
  refusedResets++;
  const answered = await app.request({
    op: "dialog",
    origin,
    selector: "#ask",
    kind: "prompt",
    message: "Name?",
    accept: true,
    promptText: owner,
  });
  assert.equal(answered.status, "verified");
  const routed = await app.click("Continue", {
    role: "button",
    expect: { url: origin + "/step?owner=" + owner + "#end" },
    stableMs: 40,
  });
  // Receipts omit the query and fragment, which can carry private values.
  assert.deepEqual(
    [routed.status, routed.text],
    ["verified", origin + "/step"],
  );
  const pdf = JSON.parse(
    (await app.request({ op: "pdf", origin, includeBase64: true })).text,
  );
  const bytes = Buffer.from(pdf.base64, "base64");
  assert.equal(bytes.length, pdf.bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), pdf.sha256);
  assert(bytes.subarray(-64).includes("%%EOF"));
  await app.withPage(async (page) => {
    assert.deepEqual(
      await page.evaluate(async () => [
        document.querySelector("[name=owner]").value,
        document.querySelector("[name=note]").value,
        await document.querySelector("#keep").files[0].text(),
        document.querySelector("#reset").files.length,
        window.answer,
        window.counts,
        "__wpPress" in window,
      ]),
      [
        owner,
        "Draft for " + owner,
        owner,
        0,
        owner,
        { input: 1, change: 1 },
        false,
      ],
    );
    assert.equal(
      warmSession(page)?.listenerCount("Runtime.bindingCalled") ?? 0,
      0,
    );
  });
  const done = await app.click("Finish", {
    role: "link",
    expect: { url: origin + "/done" },
  });
  assert.equal(done.status, "verified");
}
function stats(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const p = (q) => +sorted[Math.ceil(sorted.length * q) - 1].toFixed(2);
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
}
const watchdog = setTimeout(
  () => {
    console.error("Webpilot load test exceeded deadline");
    process.exit(1);
  },
  90000 + waves * 4000,
).unref();
const heap = [];
const start = performance.now();
try {
  for (let wave = 0; wave < waves; wave++) {
    const arrived = performance.now();
    const jobs = Array.from({ length: arrivals }, (_, i) => {
      const owner = `w${wave}-u${i}`;
      return queue.run(owner, async () => {
        const begin = performance.now();
        await pool.use((app) => workflow(app, owner));
        const end = performance.now();
        samples.queueMs.push(begin - arrived);
        samples.processingMs.push(end - begin);
        samples.totalMs.push(end - arrived);
      });
    });
    const settled = Promise.allSettled(jobs);
    // The queue is full. New work is refused immediately instead of growing it.
    await assert.rejects(
      queue.run("overflow", async () => assert.fail("Overflow ran")),
      { code: "BUSY" },
    );
    const errors = (await settled)
      .filter((r) => r.status === "rejected")
      .map((r) => r.reason);
    if (errors.length)
      throw new AggregateError(errors, "Workflow failed in wave " + wave);
    const expected = (wave + 1) * arrivals;
    assert.deepEqual([queue.active, queue.pending, pool.active], [0, 0, 0]);
    assert.equal(closed.size, expected);
    assert.equal(visits, expected);
    assert.equal(refusedResets, expected);
    // Work cancelled while waiting must never start, or strand later jobs.
    const abort = new AbortController();
    const release = Promise.withResolvers();
    const holding = Array.from({ length: slots }, (_, i) =>
      queue.run("hold" + i, () => release.promise),
    );
    const cancelled = queue.run(
      "cancelled",
      async () => assert.fail("Cancelled job ran"),
      { signal: abort.signal },
    );
    abort.abort();
    await assert.rejects(cancelled, { code: "CANCELLED" });
    release.resolve();
    await Promise.all(holding);
    global.gc?.();
    heap.push(process.memoryUsage().heapUsed);
  }
} finally {
  queue.close();
  await pool.close();
  server.closeAllConnections();
  server.close();
  clearTimeout(watchdog);
}
const elapsedMs = performance.now() - start;
await assert.rejects(pool.acquire(), { code: "CLOSED" });
assert.equal(samples.totalMs.length, arrivals * waves);
assert.equal(peak, slots);
const mib = (n) => +(n / 1048576).toFixed(2);
console.log(
  JSON.stringify(
    {
      slots,
      arrivals,
      waves,
      verified: samples.totalMs.length,
      refusedResets,
      overflowRejections: waves,
      cancelledInQueue: waves,
      contextsClosed: closed.size,
      ...Object.fromEntries(
        Object.entries(samples).map(([k, v]) => [k, stats(v)]),
      ),
      nodeHeapMiB: { first: mib(heap[0]), last: mib(heap.at(-1)) },
      elapsedMs: +elapsedMs.toFixed(2),
      workflowsPerSecond: +(
        (samples.totalMs.length * 1000) /
        elapsedMs
      ).toFixed(2),
    },
    null,
    2,
  ),
);
