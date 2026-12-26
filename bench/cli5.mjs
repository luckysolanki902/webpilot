// Measure the full launch cost of independent CLI invocations. Keep the page
// and session server fixed within each pair, then repeat on the other server.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { promisify } from "node:util";
const exec = promisify(execFile);
const bin = resolve(
  process.env.WEBPILOT_CLI || "native/target/release/webpilot",
);
const file = process.env.RESULTS || "bench/cli5-local.json";
const baseline = resolve(
  process.env.WEBPILOT40 || "../b5-baseline",
  "dist/index.js",
);
const op = "extract";
const expected = "Webpilot timing check";
const pairs = 80;
const round = (n) => Math.round(n * 1000) / 1000;
const clients = ["node4", "rust5"];

function summary(rows) {
  return Object.fromEntries(
    clients.map((client) => {
      const sorted = rows
        .filter((r) => r.client === client)
        .map((r) => r.ms)
        .sort((a, b) => a - b);
      const mid = sorted.length / 2;
      return [
        client,
        {
          n: sorted.length,
          p50: round((sorted[mid - 1] + sorted[mid]) / 2),
          p95: sorted[Math.ceil(0.95 * sorted.length) - 1],
        },
      ];
    }),
  );
}

function check(report) {
  assert.equal(report.meta.operation, op);
  assert.equal(report.meta.baseline, "4.0.0");
  assert.match(report.meta.candidate, /^5\.(?:0|2|3|4)\./);
  assert.deepEqual(
    report.trials.map((t) => t.server),
    ["node4", "node5"],
  );
  for (const t of report.trials) {
    assert.equal(t.rows.length, 2 * pairs);
    for (const [i, r] of t.rows.entries()) {
      const pair = Math.floor(i / 2);
      assert.equal(r.pair, pair);
      assert.equal(r.client, clients[(i + pair) % 2]);
      assert.ok(Number.isFinite(r.ms) && r.ms > 0);
      assert.equal(r.verified, true);
    }
    assert.deepEqual(t.summary, summary(t.rows));
  }
}

// Compare native serialization with the production JS parser. Echo the command
// over a private local socket without executing any of these example actions.
async function parity() {
  const { createServer } = await import("node:net");
  const { socket } = await import("../dist/cli/session.js");
  const { parse } = await import("../dist/cli/parser.js");
  const name = "parity" + randomUUID().slice(0, 8);
  const server = createServer({ allowHalfOpen: true }, (conn) => {
    conn.setEncoding("utf8");
    let text = "";
    conn.on("data", (chunk) => {
      text += chunk;
    });
    conn.on("end", () => conn.end(JSON.stringify({ status: "ok", text })));
  });
  server.listen(socket(name));
  await once(server, "listening");
  try {
    for (const args of [
      [],
      ["open", "https://example.org/", "--budget", "16"],
      ["show", "--focus", "Receipt", "--diff"],
      ["find", "Draft", "--rank"],
      [
        "c",
        "Save",
        "--role",
        "button",
        "--expect",
        "Saved",
        "--stable-ms",
        "100",
      ],
      ["check", "[2]"],
      ["hover", "@1"],
      ["t", "@3", ""],
      ["fill", "Name", "Müller"],
      ["select", "5", "East"],
      ["press", "Escape"],
      ["wait", "Done"],
      ["scroll", "down", "5"],
      ["newtab"],
      ["tab", "[0]"],
      ["closetab"],
      ["extract", "value", "--forms", "--selector", "#panel", "--full"],
      ["extract", "--links", "--limit", "10"],
      ["history"],
      ["stats"],
      ["cancel"],
      ["close"],
    ]) {
      const result = await exec(bin, ["--session", name, "--agent", ...args], {
        timeout: 8000,
        env: { ...process.env, PATH: "/nonexistent" },
      });
      assert.deepEqual(JSON.parse(JSON.parse(result.stdout).text), parse(args));
    }
  } finally {
    server.close();
  }
}

async function run(server, url, smoke) {
  const name = "c5" + randomUUID().slice(0, 10);
  const common = ["--agent", "--session", name];
  const invoke = async (client, args, options = {}) => {
    const native = client === "rust5";
    const p = await exec(
      native ? bin : process.execPath,
      native ? args : [baseline, ...args],
      { timeout: 20000, ...options },
    );
    return p.stdout;
  };
  const owner = server === "node4" ? "node4" : "rust5";
  try {
    const open = JSON.parse(await invoke(owner, [...common, "open", url]));
    assert.equal(open.status, "ok");
    if (smoke) {
      // No Node on PATH after session startup. This detects an unintended
      // fallback to the JS parser, even if the response is otherwise identical.
      const strict = { env: { ...process.env, PATH: "/nonexistent" } };
      const text = await invoke(
        "rust5",
        ["--session", name, op, "--selector", "main", "--text"],
        strict,
      );
      assert.equal(text, expected + "\n");
      assert.equal(
        JSON.parse(await invoke("rust5", [...common, op], strict)).text,
        expected,
      );
      assert.equal(
        JSON.parse(await invoke("rust5", [...common, "stats"], strict)).status,
        "ok",
      );
      assert.match(await invoke("rust5", ["--help"]), /--session/);
      return;
    }
    const rows = [];
    for (let pair = -4; pair < pairs; pair++) {
      for (const client of pair % 2 ? [...clients].reverse() : clients) {
        const start = performance.now();
        const result = JSON.parse(await invoke(client, [...common, op]));
        const ms = round(performance.now() - start);
        assert.equal(result.status, "ok");
        assert.equal(result.text, expected);
        if (pair >= 0) rows.push({ pair, client, ms, verified: true });
      }
    }
    return { server, summary: summary(rows), rows };
  } finally {
    await invoke(owner, [...common, "close"]).catch(() => {});
  }
}

async function main() {
  const arg = process.argv[2];
  if (arg === "--check") {
    check(JSON.parse(readFileSync(file, "utf8")));
    console.log("Verified CLI timing report.");
    return;
  }
  assert.ok(!arg || arg === "--smoke", "Expected --check or --smoke");
  const smoke = arg === "--smoke";
  const candidate = (await exec(bin, ["--version"])).stdout.trim();
  assert.match(candidate, /^5\.(?:0|2|3|4)\./);
  const legacy = smoke
    ? null
    : (await exec(process.execPath, [baseline, "--version"])).stdout.trim();
  if (!smoke) assert.equal(legacy, "4.0.0");
  const site = createServer((req, res) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end("<main>" + expected + "</main>");
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const url = "http://127.0.0.1:" + site.address().port + "/";
  try {
    if (smoke) {
      await parity();
      await run("node5", url, true);
      console.log("Verified native CLI, fallback, session and Chromium.");
      return;
    }
    const meta = {
      at: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      baseline: legacy,
      candidate,
      operation: op,
      notes:
        "Local static page. One fresh process per command. Alternate which client runs first. Four unmeasured warm-up pairs per server. Time from invocation through validated JSON parsing, excluding opening and closing the session.",
    };
    const report = {
      meta,
      trials: [await run("node4", url, false), await run("node5", url, false)],
    };
    check(report);
    writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
    for (const { server, summary } of report.trials)
      console.log(server, summary);
  } finally {
    site.close();
  }
}
await main();
