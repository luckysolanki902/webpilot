import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { NativePool } from "webpilot-cli/native";
import { JobStore } from "webpilot-cli/backend";

async function listen(site) {
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  return "http://127.0.0.1:" + site.address().port;
}
const opts = {
  compactForms: true,
  sandbox: process.env.WP_NATIVE_TEST_NO_SANDBOX !== "1",
};
test("a configured relay handles loopback too and a lost relay cannot reach the destination", async () => {
  let direct = 0;
  const target = createServer((req, res) => {
    direct++;
    res.end("<main>direct</main>");
  });
  const relay = createServer((req, res) =>
    res
      .writeHead(200, { "content-type": "text/html" })
      .end("<main>relayed</main>"),
  );
  const url = await listen(target);
  const proxy = await listen(relay);
  const pool = new NativePool({ ...opts, proxy });
  const task = { account: "local", url, selector: "main" };
  try {
    assert.equal((await pool.run(task)).text, "relayed");
    relay.closeAllConnections();
    await new Promise((r) => relay.close(r));
    await assert.rejects(pool.run(task));
    assert.equal(direct, 0);
  } finally {
    await pool.close();
    target.close();
    relay.close();
  }
});
test("profile snapshots preserve JSON IndexedDB indices and local storage across pool replacement", async () => {
  const hits = [];
  const site = createServer((req, res) => {
    hits.push(req.url);
    res.setHeader("content-type", "text/html");
    if (req.url === "/seed")
      res.setHeader(
        "set-cookie",
        "who=once; SameSite=Strict; HttpOnly; Path=/",
      );
    res.end(`<!doctype html><input name="draft"><script>
    const seed=location.pathname==="/seed";
    const request=indexedDB.open("user",3);
    request.onupgradeneeded=()=>{
      const db=request.result;
      const store=db.createObjectStore("drafts",{keyPath:"key"});
      store.createIndex("byOwner","owner",{unique:true});
      store.put({key:1,owner:"private-user",value:["hi",42]});
      if(seed){localStorage.setItem("id","storage-secret"); sessionStorage.setItem("discard","yes");}
    };
    request.onsuccess=()=>{
      const db=request.result;
      const r=db.transaction("drafts").objectStore("drafts").index("byOwner").get("private-user");
      r.onsuccess=()=>{
        if(location.pathname==="/unsupported") db.transaction("drafts","readwrite").objectStore("drafts").put({key:2,owner:"bad",when:new Date()});
        const ok=localStorage.getItem("id")==="storage-secret" && r.result?.value[1]===42 && (seed || (!sessionStorage.length && ${JSON.stringify(req.headers.cookie === "who=once")}));
        document.body.insertAdjacentHTML("beforeend","<main>"+(ok?"owner":"unknown")+"</main>");
      }
    };
    </script>`);
  });
  const origin = await listen(site);
  const store = new JobStore({ path: ":memory:", key: randomBytes(32) });
  let pool = new NativePool(opts);
  let i = 0;
  const run = (path, storage = "full") => {
    store.enqueue({
      tenant: "tenant",
      account: "owner",
      payload: {},
      idempotencyKey: String(++i),
    });
    return pool.runClaim(
      store,
      store.claim(),
      {
        url: origin + path,
        expected: "owner",
        selector: "main",
        ...(path === "/draft" ? { fields: { draft: "ok" } } : {}),
      },
      { enroll: path === "/seed", storage },
    );
  };
  try {
    const receipt = await run("/seed");
    assert(!JSON.stringify(receipt).includes("storage"));
    await pool.close();
    pool = new NativePool(opts);
    await assert.rejects(run("/mismatch", null), { code: "INVALID" });
    assert.equal((await run("/draft")).checked, 1);
    assert.equal((await run("/draft")).checked, 1);
    await assert.rejects(run("/unsupported"), { code: "UNCONFIRMED" });
    assert.deepEqual(
      hits.filter((x) => x !== "/favicon.ico"),
      ["/seed", "/draft", "/draft", "/unsupported"],
    );
  } finally {
    await pool.close();
    store.close();
    site.close();
  }
});
