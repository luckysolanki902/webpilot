// Verify the published measurements, including the missed targets. The live
// release decision remains a separate command with its own strict exit code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkAgentForms } from "./agent54.mjs";

const dir = fileURLToPath(new URL("./", import.meta.url));
const read = (label) => readFileSync(dir + "sdk54-" + label + ".json");
const run = JSON.parse(read("run"));
assert.equal(run.head, "defdbc12a40afdf13fbe4ca5ad82a048af81e6da");
assert.deepEqual(run.failures, []);
for (const name of [
  "first",
  "default",
  "libraries",
  "agent",
  "public",
  "actions",
  "repeat",
  "local",
  "cold",
  "phases",
]) {
  assert.equal(
    createHash("sha256").update(read(name)).digest("hex"),
    run.digests[name],
    "Changed benchmark data for " + name,
  );
}
const agent = JSON.parse(read("agent"));
checkAgentForms(agent);
assert.equal(agent.clients[0].version, "5.4.0");
const expected = JSON.parse(read("gate"));
assert.equal(expected.candidate, "5.4.0");
assert.equal(expected.pass, false);
assert.equal(expected.total, 283);
assert.equal(expected.failed, 173);
const result = spawnSync(process.execPath, [dir + "gate54.mjs"], {
  encoding: "utf8",
  env: { ...process.env, WP_REPORT_DIR: dir },
  stdio: ["ignore", "pipe", "inherit"],
});
if (result.error) throw result.error;
assert.equal(result.status, 1, "The recorded performance decision changed");
assert.deepEqual(JSON.parse(result.stdout), expected);
console.log(
  "Verified raw results. The measured candidate missed 173 of 283 performance checks.",
);
