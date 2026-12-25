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
    /^(?:README\.md|LICENSE|package\.json|dist\/(?:index|sdk|tools|react|service|egress|setup|cli\/(?:parser|session)|core\/(?:commands|engine|view|fast|planner|live|stream)|mcp\/server)(?:\.d\.ts|\.js))$/,
  );
  if (file.endsWith(".js"))
    assert.doesNotMatch(
      readFileSync(file, "utf8"),
      /\/Users\/|\/home\/runner\/|BEGIN PRIVATE KEY/,
    );
}
assert.equal(files.length, 37);
assert.ok(
  readFileSync("dist/index.js", "utf8").startsWith("#!/usr/bin/env node"),
);
console.log("Verified npm package contents:", files);
