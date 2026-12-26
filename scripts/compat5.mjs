// Exercise the pinned public 4.0 entry points and MCP discovery without navigation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

assert(process.env.WEBPILOT40, "Point WEBPILOT40 at a built 4.0 checkout");
const base = resolve(process.env.WEBPILOT40);
const candidate = process.cwd();
const manifest = (dir) =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const load = (dir, file) => import(pathToFileURL(join(dir, file)).href);
const old = manifest(base);
const current = manifest(candidate);
assert.equal(old.version, "4.0.0");
assert.match(current.version, /^5\.(?:0|2|3|4)\./);
assert.deepEqual(current.bin, old.bin);
for (const [name, entry] of Object.entries(old.exports)) {
  assert.deepEqual(current.exports[name], entry);
  if (typeof entry === "string") continue;
  const before = await load(base, entry.import);
  const after = await load(candidate, entry.import);
  for (const [key, v] of Object.entries(before)) {
    assert.equal(typeof after[key], typeof v, key);
    if (typeof v !== "function" || !v.prototype) continue;
    for (const method of Object.getOwnPropertyNames(v.prototype)) {
      assert(Object.hasOwn(after[key].prototype, method), key + "." + method);
    }
  }
}
const client = "python/webpilot/__init__.py";
assert.deepEqual(
  readFileSync(join(base, client)),
  readFileSync(join(candidate, client)),
);

async function discover(root, compact) {
  const { tools } = await load(root, "dist/mcp/server.js");
  const { Engine } = await load(root, "dist/core/engine.js");
  const engine = new Engine();
  const server = tools(engine, compact);
  const peer = new Client({ name: "webpilot-compat", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await peer.connect(a);
    return (await peer.listTools()).tools;
  } finally {
    await peer.close();
    await server.close();
    await engine.close();
  }
}
for (const compact of [false, true]) {
  const before = await discover(base, compact);
  const after = await discover(candidate, compact);
  for (const original of before) {
    const current = structuredClone(
      after.find((t) => t.name === original.name),
    );
    assert.ok(current, original.name);
    if (compact) {
      const ops = current.inputSchema.properties.op;
      for (const name of original.inputSchema.properties.op.enum)
        assert(ops.enum.includes(name));
      ops.enum = original.inputSchema.properties.op.enum;
    }
    assert.deepEqual(current, original);
  }
  console.log(
    "Preserved",
    before.length,
    "MCP tools with 4.0 including schemas",
  );
}
console.log(
  "4.0 Node exports, methods, bin aliases and Python client preserved",
);
