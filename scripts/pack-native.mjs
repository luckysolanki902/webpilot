// Stage a private, platform-specific tarball. The portable package and its
// lockfile stay untouched. Build and distribution are separate operations.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const { platform, arch } = process;
assert.ok(
  ["darwin", "linux"].includes(platform) && ["arm64", "x64"].includes(arch),
  "Use a supported Unix build host",
);
const linux = platform === "linux";
if (linux)
  assert.ok(
    process.report.getReport().header.glibcVersionRuntime,
    "Linux native builds require glibc",
  );
const root = realpathSync(".");
const manifest = JSON.parse(readFileSync("package.json", "utf8"));
assert.equal(manifest.name, "webpilot-cli");
assert.equal(manifest.exports["./native"].import, "./dist/native.js");
const expected = manifest.version;
const target = resolve("native/target");
const output = resolve("native/target/packages");
const filename =
  manifest.name +
  "-" +
  expected +
  "-" +
  platform +
  "-" +
  arch +
  (linux ? "-glibc" : "") +
  ".tgz";

const binaries = ["webpilot", "webpilot-engine"];
assert.equal(
  execFileSync(join(target, "release", "webpilot"), ["--version"], {
    encoding: "utf8",
  }).trim(),
  expected,
);
assert.equal(
  execFileSync(process.execPath, ["dist/index.js", "--version"], {
    encoding: "utf8",
  }).trim(),
  expected,
);
const stage = mkdtempSync(join(tmpdir(), "wp-pack-"));
function copy(source, destination) {
  assert.ok(lstatSync(source).isFile(), "Expected a regular file");
  const bytes = readFileSync(source);
  const forbidden =
    /\/Users\/|\/home\/runner\/|BEGIN (?:[A-Z]+ )?PRIVATE KEY|(?:npm_|ghp_)[A-Za-z0-9]{30,}/;
  assert.ok(
    !forbidden.test(bytes.toString("latin1")) &&
      !bytes.includes(root + "/") &&
      !bytes.includes(homedir() + "/"),
    "Unexpected local path or credential in " + destination,
  );
  const path = join(stage, destination);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(source, path);
  chmodSync(
    path,
    destination.startsWith("native-bin/") || destination === "dist/index.js"
      ? 0o755
      : 0o644,
  );
}
try {
  // Use the same allowlist that protects the normal npm package.
  execFileSync(process.execPath, ["scripts/package.mjs"], { stdio: "inherit" });
  const [portable] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"]),
  );
  for (const { path } of portable.files)
    if (path !== "package.json") copy(path, path);
  for (const name of binaries)
    copy(join(target, "release", name), "native-bin/" + name);
  delete manifest.scripts;
  delete manifest.devDependencies;
  Object.assign(manifest, {
    private: true,
    bin: { webpilot: "native-bin/webpilot", wpilot: "native-bin/webpilot" },
    os: [platform],
    cpu: [arch],
    files: [...manifest.files, "native-bin"],
  });
  if (linux) manifest.libc = ["glibc"];
  writeFileSync(
    join(stage, "package.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  const [pack] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--ignore-scripts"], { cwd: stage }),
  );
  assert.deepEqual(
    pack.files.map((f) => f.path).sort(),
    [
      ...portable.files.map((f) => f.path),
      ...binaries.map((name) => "native-bin/" + name),
    ].sort(),
  );
  for (const file of pack.files)
    if (file.path.startsWith("native-bin/"))
      assert.equal(file.mode & 0o111, 0o111);
  const archive = join(stage, pack.filename);
  const digest = createHash("sha256")
    .update(readFileSync(archive))
    .digest("hex");
  mkdirSync(output, { recursive: true });
  const path = join(output, filename);
  const temporary = path + ".tmp-" + process.pid;
  copyFileSync(archive, temporary);
  renameSync(temporary, path);
  writeFileSync(path + ".sha256", digest + "  " + filename + "\n");
  console.log("Native npm artifact", filename, digest);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
