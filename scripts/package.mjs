import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = read("package.json");
const lock = read("package-lock.json");
const server = read("server.json");
const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], {
    encoding: "utf8",
  }),
);
assert.equal(manifest.name, "webpilot-cli");
assert.equal(pack.name, manifest.name);
assert.equal(lock.packages[""].name, manifest.name);
for (const item of [pack, lock, lock.packages[""], server]) {
  assert.equal(item.version, manifest.version);
}
assert.equal(server.name, manifest.mcpName);
const npmPackage = server.packages.find((pkg) => pkg.registryType === "npm");
assert.equal(npmPackage.identifier, manifest.name);
assert.equal(npmPackage.version, manifest.version);
for (const hook of ["preinstall", "install", "postinstall", "prepare"]) {
  assert(
    !Object.hasOwn(manifest.scripts, hook),
    "Unexpected install hook: " + hook,
  );
}
for (const [name, pkg] of Object.entries(lock.packages)) {
  if (!name) continue;
  const source = new URL(pkg.resolved);
  assert.equal(source.origin, "https://registry.npmjs.org", name);
  assert(
    !source.username && !source.password && !source.search && !source.hash,
    name,
  );
  assert.match(pkg.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, name);
}
const files = pack.files.map((f) => f.path);
for (const file of files) {
  assert.match(
    file,
    /^(?:README\.md|LICENSE|package\.json|scripts\/build-native\.mjs|native\/(?:README\.md|Cargo\.(?:toml|lock)|src\/(?:(?:bin\/webpilot(?:-engine)?|lib|task|cdp)\.rs|(?:capture|check|focus|oracle|read|restore)\.js))|dist\/(?:index|test|sdk|playwright|native|tools|react|service|egress|setup|backend\/(?:index|scheduler|worker|capacity|store|profiles|view|api)|cli\/(?:parser|session)|core\/(?:commands|browser|controls|files|network|engine|view|fast|planner|live|stream)|mcp\/server)(?:\.d\.ts|\.js))$/,
  );
  // Report the location only. Assertion output must never echo a detected secret.
  const forbidden =
    /\/Users\/|\/home\/runner\/|BEGIN (?:[A-Z]+ )?PRIVATE KEY|(?:npm_|ghp_)[A-Za-z0-9]{30,}/;
  assert(
    !forbidden.test(readFileSync(file, "utf8")),
    "Unexpected sensitive content in " + file,
  );
}
assert.equal(files.length, 82);
assert.equal(new Set(files).size, files.length);
function checkExport(value) {
  if (typeof value === "string") {
    assert.ok(
      files.includes(value.replace(/^\.\//, "")),
      "Unpacked entry point: " + value,
    );
    return;
  }
  for (const child of Object.values(value)) checkExport(child);
}
for (const entry of [
  manifest.main,
  manifest.types,
  manifest.bin,
  manifest.exports,
])
  checkExport(entry);
assert.ok(
  readFileSync("dist/index.js", "utf8").startsWith("#!/usr/bin/env node"),
);
console.log("Verified npm package contents:", files);
