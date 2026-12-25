import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], {
    encoding: "utf8",
  }),
);
const files = pack.files.map((f) => f.path);
for (const file of files) {
  assert.match(
    file,
    /^(?:README\.md|LICENSE|package\.json|dist\/(?:index|cli\/(?:parser|session)|core\/(?:commands|engine|view|planner|live|stream)|mcp\/server)\.js)$/,
  );
  if (file.endsWith(".js"))
    assert.doesNotMatch(
      readFileSync(file, "utf8"),
      /\/Users\/|\/home\/runner\/|BEGIN PRIVATE KEY/,
    );
}
assert.equal(files.length, 13);
assert.ok(
  readFileSync("dist/index.js", "utf8").startsWith("#!/usr/bin/env node"),
);
console.log("Verified npm package contents:", files);
