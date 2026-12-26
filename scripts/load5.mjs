// With no flags, exercise both paths in CI, including a forced browser restart.
// Use --baseline, --candidate or --primed for isolated benchmark workers.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runAccountLoad } from "./load4.mjs";

const mode = process.argv[2];
assert.ok([undefined, "--baseline", "--candidate", "--primed"].includes(mode));
const root = mode === "--baseline" ? process.env.WEBPILOT40 : process.cwd();
assert.ok(root, "Set WEBPILOT40 to the 4.0 build directory");
const { ProfilePool } = await import(
  pathToFileURL(resolve(root, "dist/backend/profiles.js")).href
);
for (const prime of mode ? [mode === "--primed"] : [false, true])
  await runAccountLoad({
    ProfilePool,
    prime,
    benchmark: !!mode,
    measurePreparation: true,
  });
