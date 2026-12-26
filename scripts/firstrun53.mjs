// Install the packed npm artifact globally into a temporary prefix, then use
// it with an empty browser cache. Downloads the pinned Chromium from
// Playwright's public host. The normal npm prefix and cache are not used.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "wp-first-"));
const cache = join(root, "browsers");
const prefix = join(root, "prefix");
mkdirSync(cache);
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !/^(?:WP_CHROMIUM|WEBPILOT_|PLAYWRIGHT_|npm_config_)/i.test(k),
  ),
);
env.PLAYWRIGHT_BROWSERS_PATH = cache;
const npm = (...args) =>
  execFileSync("npm", args, { env, encoding: "utf8", stdio: "pipe" });
let visits = 0;
const server = createServer((_, res) => {
  visits++;
  res.setHeader("content-type", "text/html");
  res.end("<title>First</title><h1>Ready</h1>");
});
async function run(bin, input) {
  const child = spawn(join(prefix, "bin", bin), ["--pipe"], {
    env,
    timeout: 300000,
  });
  const out = { stdout: "", stderr: "" };
  for (const k of ["stdout", "stderr"])
    child[k].setEncoding("utf8").on("data", (s) => (out[k] += s));
  child.stdin.end(input);
  [out.status] = await once(child, "close");
  return out;
}
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const [pack] = JSON.parse(
    npm("pack", "--json", "--ignore-scripts", "--pack-destination", root),
  );
  npm(
    "install",
    "--global",
    "--prefix",
    prefix,
    "--no-audit",
    "--no-fund",
    join(root, pack.filename),
  );
  assert.deepEqual(readdirSync(cache), [], "npm install must not add browsers");
  const report = { version: pack.version, platform: process.platform };
  const url = "http://127.0.0.1:" + server.address().port + "/";
  for (const [name, bin] of [
    ["first", "wpilot"],
    ["warm", "webpilot"],
  ]) {
    const start = performance.now();
    const r = await run(bin, "goto " + url + "\nextract --selector h1\n");
    report[name + "Ms"] = Math.round(performance.now() - start);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Ready/);
    assert.doesNotMatch(r.stdout, /Webpilot:|install/);
    assert.equal(/installing chromium/.test(r.stderr), name === "first");
  }
  assert.equal(visits, 2, "Each navigation must reach the page once");
  report.builds = readdirSync(cache).filter((n) => !n.startsWith("."));
  console.log(JSON.stringify(report, null, 2));
} finally {
  server.close();
  rmSync(root, { recursive: true, force: true });
}
