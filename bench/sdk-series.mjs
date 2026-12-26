// Offline --check still verifies the checked-in 5.3 archive. Select the new
// evidence explicitly so a release candidate can never overwrite that archive.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const checking = process.argv[2] === "--check";
const version = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
export const current = checking
  ? process.argv.includes("--5.4")
  : version.startsWith("5.4.");
export const series = current ? "5.4" : "5.3";
export const clients = ["Webpilot 5.2", "Webpilot " + series, "Playwright"];
// The 5.3 reports explicitly opted into estimated accounting. For 5.4
// exercise the default accounting on both SDKs and record it in the metadata.
export const accounting = current ? {} : { tokenAccounting: "upper-bound" };
export const provenance = current ? { tokenAccounting: "exact" } : {};
export function validateVersion(meta) {
  assert.equal(meta.baseline, "5.2.0");
  assert(meta.candidate.startsWith(series + "."));
  if (current) {
    assert.equal(meta.candidate, version);
    assert.equal(meta.tokenAccounting, "exact");
  }
}
export function reportPath(name) {
  const folder =
    process.env.WP_REPORT_DIR ||
    (checking && !current ? "bench" : "bench/runs");
  return resolve(
    folder,
    "sdk" + series.replace(".", "") + "-" + name + ".json",
  );
}
