// Ten independent synthetic accounts on an in-process, loopback-only fixture.
// No network requests to third-party sites and no secrets or user data.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const benchmark =
    process.argv[2] === "--candidate" || process.argv[2] === "--legacy";
  const ProfilePool =
    process.argv[2] === "--legacy"
      ? await (await import("../bench/profile4.mjs")).legacyPool()
      : (await import("../dist/backend/profiles.js")).ProfilePool;

  await runAccountLoad({ benchmark, ProfilePool });
}

// Shared across versions to keep the DOM, state, assertions, and timing boundaries identical.
export async function runAccountLoad({
  benchmark,
  ProfilePool,
  prime = false,
  measurePreparation = false,
}) {
  const waves = Number(process.env.WAVES ?? 8);
  const restores = Number(process.env.RESTORES ?? 2);
  const accounts = Array.from({ length: 10 }, (_, i) => "user" + i);
  assert.ok(Number.isInteger(waves) && waves >= 2 && waves <= 1000);
  assert.ok(
    Number.isInteger(restores) && restores > 0 && restores <= accounts.length,
  );
  const revisions = new Map(accounts.map((key) => [key, 0]));
  const revoked = new Set();
  const server = createServer((req, res) => {
    const send = (code, text) => {
      res.writeHead(code, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end("<!doctype html><main>" + text + "</main>");
    };
    const cookie = (user, revision) =>
      res.setHeader(
        "Set-Cookie",
        "identity=" +
          user +
          "." +
          revision +
          "; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600",
      );
    const seed = req.url.match(/^\/issue\/(user[0-9])$/)?.[1];
    if (seed && !req.headers.cookie) {
      cookie(seed, 0);
      return send(200, seed);
    }
    const [user, version] = (
      req.headers.cookie?.match(/^identity=(user[0-9]\.\d+)$/)?.[1] ?? ""
    ).split(".");
    if (!user || revoked.has(user) || revisions.get(user) !== Number(version))
      return send(401, "signed-out");
    if (req.url === "/who") return send(200, user);
    if (req.url !== "/draft") return send(404, "unknown");
    revisions.set(user, Number(version) + 1);
    cookie(user, Number(version) + 1);
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(`<!doctype html><main>${user}</main><form><input name="first"><input type="email" name="email"><textarea name="memo"></textarea></form>
 <script>window.events=[];document.forms[0].oninput=e=>events.push(e.target.name)</script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const options = {
    capacity: accounts.length,
    restoreConcurrency: restores,
    timeout: 15000,
    sandbox: false,
  };
  const requests = { origins: [origin], indexedDB: true };
  const states = new Map();
  const startPool = () => new ProfilePool(options);
  let pool = startPool();

  // Executed in the test page. A signed-in cookie alone cannot satisfy this check.
  async function marker(seed) {
    const request = indexedDB.open("fixture", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("users");
    const db = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = db.transaction("users", seed ? "readwrite" : "readonly");
      const users = tx.objectStore("users");
      const record = seed ? users.put(seed, "owner") : users.get("owner");
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      if (seed) {
        localStorage.owner = seed;
        sessionStorage.transient = "discard";
      }
      return [
        document.querySelector("main").innerText,
        localStorage.owner,
        seed || record.result,
        sessionStorage.transient ?? null,
      ];
    } finally {
      db.close();
    }
  }
  async function checkOwner(app, ctx, user) {
    await app.open(origin + "/who", { snapshot: false });
    const [server, local, idb, temp] = await ctx.pages()[0].evaluate(marker);
    return server === user && local === user && idb === user && temp === null;
  }
  const block = async (user, state) => {
    let edits = 0;
    await assert.rejects(
      pool.run(
        { ...requests, state, verify: (s, c) => checkOwner(s, c, user) },
        () => {
          edits++;
        },
      ),
      { code: "UNCONFIRMED" },
    );
    assert.equal(edits, 0);
    assert.equal(pool.active, 0);
  };
  const now = () => performance.now();
  const rows = [],
    batches = [];
  const stats = (a) => {
    const s = a.toSorted((a, b) => a - b);
    const rank = (p) => Number(s[Math.ceil(p * s.length) - 1].toFixed(2));
    return {
      n: s.length,
      p50: Number(
        (
          (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) /
          2
        ).toFixed(2),
      ),
      p95: rank(0.95),
      p99: rank(0.99),
      max: rank(1),
    };
  };
  try {
    for (const user of accounts) {
      const result = await pool.run(
        {
          ...requests,
          verify: async (s, ctx) => {
            await s.open(origin + "/issue/" + user, { snapshot: false });
            return (await ctx.pages()[0].locator("main").innerText()) === user;
          },
        },
        async (_, ctx) => ctx.pages()[0].evaluate(marker, user),
      );
      assert.deepEqual(result.value, [user, user, user, "discard"]);
      states.set(user, structuredClone(result.state));
    }
    await pool.close();
    pool = startPool();
    const stale = states.get(accounts[0]);
    let edits = 0;
    for (let wave = 0; wave < waves; wave++) {
      if (!benchmark && wave === Math.floor(waves / 2)) {
        await pool.close();
        pool = startPool(); // No live contexts or browser process can carry state across this point.
      }
      const prepare = now();
      const primed = prime && wave > 0;
      if (primed) {
        await Promise.all(
          accounts.map((binding) =>
            pool.prime({
              ...requests,
              binding,
              state: states.get(binding),
            }),
          ),
        );
        assert.equal(pool.prepared, accounts.length);
      }
      const start = now();
      const primeMs = primed ? start - prepare : 0;
      const work = accounts.map(async (_, index) => {
        const user = accounts[(index + wave * 3) % accounts.length];
        const state = states.get(user);
        const fields = {
          first: user,
          email: user + "@example.org",
          memo: "draft " + wave,
        };
        const dispatchMs = now() - start;
        const result = await pool.run(
          {
            ...requests,
            ...(prime ? { binding: user } : {}),
            state,
            verify: (s, c) => checkOwner(s, c, user),
          },
          async (s, ctx) => {
            await s.open(origin + "/draft", { snapshot: false });
            const page = ctx.pages()[0];
            // Read the exact owner once on the fully loaded synchronous fixture.
            // Avoid a locator round trip unrelated to the SDK work under test.
            assert.equal(
              await page.evaluate(() => {
                const owners = document.querySelectorAll("main");
                return owners.length === 1 ? owners[0].innerText : null;
              }),
              user,
            );
            const reply = await s.fillNamed(fields, { stableMs: 0 });
            assert.equal(reply.status, "verified");
            assert.deepEqual(
              await page.evaluate(() => [
                Object.fromEntries(new FormData(document.forms[0])),
                window.events,
              ]),
              [fields, Object.keys(fields)],
            );
            edits++;
          },
        );
        const elapsedMs = now() - start;
        const { queueMs, totalMs } = result.timings;
        if (measurePreparation)
          assert.equal(result.timings.primed === true, primed);
        assert.ok(queueMs >= 0 && queueMs < totalMs && totalMs <= elapsedMs);
        assert.equal(
          result.state.cookies.find((c) => c.name === "identity")?.value,
          user + "." + (wave + 1),
        );
        states.set(user, structuredClone(result.state));
        rows.push({
          wave,
          index,
          ...result.timings,
          dispatchMs,
          processingMs: totalMs - queueMs,
          elapsedMs,
          ...(measurePreparation ? { inclusiveMs: elapsedMs + primeMs } : {}),
        });
        return elapsedMs;
      });
      assert.equal(pool.active, accounts.length);
      await assert.rejects(
        pool.run({ ...requests, verify: () => true }, async () => {}),
        { code: "BUSY" },
      );
      const done = await Promise.all(work);
      assert.equal(pool.active, 0);
      assert.equal(edits, (wave + 1) * accounts.length);
      if (prime) assert.equal(pool.prepared, 0);
      const firstMs = Math.min(...done),
        lastMs = Math.max(...done);
      batches.push({
        firstMs,
        lastMs,
        ...(measurePreparation
          ? {
              primeMs,
              firstInclusiveMs: firstMs + primeMs,
              lastInclusiveMs: lastMs + primeMs,
            }
          : {}),
      });
    }
    await block(accounts[0], states.get(accounts[1]));
    await block(accounts[0], undefined);
    await block(accounts[0], stale);
    revoked.add(accounts[1]);
    await block(accounts[1], states.get(accounts[1]));
    for (const n of revisions.values()) assert.equal(n, waves);
    assert.equal(edits, waves * accounts.length);
    const summarize = (records, keys) =>
      Object.fromEntries(keys.map((k) => [k, stats(records.map((r) => r[k]))]));
    if (benchmark)
      console.log(
        JSON.stringify(
          {
            rows,
            batches,
            restores,
            verified: edits,
            rejectedIdentities: 4,
            overloads: waves,
          },
          (key, value) =>
            typeof value === "number" ? Number(value.toFixed(3)) : value,
        ),
      );
    else
      console.log(
        JSON.stringify(
          {
            node: process.version,
            accounts: accounts.length,
            waves,
            restores,
            verified: edits,
            fields: 3 * edits,
            overloads: waves,
            rejectedIdentities: 4,
            rebuilds: rows.reduce((n, r) => n + r.rebuilds, 0),
            ...summarize(rows, [
              "queueMs",
              "processingMs",
              "elapsedMs",
              "restoreMs",
              "verifyMs",
              "workMs",
              "saveMs",
              "closeMs",
            ]),
            ...summarize(batches, [
              "firstMs",
              "lastMs",
              ...(measurePreparation
                ? ["primeMs", "firstInclusiveMs", "lastInclusiveMs"]
                : []),
            ]),
          },
          null,
          2,
        ),
      );
  } finally {
    await pool.close();
    server.close();
  }
}
