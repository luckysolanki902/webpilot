import { test, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { NativePool } from "webpilot-cli/native";
import { JobStore } from "webpilot-cli/backend";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Engine } from "../../dist/core/engine.js";
import { addNativeReader, tools } from "../../dist/mcp/server.js";

let site, base, pool;
const hits = new Map();
const options = {
  capacity: 3,
  sandbox: process.env.WP_NATIVE_TEST_NO_SANDBOX !== "1",
};
before(async () => {
  site = createServer(async (req, res) => {
    const path = req.url.slice(1);
    hits.set(path, (hits.get(path) || 0) + 1);
    if (path === "slow") await wait(250);
    if (path === "redirect") {
      res.writeHead(302, { Location: "/read" });
      return res.end();
    }
    if (path === "cookie")
      res.setHeader(
        "set-cookie",
        "id=secret-receipt; Path=/; HttpOnly; SameSite=Strict",
      );
    const name =
      path === "cookie" || req.headers.cookie === "id=secret-receipt"
        ? "reader"
        : "guest";
    const script =
      {
        rebind: 'a.oninput=()=>a.form.dataset.rowKey="different"',
        move: 'a.oninput=()=>document.querySelector("p").appendChild(a.form)',
        replace: "a.oninput=()=>a.replaceWith(a.cloneNode(true))",
        reset: 'a.oninput=()=>setTimeout(()=>a.value="",25)',
        focus: "a.onfocus=()=>b.focus()",
        cancel: "a.onbeforeinput=e=>e.preventDefault()",
        navigation: 'a.oninput=()=>location.assign("/moved")',
        invalid: 'a.oninput=()=>a.setAttribute("aria-invalid","true")',
      }[path] ?? "";
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(
      "<!doctype html><h1>" +
        name +
        "</h1><p>two</p><p>matches</p><main>中文 🪷 " +
        "Z".repeat(45) +
        '</main><form><input id="a" name="a"><textarea id="b" name="b"></textarea><input type="password" name="password"><input hidden name="hide"><input disabled name="disabled"><input name="dupe"><input name="dupe"></form><script>' +
        script +
        "</script>",
    );
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  base = "http://127.0.0.1:" + site.address().port + "/";
  pool = new NativePool(options);
});
after(async () => {
  await pool?.close();
  site?.closeAllConnections();
  site?.close();
});
const task = (path = "read", account = "actor") => ({
  url: base + path,
  account,
  selector: "h1",
  expected: "guest",
  timeoutMs: 5000,
});
test("checked Unicode input, exact read and bounded UTF-8 clipping", async () => {
  const result = await pool.run({
    ...task(),
    fields: { a: "script() 你好", b: 'draft "🪷"' },
  });
  assert.equal(result.checked, 2);
  assert.equal(result.text, "guest");
  assert(!JSON.stringify(result).includes("你好"));
  assert(result.fillMs >= 99);
  const short = await pool.run({
    ...task(),
    selector: "main",
    expected: undefined,
    maxBytes: 16,
  });
  assert(short.truncated);
  assert(Buffer.byteLength(short.text) <= 16);
  assert(!short.text.includes("�"));
});
test("reject unsupported requests before network or edit", async () => {
  const old = hits.get("invalid-input");
  for (const v of [
    { fields: { a: "x" }, expected: undefined },
    { account: "" },
    { timeoutMs: 0 },
    { maxBytes: 1 },
    { url: "file:///private" },
    { url: "https://user:pass@example.org/" },
    { url: "data:,x" },
    { selector: " " },
    { fields: { a: 3 } },
    { fields: { b: "x".repeat(8200) } },
  ])
    await assert.rejects(pool.run({ ...task("invalid-input"), ...v }), {
      code: "INVALID",
    });
  assert.equal(hits.get("invalid-input"), old);
});
for (const path of [
  "rebind",
  "move",
  "replace",
  "reset",
  "focus",
  "invalid",
  "cancel",
  "navigation",
  "redirect",
]) {
  test("refuses to confirm " + path, async () => {
    await assert.rejects(pool.run({ ...task(path), fields: { a: "draft" } }), {
      code: "UNCONFIRMED",
    });
    assert.equal(hits.get(path), 1);
  });
}
test("ambiguous, missing or disallowed targets never report success", async () => {
  for (const change of [
    { selector: "p" },
    { selector: "aside" },
    { expected: "wrong" },
    ...["hide", "disabled", "password", "dupe", "absent"].map((k) => ({
      fields: { [k]: "value" },
    })),
  ])
    await assert.rejects(pool.run({ ...task(), ...change }), {
      code: "UNCONFIRMED",
    });
});
test("session state belongs to its encrypted claim and survives browser restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wp5-state-"));
  const config = { path: join(dir, "state.sqlite"), key: randomBytes(32) };
  let store = new JobStore(config);
  const claim = (k, a = "one") => {
    store.enqueue({
      account: a,
      tenant: "test",
      payload: {},
      idempotencyKey: k,
    });
    return store.claim();
  };
  const p = new NativePool(options);
  try {
    const c = claim("1");
    const result = await p.runClaim(
      store,
      c,
      { ...task("cookie"), expected: "reader" },
      { enroll: true },
    );
    assert(!JSON.stringify(result).includes("secret-receipt"));
    assert(!JSON.stringify(store.get("test", c.id)).includes("secret-receipt"));
    await p.close();
    store.close();
    assert(!readFileSync(config.path).includes("secret-receipt"));
    store = new JobStore(config);
    const resumed = await pool.runClaim(store, claim("2"), {
      ...task(),
      expected: "reader",
      fields: { a: "saved draft" },
    });
    assert.equal(resumed.checked, 1);
    await assert.rejects(
      pool.runClaim(store, claim("3", "two"), {
        ...task(),
        expected: "reader",
      }),
      { code: "UNCONFIRMED" },
    );
    await assert.rejects(
      pool.runClaim(store, claim("4"), {
        ...task(),
        url: "https://example.invalid/",
      }),
      { code: "INVALID" },
    );
    await assert.rejects(pool.runClaim(store, claim("5"), task()), {
      code: "UNCONFIRMED",
    });
    store.revoke("test", "one");
    await assert.rejects(pool.runClaim(store, claim("6"), task()), {
      code: "UNCONFIRMED",
    });
    assert.equal((await pool.run(task())).text, "guest");
  } finally {
    store.close();
    await p.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("cancellation, deadline and lease exclusivity survive contention", async () => {
  const slow = pool.run(task("slow"));
  const controller = new AbortController();
  const cancelled = pool.run(task("skipped"), controller.signal);
  controller.abort();
  const expires = pool.run({ ...task("expired"), timeoutMs: 15 });
  await Promise.all([
    assert.rejects(cancelled, { code: "CANCELLED" }),
    assert.rejects(expires, { code: "TIMEOUT" }),
    slow,
    pool.run(task("parallel", "other")),
  ]);
  assert(!hits.has("skipped") && !hits.has("expired"));
  await assert.rejects(pool.run({ ...task("slow", "slow"), timeoutMs: 15 }), {
    code: "TIMEOUT",
  });
  assert.equal((await pool.run(task())).text, "guest");
});
test("bounded queue rejects overload and shutdown settles all calls", async () => {
  const p = new NativePool({ ...options, capacity: 1 });
  const many = Array.from({ length: 128 }, () =>
    p.run(task("slow", "one")).then(
      () => "ok",
      (err) => err.code,
    ),
  );
  await assert.rejects(p.run(task()), { code: "BUSY" });
  await p.close();
  await p.close();
  assert((await Promise.all(many)).every((c) => c === "UNCONFIRMED"));
  assert.equal(p.active, 0);
  await assert.rejects(p.run(task()), { code: "CLOSED" });
});
test("MCP compatibility adds actions and native read opt-in", async () => {
  for (const compact of [true, false]) {
    const server = tools(new Engine(), compact);
    if (compact) addNativeReader(server, pool);
    const client = new Client({ name: "fixture", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.equal(names.includes("native_read"), compact);
      if (!compact) {
        for (const op of [
          "web_navigate",
          "web_fill_form",
          "web_upload",
          "web_network",
          "web_pointer",
          "web_run",
        ])
          assert.ok(names.includes(op));
        assert.equal(names.includes("web_eval"), false);
        continue;
      }
      assert.deepEqual(names.slice(0, 2), ["web_step", "web_help"]);
      const call = (args) =>
        client.callTool({
          name: "native_read",
          arguments: { url: base, selector: "h1", ...args },
        });
      assert.equal(JSON.parse((await call({})).content[0].text).text, "guest");
      assert((await call({ expected: "wrong" })).isError);
      assert((await call({ fields: { a: "no" } })).isError);
    } finally {
      await client.close();
      await server.close();
    }
  }
});

test("corrupt Unicode does not retire another job's browser", async () => {
  const good = pool.run(task());
  await assert.rejects(pool.run({ ...task(), fields: { a: "\ud800" } }), {
    code: "INVALID",
  });
  await assert.rejects(pool.run({ ...task(), selector: "\ud800" }), {
    code: "INVALID",
  });
  assert.equal((await good).text, "guest");
});
test("a revoked queued lease never opens the URL and stale copies cannot submit again", async () => {
  const store = new JobStore({ path: ":memory:", key: randomBytes(32) });
  const p = new NativePool({ ...options, capacity: 1 });
  try {
    store.enqueue({
      tenant: "t",
      account: "owner",
      payload: {},
      idempotencyKey: "once",
    });
    const c = store.claim();
    const first = p.run(task("slow"));
    const next = p.runClaim(store, c, task("revoked"), { enroll: true });
    await assert.rejects(
      p.runClaim(store, { ...c }, task("revoked"), { enroll: true }),
      { code: "CANCELLED" },
    );
    store.revoke("t", "owner");
    await Promise.all([first, assert.rejects(next, { code: "CANCELLED" })]);
    assert(!hits.has("revoked"));
  } finally {
    await p.close();
    store.close();
  }
});

test("unconfirmed draft after input is fenced and cannot replay on lease expiry", async () => {
  const store = new JobStore({ path: ":memory:", key: randomBytes(32) });
  const take = (key) => {
    store.enqueue({
      tenant: "demo",
      account: "writer",
      payload: {},
      idempotencyKey: key,
    });
    return store.claim();
  };
  try {
    await pool.runClaim(
      store,
      take("login"),
      { ...task("cookie"), expected: "reader" },
      { enroll: true },
    );
    const edit = take("edit");
    await assert.rejects(
      pool.runClaim(store, edit, {
        ...task("reset"),
        expected: "reader",
        fields: { a: "draft" },
      }),
      { code: "UNCONFIRMED" },
    );
    assert.equal(store.get("demo", edit.id).status, "outcome_unknown");
    assert.equal(store.claim(), undefined);
    assert.equal(take("after"), undefined);
    assert.equal(store.resolve("demo", edit.id), true);
    const next = store.claim();
    assert.notEqual(next.id, edit.id);
    assert.equal(next.state, undefined);
  } finally {
    store.close();
  }
});
