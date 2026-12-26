import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const root = realpathSync(".");
const target = resolve("native/target");

// rustc panic locations can embed absolute paths even in stripped releases.
// Remap them at compile time, including paths containing spaces.
const cargo = resolve(process.env.CARGO_HOME || join(homedir(), ".cargo"));
const flags = [homedir(), cargo, root].map(
  (path, i) => "--remap-path-prefix=" + path + "=/webpilot/build/" + i,
);
execFileSync(
  "cargo",
  [
    "build",
    "--locked",
    "--release",
    "--bins",
    "--manifest-path",
    "native/Cargo.toml",
    "--target-dir",
    target,
  ],
  {
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") },
    stdio: "inherit",
  },
);
