import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { BrowserPool } from "../dist/sdk.js";

const capacity = Number(process.env.CONCURRENCY ?? 4);
const waves = Number(process.env.WAVES ?? 12);
assert.ok(Number.isInteger(waves) && waves >= 1 && waves <= 1000);
const batch = process.env.SYNC_FORMS === "1";
const burst = process.env.BURST === "1";
const repeats = Number(process.env.REPEATS ?? 1);
assert.ok(
  Number.isInteger(repeats) &&
    repeats >= 1 &&
    repeats <= 100 &&
    (burst || repeats === 1),
);
const browserCount = Number(process.env.BROWSERS ?? 1);
const limit = Number(process.env.MAX_FORM_P95_MS ?? 0);
assert.ok(Number.isFinite(limit) && limit >= 0);
const server = createServer((req, res) => {
  const id = req.url.slice(1);
  if (!/^job-\d+$/.test(id)) return res.writeHead(404).end();
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("set-cookie", "seen=1; HttpOnly; Path=/");
  res.end(`<!doctype html><main></main><form>
    <input name="first"><input name="mail" type="email">
    <textarea name="memo"></textarea><input name="agree" type="checkbox">
    <button type="button">Inspect</button></form><output></output>
    <script>
      const form = document.forms[0];
      const main = document.querySelector('main');
      const id = "${id}";
      main.textContent = localStorage.owner || ${Boolean(req.headers.cookie)} ? "leaked" : id;
      localStorage.owner = id;
      const events = [];
      form.oninput = e => {
        events.push(e.target.name);
        if (e.target.name === 'agree') setTimeout(() => {
          document.querySelector('output').textContent = "accepted";
        }, 30);
      };
      document.querySelector('button').onclick = () => {
        main.textContent = JSON.stringify([localStorage.owner, ...new FormData(form).values(), events.splice(0)]);
      };
    </script>`);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;

const pool = new BrowserPool({
  capacity,
  browserCount,
  timeout: 15000,
  synchronousFormOrigins: batch ? [origin] : [],
});

// Sample only PID, parent PID and resident KiB. Summed RSS can count shared
// pages more than once. This includes Node and its Chromium descendants.
function sampleTree() {
  if (!["darwin", "linux"].includes(process.platform)) return null;
  const children = new Map();
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], {
    encoding: "utf8",
  });
  for (const line of rows.trim().split("\n")) {
    const [pid, parent, kib] = line.trim().split(/\s+/).map(Number);
    if (pid === process.pid || pid === parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push([pid, kib]);
  }
  const queue = [process.pid];
  let kib = process.memoryUsage().rss / 1024;
  for (const pid of queue) {
    for (const [child, size] of children.get(pid) ?? []) {
      queue.push(child);
      kib += size;
    }
  }
  return Math.round(kib / 1024);
}
const stats = (samples) => {
  if (!samples.length) return { n: 0 };
  const sorted = samples.toSorted((a, b) => a - b);
  const rank = (q) =>
    Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2));
  return {
    n: sorted.length,
    p50: rank(0.5),
    p95: rank(0.95),
    p99: rank(0.99),
    max: rank(1),
  };
};

const fast = [],
  dynamic = [],
  jobs = [],
  tree = [],
  node = [];
let missing = 0,
  invalid = 0;
