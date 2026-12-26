// Loopback-only stress test. Each browser context uses the same URLs and
// selectors but must observe only its own cookies, files, routes and events.
import assert from "node:assert/strict";
import { once, getEventListeners } from "node:events";
import { createServer } from "node:http";
import { BrowserPool } from "../dist/sdk.js";

const waves = Number(process.env.WAVES ?? 5);
assert.ok(
  Number.isInteger(waves) && waves >= 2 && waves <= 50,
  "WAVES must be 2–50",
);
const width = 8;
const html = `<!doctype html><meta charset="utf-8">
<input name="profile"><input id="file" type="file">
<button id="ask" onclick="window.answer = prompt('Name?')">Ask</button>
<button id="save">Save</button>
<a id="export" download="receipt.txt">Export</a>
<script>
document.querySelector("#save").onclick = async () => {
  const preview = await (await fetch("/preview")).json();
  const file = await document.querySelector("#file").files[0].text();
  const name = document.querySelector("[name=profile]").value;
  console.log("saved " + name);
  const reply = await fetch("/commit", {
    method:"POST",
    body: JSON.stringify([name, file, window.answer, localStorage.owner, preview.owner])
  });
  window.receipt = (await reply.json()).owner;
  document.querySelector("#export").href = URL.createObjectURL(new Blob([window.receipt]));
};
</script>`;

const owners = new Set();
let previews = 0,
  submissions = 0;
const server = createServer((req, res) => {
  res.setHeader("cache-control", "no-store");
  if (req.url === "/") {
    res.setHeader("content-type", "text/html; charset=utf-8");
    return res.end(html);
  }
  res.setHeader("content-type", "application/json");
  if (req.url === "/seed") {
    const owner = req.headers["x-webpilot-tag"];
    if (!owners.has(owner) || req.headers.cookie) {
      res.statusCode = 403;
      return res.end("{}");
    }
    res.setHeader("set-cookie", "owner=" + owner + "; SameSite=Strict; Path=/");
    return res.end(JSON.stringify({ owner }));
  }
  if (req.url === "/preview") {
    previews++;
    return res.end('{"owner":"unrouted"}');
  }
  if (req.url === "/commit" && req.method === "POST") {
    submissions++;
    const owner = req.headers.cookie?.match(/^owner=(w\d+-u\d+)$/)?.[1];
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      if (
        !owner ||
        !owners.delete(owner) ||
        req.headers.cookie !== "owner=" + owner ||
        body !== JSON.stringify(Array(5).fill(owner))
      ) {
        res.statusCode = 409;
        return res.end("{}");
      }
      res.statusCode = 201;
      res.end(JSON.stringify({ owner }));
    });
    return;
  }
  res.statusCode = 404;
  res.end("{}");
});

