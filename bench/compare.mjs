import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { createHash } from "node:crypto";
import { report } from "./score.mjs";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
if (process.argv[2] === "report") {
  const dir = process.argv[3];
  if (!dir) throw Error("Supply the run folder");
  process.stdout.write(
    report(
      read(dir + "/meta.json"),
      read(dir + "/navigation.json"),
      read(dir + "/forms.json"),
    ),
  );
} else {
  const rounds = Number(process.env.ROUNDS ?? 4);
  if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20)
    throw Error("ROUNDS must be 1 through 20");
  const { chromium } = await import("playwright");
  const exe = resolve(process.env.WP_CHROMIUM || chromium.executablePath());
  if (!existsSync(exe))
    throw Error(
      "Install Chromium with npx playwright install chromium or set WP_CHROMIUM",
    );
  const started = new Date().toISOString();
  const dir = "bench/runs/" + started.replaceAll(":", "-");
  mkdirSync(dir, { recursive: true });
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const meta = {
    started,
    rounds,
    commit: git("rev-parse", "HEAD"),
    dirty: !!git("status", "--porcelain"),
    node: process.version,
    os: process.platform,
    arch: process.arch,
    chromium: execFileSync(exe, ["--version"], { encoding: "utf8" }).trim(),
    versions: Object.fromEntries(
      [
        ".",
        "bench/node_modules/@playwright/cli",
        "bench/node_modules/@playwright/mcp",
        "bench/node_modules/agent-browser",
      ].map((path) => {
        let pkg = read(path + "/package.json");
        return [pkg.name, pkg.version];
      }),
    ),
    locks: ["package-lock.json", "bench/package-lock.json"].map((path) =>
      createHash("sha256").update(readFileSync(path)).digest("hex"),
    ),
  };
  writeFileSync(dir + "/meta.json", JSON.stringify(meta, null, 2) + "\n");
  console.log("Output:", dir);
  const env = { ...process.env, ROUNDS: String(rounds), WP_CHROMIUM: exe };
  for (const key of ["FORMS", "WP_BASELINE", "BENCH_BIN"]) delete env[key];
  let failed = false;
  for (const suite of ["navigation", "forms"]) {
    const child = spawnSync(process.execPath, ["bench/live.mjs"], {
      stdio: "inherit",
      env: {
        ...env,
        RESULTS: dir + "/" + suite + ".json",
        ...(suite === "forms" ? { FORMS: "1" } : {}),
      },
    });
    if (child.status !== 0) failed = true;
  }
  for (const suite of ["navigation", "forms"]) {
    if (!existsSync(dir + "/" + suite + ".json"))
      throw Error(
        "No " +
          suite +
          " trials recorded. Check client startup errors above. Partial data in " +
          dir,
      );
  }
  const markdown = report(
    meta,
    read(dir + "/navigation.json"),
    read(dir + "/forms.json"),
  );
  writeFileSync(dir + "/README.md", markdown);
  execFileSync(process.execPath, ["bench/explore.mjs", dir]);
  console.log(markdown, dir);
  if (failed) process.exitCode = 1;
}