async function exercise(session, number, ready) {
  const id = "job-" + number;
  const fallback = !burst && number % 8 === 2;
  const negative = !burst && number % 8 === 1;
  await session.open(origin + "/" + id, { snapshot: false });
  const read = async () =>
    (await session.extract({ selector: "main", full: true })).text;
  assert.equal(await read(), id);
  // The page's FormData receipt is independent of the SDK's verification.
  async function inspect(values, events) {
    const expected = JSON.stringify([id, ...values, events]);
    await session.click("Inspect", {
      role: "button",
      expect: expected,
      stableMs: 0,
    });
    assert.equal(await read(), expected);
  }
  for (let iteration = 0; iteration < repeats; iteration++) {
    const unique = iteration === 0 ? id : id + "-" + iteration;
    const first = "buyer-" + unique;
    const mail = negative ? "invalid" : unique + "@example.org";
    const memo = "Δ-" + unique;
    const fields = [
      { fieldName: "first", value: first },
      { fieldName: "mail", value: mail },
      { fieldName: "memo", value: memo },
    ];
    const command = {
      op: "fill_form",
      fast: true,
      stableMs: 0,
      groups: [{ fields }],
    };
    if (negative) {
      // A missing late field must fail before dispatch. A real invalid email
      // must stop writes before the textarea. Inspect verifies both event logs.
      await assert.rejects(
        session.request({
          ...command,
          groups: [
            { fields: [fields[0], { fieldName: "absent", value: "x" }] },
          ],
        }),
        { code: "FAILED" },
      );
      await inspect(["", "", ""], []);
      missing++;
      await assert.rejects(session.request(command), { code: "UNCONFIRMED" });
      invalid++;
    } else {
      if (fallback) {
        fields.push({ fieldName: "agree", kind: "checkbox", value: true });
        command.groups[0].until = ["accepted"];
        command.stableMs = 50;
      }
      if (burst) await ready(iteration);
      const t = performance.now();
      const reply = await session.request(command);
      (fallback ? dynamic : fast).push(performance.now() - t);
      assert.equal(reply.status, "verified");
      assert.equal(
        JSON.parse(reply.text).path,
        fallback ? "playwright" : batch ? "batch" : "cdp",
      );
      if (fallback)
        assert.equal(
          (await session.extract({ selector: "output", full: true })).text,
          "accepted",
        );
    }
    await inspect(
      [first, mail, negative ? "" : memo, ...(fallback ? ["on"] : [])],
      fields.slice(0, negative ? 2 : fields.length).map((f) => f.fieldName),
    );
  }
}
const start = performance.now();
try {
  for (let wave = 0; wave < waves; wave++) {
    // Burst exercises simultaneous dispatch on all pages. The default mixed
    // run overlaps form actions with navigation, validation and teardown.
    const gates = Array.from({ length: repeats }, () => {
      const gate = Promise.withResolvers();
      gate.promise.catch(() => {});
      return { ...gate, arrived: 0 };
    });
    function ready(iteration) {
      const gate = gates[iteration];
      if (++gate.arrived === capacity) gate.resolve();
      return gate.promise;
    }
    const pending = Array.from({ length: capacity }, async (_, i) => {
      const t = performance.now();
      try {
        await pool.use((session) =>
          exercise(session, wave * capacity + i, ready),
        );
      } catch (error) {
        for (const gate of gates) gate.reject(error);
        throw error;
      }
      jobs.push(performance.now() - t);
    });
    assert.equal(pool.active, capacity);
    await assert.rejects(pool.acquire(), { code: "BUSY" });
    const outcomes = await Promise.allSettled(pending);
    assert.equal(pool.active, 0);
    for (const outcome of outcomes)
      if (outcome.status === "rejected") throw outcome.reason;
    node.push(process.memoryUsage().rss / 1048576);
    if (wave % 10 === 0 || wave === waves - 1) {
      const rss = sampleTree();
      if (rss !== null) tree.push(rss);
    }
  }
} finally {
  await pool.close();
  server.close();
}
assert.equal(pool.active, 0);
await assert.rejects(pool.acquire(), { code: "CLOSED" });
assert.equal(jobs.length, waves * capacity);
assert.equal(jobs.length * repeats, fast.length + dynamic.length + invalid);
assert.equal(invalid, missing);
console.log(
  JSON.stringify({
    capacity,
    browserCount,
    mode: batch ? "batch" : "cdp",
    workload: burst ? "burst" : "mixed",
    waves,
    repeats,
    elapsedMs: Math.round(performance.now() - start),
    verifiedJobs: jobs.length,
    overflowRejected: waves,
    missingRejected: missing,
    invalidStopped: invalid,
    fastFormMs: stats(fast),
    dynamicFormMs: stats(dynamic),
    contextJobMs: stats(jobs),
    nodeRssMiB: stats(node),
    processTreeRssMiB: stats(tree),
  }),
);

// Opt-in for calibrated hosts. Keep the measurements even when a gate fails.
if (limit) {
  const p95 = fast.toSorted((a, b) => a - b)[Math.ceil(fast.length * 0.95) - 1];
  assert.ok(p95 < limit, "Form p95 must be below " + limit + " ms");
}