const pool = new BrowserPool({
  capacity: width,
  allowRoutes: true,
  timeout: 15000,
  tokenAccounting: "upper-bound",
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const latencies = [],
  batchTimes = [];
const closed = new Set();
const hooks = (page) =>
  ["console", "dialog", "download", "request", "response", "requestfailed"].map(
    (event) => getEventListeners(page, event).length,
  );
async function workflow(app, owner) {
  const start = performance.now();
  owners.add(owner);
  await app.open(origin, { snapshot: false });
  const listeners = await app.withPage(async (page) => {
    page.context().once("close", () => closed.add(owner));
    const previous = await page.evaluate((id) => {
      const before = [document.cookie, localStorage.getItem("owner")];
      localStorage.owner = id;
      return before;
    }, owner);
    assert.deepEqual(previous, ["", null]);
    return hooks(page);
  });

  const send = (cmd) => app.request(cmd);
  await send({ op: "network", action: "start" });
  await send({ op: "console", action: "start", text: true });
  await send({
    op: "route",
    method: "GET",
    url: origin + "/preview",
    effect: { type: "mock", body: JSON.stringify({ owner }) },
  });
  await send({
    op: "route",
    method: "GET",
    url: origin + "/seed",
    effect: { type: "headers", headers: { "x-webpilot-tag": owner } },
  });
  const seeded = await app.withPage((page) =>
    page.evaluate(async () => (await (await fetch("/seed")).json()).owner),
  );
  assert.equal(seeded, owner);
  assert.equal(
    (await app.fillNamed({ profile: owner }, { stableMs: 0 })).status,
    "verified",
  );
  const base64 = Buffer.from(owner).toString("base64");
  const upload = await send({
    op: "upload",
    origin,
    selector: "#file",
    files: [{ name: "draft.txt", mimeType: "text/plain", base64 }],
  });
  assert.equal(upload.status, "verified");
  const dialog = await send({
    op: "dialog",
    origin,
    selector: "#ask",
    kind: "prompt",
    accept: true,
    message: "Name?",
    promptText: owner,
  });
  assert.equal(dialog.status, "verified");
  const receipt = await send({
    op: "wait_response",
    method: "POST",
    url: origin + "/commit",
    click: "Save",
    status: 201,
    project: ["owner"],
  });
  assert.equal(receipt.status, "verified");
  assert.equal(JSON.parse(receipt.text).fields.owner, owner);
  const traffic = JSON.parse(
    (await send({ op: "network", action: "stop" })).text,
  );
  assert.equal(
    traffic.events.filter((e) => e.method === "POST" && e.status === 201)
      .length,
    1,
  );
  const messages = JSON.parse(
    (await send({ op: "console", action: "stop" })).text,
  );
  assert.deepEqual(
    messages.events.filter((e) => e.level === "log").map((e) => e.text),
    ["saved " + owner],
  );
  await send({ op: "unroute" });
  await app.withPage(async (page) => {
    await page.waitForFunction(() => window.receipt !== undefined);
    const state = await page.evaluate(async () => [
      window.receipt,
      window.answer,
      localStorage.owner,
      document.cookie,
      await document.querySelector("#file").files[0].text(),
      (await (await fetch("/preview")).json()).owner,
    ]);
    assert.deepEqual(state, [
      owner,
      owner,
      owner,
      "owner=" + owner,
      owner,
      "unrouted",
    ]);
  });
  const file = await send({
    op: "download",
    origin,
    selector: "#export",
    filename: "receipt.txt",
    includeBase64: true,
  });
  assert.equal(file.status, "verified");
  assert.equal(JSON.parse(file.text).base64, base64);
  assert.deepEqual(await app.withPage(async (p) => hooks(p)), listeners);
  latencies.push(performance.now() - start);
}

function stats(times) {
  const sorted = times.toSorted((a, b) => a - b);
  const p = (percentile) =>
    Number(sorted[Math.ceil(sorted.length * percentile) - 1].toFixed(2));
  return { p50: p(0.5), p95: p(0.95), max: p(1) };
}

const watchdog = setTimeout(
  () => {
    console.error("Webpilot load test exceeded deadline");
    process.exit(1);
  },
  90000 + waves * 3000,
).unref();
const start = performance.now();
try {
  for (let wave = 0; wave < waves; wave++) {
    const begin = performance.now();
    const sessions = await Promise.all(
      Array.from({ length: width }, () => pool.acquire()),
    );
    assert.equal(pool.active, width);
    await assert.rejects(pool.acquire(), { code: "BUSY" });
    try {
      const outcomes = await Promise.allSettled(
        sessions.map((app, i) => workflow(app, `w${wave}-u${i}`)),
      );
      const errors = outcomes
        .filter((r) => r.status === "rejected")
        .map((r) => r.reason);
      if (errors.length)
        throw new AggregateError(errors, "Workflow failed in wave " + wave);
    } finally {
      await Promise.all(sessions.map((s) => s.close()));
    }
    const expected = (wave + 1) * width;
    assert.equal(pool.active, 0);
    assert.equal(owners.size, 0);
    assert.equal(closed.size, expected);
    assert.equal(previews, expected);
    assert.equal(submissions, expected);
    batchTimes.push(performance.now() - begin);
  }
} finally {
  await pool.close();
  server.closeAllConnections();
  server.close();
  clearTimeout(watchdog);
}
await assert.rejects(pool.acquire(), { code: "CLOSED" });
assert.equal(latencies.length, width * waves);
const elapsedMs = performance.now() - start;
console.log(
  JSON.stringify(
    {
      workers: width,
      waves,
      verified: latencies.length,
      saturationRejections: waves,
      contextsClosed: closed.size,
      workflowMs: stats(latencies),
      batchMs: stats(batchTimes),
      elapsedMs: Number(elapsedMs.toFixed(2)),
      workflowsPerSecond: Number(
        ((latencies.length * 1000) / elapsedMs).toFixed(2),
      ),
    },
    null,
    2,
  ),
);
