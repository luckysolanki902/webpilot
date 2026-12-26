// One on-disk encrypted queue and ten independent cookie-only logins.
// No real identities. No external requests. Compare the same-origin draft path.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { tree, metrics, writeComparison } from "./sdk4.mjs";

const bounded = process.argv[2] === "--bounded";
const full = process.env.STORAGE === "full";
const waves = Number(process.env.WAVES ?? 8),
  width = Number(process.env.WIDTH ?? 3);
const file =
  process.env.RESULTS ??
  (full ? "bench/storage5-local.json" : "bench/cookies5-local.json");
const baseline = resolve(process.env.WEBPILOT40 || "../b5-baseline");
const now = () => performance.now();
const round = (n) => Math.round(n * 1000) / 1000;
const names = Array.from({ length: 10 }, (_, i) => "acct" + i);

async function fixture(native) {
  const base = native ? process.cwd() : baseline;
  const load = (s) => import(pathToFileURL(join(base, "dist", s + ".js")).href);
  const { JobStore } = await load("backend/store");
  const { NativePool, ProfilePool } = await load(
    native ? "native" : "backend/profiles",
  );
  const home = mkdtempSync(join(tmpdir(), "wp-cookies-"));
  const config = { path: join(home, "state.sqlite"), key: randomBytes(32) };
  const versions = new Map();
  const site = createServer((req, res) => {
    const seed = req.url.match(/^\/new\/(acct\d)$/)?.[1];
    const [user, revision] = (
      req.headers.cookie?.match(/^who=(acct\d\.\d+)$/)?.[1] ?? ""
    ).split(".");
    if (
      seed
        ? user || versions.has(seed)
        : req.url !== "/draft" ||
          !user ||
          versions.get(user) !== Number(revision)
    ) {
      res.writeHead(401);
      res.end("disconnected");
      return;
    }
    const subject = seed ?? user;
    const version = seed ? 0 : Number(revision) + 1;
    versions.set(subject, version);
    res.writeHead(200, {
      "content-type": "text/html",
      "cache-control": "no-store",
      "set-cookie":
        "who=" +
        subject +
        "." +
        version +
        "; Path=/; HttpOnly; SameSite=Strict",
    });
    if (full) {
      // Publish the marker only once the stored identity and revision are
      // validated independently by the fixture and all new state has committed.
      res.end(`<!doctype html><body><form><input name=first><input type=email name=email><textarea name=memo></textarea></form>
      <script>
        const user="${subject}", version=${version}, previous=user+"."+(version-1);
        const r=indexedDB.open("identity",2);
        r.onupgradeneeded=()=>r.result.createObjectStore("profiles");
        r.onsuccess=()=>{
          const db=r.result;
          const tx=db.transaction("profiles","readwrite");
          const store=tx.objectStore("profiles");
          const saved=store.get("active");
          saved.onsuccess=()=>{
            if(sessionStorage.length || (version===0 ? (saved.result!==undefined || localStorage.length) :
                (saved.result?.owner!==previous || localStorage.getItem("owner")!==previous))) return;
            const owner=user+"."+version;
            sessionStorage.setItem("transient","drop");
            localStorage.setItem("owner",owner);
            store.put({owner},"active");
            tx.oncomplete=()=>{
              db.close();
              document.body.insertAdjacentHTML("beforeend","<main>"+user+"</main>");
            };
          };
        };
      </script>`);
      return;
    }
    res.end(
      "<!doctype html><main>" +
        subject +
        "</main><form><input name=first><input type=email name=email><textarea name=memo></textarea></form>",
    );
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const origin = "http://127.0.0.1:" + site.address().port;
  const rows = [];
  async function run(first, end) {
    const store = new JobStore(config);
    const options = {
      capacity: width,
      sandbox: bounded,
      ...(native && full ? { compactForms: true } : {}),
    };
    const pool = native
      ? new NativePool(options)
      : new ProfilePool({ ...options, restoreConcurrency: width });
    try {
      for (let wave = first; wave < end; wave++) {
        const enroll = wave === 0;
        const start = now();
        for (const [idx] of names.entries()) {
          const account = names[(idx + wave * 3) % 10];
          store.enqueue({
            tenant: "demo",
            account,
            idempotencyKey: account + "." + wave,
            payload: { wave },
          });
        }
        let count = 0;
        async function lane() {
          for (;;) {
            const c = store.claim();
            if (!c) return;
            const begin = now();
            const url = origin + (enroll ? "/new/" + c.account : "/draft");
            const fields = {
              first: c.account,
              email: c.account + "@example.org",
              memo: "draft " + wave,
            };
            if (!enroll) {
              const cookie = c.state.cookies.find((c) => c.name === "who");
              assert.equal(cookie.value, c.account + "." + (wave - 1));
            }
            let wait;
            if (native) {
              const r = await pool.runClaim(
                store,
                c,
                {
                  url,
                  expected: c.account,
                  selector: "main",
                  stableMs: 0,
                  ...(enroll ? {} : { fields }),
                },
                { enroll, ...(full ? { storage: "full" } : {}) },
              );
              assert.equal(r.checked, enroll ? 0 : 3);
              wait = r.queueMs;
            } else {
              const r = await pool.run(
                {
                  origins: [origin],
                  indexedDB: full,
                  state: c.state,
                  verify: async (app) => {
                    await app.open(url, { snapshot: false });
                    if (full)
                      await app.engine.current
                        .locator("main")
                        .waitFor({ state: "attached" });
                    return (
                      (await app.extract({ selector: "main" })).text ===
                      c.account
                    );
                  },
                },
                async (app, ctx) => {
                  if (!enroll)
                    assert.equal(
                      (await app.fillNamed(fields, { stableMs: 0 })).status,
                      "verified",
                    );
                  assert(
                    await ctx.pages()[0].evaluate(
                      ({ url, account, fields }) =>
                        location.href === url &&
                        document.querySelectorAll("main").length === 1 &&
                        document.querySelector("main").innerText === account &&
                        Object.entries(fields).every(([name, v]) => {
                          const els = document.getElementsByName(name);
                          return (
                            els.length === 1 &&
                            els[0].value === v &&
                            els[0].validity.valid
                          );
                        }),
                      { url, account: c.account, fields: enroll ? {} : fields },
                    ),
                  );
                  return { checked: enroll ? 0 : 3, text: c.account };
                },
              );
              assert(store.complete(c, r.value, r.state));
              wait = r.timings.queueMs;
            }
            const finish = now();
            assert.equal(store.get("demo", c.id).status, "succeeded");
            count++;
            rows.push({
              wave,
              index: names.indexOf(c.account),
              elapsed: round(finish - start),
              queue: round(begin - start + wait),
              processing: round(finish - begin - wait),
            });
          }
        }
        await Promise.all(Array.from({ length: width }, lane));
        assert.equal(count, 10);
        assert.equal(versions.size, 10);
        for (const n of versions.values()) assert.equal(n, wave);
      }
    } finally {
      await pool.close();
      store.close();
    }
  }
  try {
    await run(0, 1);
    await run(1, waves + 1);
    return rows;
  } finally {
    site.close();
    rmSync(home, { recursive: true, force: true });
  }
}

function summarize({ runs, meta }) {
  assert.equal(meta.jobsPerWave, 10);
  assert(meta.waves >= 3);
  assert.deepEqual(
    runs.map((x) => x.native),
    [false, true, true, false],
  );
  for (const r of runs) {
    assert(r.peakMiB > 0 && r.rows.length === (meta.waves + 1) * 10);
    for (let i = 0; i <= meta.waves; i++) {
      const group = r.rows.filter((row) => row.wave === i);
      assert.deepEqual(
        group.map((x) => x.index).sort(),
        names.map((_, idx) => idx),
      );
      for (const x of group)
        assert(
          x.queue >= 0 &&
            x.processing > 0 &&
            Math.abs(x.elapsed - x.queue - x.processing) < 0.003,
        );
    }
  }
  return [false, true].map((native) => {
    const trials = runs.filter((t) => t.native === native);
    const warm = trials.flatMap((t) => t.rows.filter((x) => x.wave >= 2));
    const batches = trials.flatMap((t) =>
      Array.from({ length: meta.waves - 1 }, (_, i) =>
        t.rows.filter((x) => x.wave === i + 2).map((x) => x.elapsed),
      ),
    );
    const last = batches.map((b) => Math.max(...b));
    return {
      native,
      peakMiB: Math.max(...trials.map((t) => t.peakMiB)),
      first: metrics(batches.map((b) => Math.min(...b))),
      last: metrics(last),
      queue: metrics(warm.map((x) => x.queue)),
      processing: metrics(warm.map((x) => x.processing)),
      elapsed: metrics(warm.map((x) => x.elapsed)),
      jobsPerSec: round((warm.length * 1000) / last.reduce((a, b) => a + b, 0)),
    };
  });
}
if (process.argv[2] === "--check") {
  const j = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(j.meta.full ?? false, full);
  assert.deepEqual(j.summary, summarize(j));
  console.log("Cookie benchmark validated.");
} else if (process.argv[2] === "--fixture") {
  console.log(JSON.stringify(await fixture(process.argv[3] === "native")));
} else if (bounded) {
  // This is an additional Linux deployment check, independent of sampled RSS.
  // The kernel charges the whole container, including the fixture and SQLite.
  const read = (file) => readFileSync("/sys/fs/cgroup/" + file, "utf8").trim();
  const cap = 480 * 1024 * 1024;
  assert.equal(Number(read("memory.max")), cap);
  assert.equal(Number(read("memory.swap.max")), 0);
  assert(full && width === 2 && waves === 12);
  const rows = await fixture(true);
  assert.equal(rows.length, 130);
  const warm = rows.filter((r) => r.wave >= 2);
  const times = Array.from({ length: waves - 1 }, (_, i) =>
    warm.filter((r) => r.wave === i + 2).map((r) => r.elapsed),
  );
  const peak = Number(read("memory.peak"));
  assert(peak > 0 && peak < 500 * 1024 * 1024);
  assert.match(read("memory.events"), /^oom_kill 0$/m);
  console.log(
    JSON.stringify({
      jobs: rows.length,
      peakCgroupMiB: round(peak / 1024 / 1024),
      first: metrics(times.map((t) => Math.min(...t))),
      elapsed: metrics(warm.map((r) => r.elapsed)),
      queue: metrics(warm.map((r) => r.queue)),
      jobsPerSec: round(
        (warm.length * 1000) / times.reduce((n, t) => n + Math.max(...t), 0),
      ),
    }),
  );
} else {
  assert(Number.isInteger(waves) && waves >= 3 && waves <= 100);
  assert(Number.isInteger(width) && width >= 1 && width <= 10);
  assert.equal(
    JSON.parse(readFileSync(join(baseline, "package.json"), "utf8")).version,
    "4.0.0",
  );
  const j = {
    meta: {
      at: new Date().toISOString(),
      node: process.version,
      arch: process.arch,
      platform: process.platform,
      width,
      waves,
      jobsPerWave: 10,
      full,
      notes: full
        ? "Cookie, local storage and IndexedDB revision checks before three draft edits. Ten independent encrypted jobs, no sessionStorage persistence, same-origin local fixture. Chromium restarted after enrollment. Native uses compactForms."
        : "Matched synthetic, synchronous form. Cookie-only encrypted disk jobs, same-server account check, no submit, no IDB or model. First wave enrolls, second restarts. RSS includes both plus controller and Chromium.",
    },
    runs: [],
  };
  for (const native of [false, true, true, false]) {
    const pending = promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        "--fixture",
        native ? "native" : "baseline",
      ],
      { timeout: 180000 },
    );
    let running = true;
    let peakMiB = 0;
    const monitor = (async () => {
      while (running) {
        peakMiB = Math.max(peakMiB, await tree(pending.child.pid));
        await delay(100);
      }
    })();
    try {
      const { stdout } = await pending;
      j.runs.push({ native, peakMiB, rows: JSON.parse(stdout) });
    } finally {
      running = false;
      await monitor;
    }
  }
  j.summary = summarize(j);
  writeComparison(file, j);
  console.log(JSON.stringify(j.summary));
}
