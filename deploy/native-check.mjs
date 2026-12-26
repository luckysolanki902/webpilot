// Runs inside a sibling container sharing only the isolated worker's network.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { NativePool } from "webpilot-cli/native";

assert.notEqual(process.getuid(), 0);
assert.deepEqual(Object.keys(networkInterfaces()), ["lo"]);
assert.equal(process.env.TENANT, undefined);
assert.equal(existsSync("/run/secrets/webpilot-tenant"), false);
assert.equal(existsSync("/run/webpilot/connect.sock"), false);

const host = "127.0.0.1";
const workerPath = "/usr/local/bin/webpilot-engine";
async function run(proxy, task) {
  const pool = new NativePool({ workerPath, proxy, capacity: 1 });
  try {
    return await pool.run({ ...task, account: "fixture", timeoutMs: 12000 });
  } finally {
    await pool.close();
  }
}

// Requests must traverse the selected proxy, including loopback destinations.
// A direct connection would reach the origin, where it is counted and refused.
let direct = 0;
let proxied = 0;
const origin = createServer((_, response) => {
  direct++;
  response.writeHead(403).end();
});
origin.listen(0, host);
await once(origin, "listening");
const url = "http://" + host + ":" + origin.address().port + "/draft";
const proxy = createServer((request, response) => {
  if (request.url !== url) return response.writeHead(403).end();
  proxied++;
  response.writeHead(200, { "content-type": "text/html" });
  response.end('<main>Owner</main><form><input name="note"></form>');
});
proxy.on("connect", (_, socket) => socket.destroy());
proxy.listen(0, host);
await once(proxy, "listening");
try {
  const task = { url, selector: "main", expected: "Owner" };
  const page = await run("http://" + host + ":" + proxy.address().port, {
    ...task,
    fields: { note: "test" },
  });
  assert.equal(page.checked, 1);
  assert.equal(proxied, 1);
  const relay = "http://127.0.0.1:8788";
  await assert.rejects(run(relay, task), { code: "UNCONFIRMED" });
  await assert.rejects(run(relay, { ...task, url: "https://example.net/" }), {
    code: "UNCONFIRMED",
  });
  assert.equal(direct, 0);
  if (process.env.LIVE === "1") {
    const result = await run(relay, {
      url: "https://example.org/",
      selector: "title",
      expected: "Example Domain",
    });
    assert.equal(result.text, "Example Domain");
  }
} finally {
  for (const server of [proxy, origin]) {
    server.closeAllConnections();
    server.close();
  }
}
