import { it, expect } from "vitest";
import {
  checkFirst,
  firstChecks,
  firstBudget,
  compare,
  paired,
} from "../../bench/gate54.mjs";

const host = { node: "v22.17.0", arch: "arm64", platform: "darwin" };
const version = {
  ...host,
  browser: "161.0.8219.4",
  playwright: "1.66.1",
  candidate: "5.4.0",
  baseline: "5.2.0",
};
const libraryMeta = { browser: "Google Chrome for Testing " + version.browser };
function fixture(stableMs = 0) {
  const names = ["Webpilot 5.4", "Webpilot 5.2", "Playwright"];
  const versions = {
    candidate: "5.4.0",
    baseline: "5.2.0",
    playwright: "1.66.1",
    baselinePlaywright: "1.66.1",
  };
  const rows = names.flatMap((name) =>
    ["Selenium", "HTTPBin"].flatMap((task) =>
      [1, 2, 3, 4].map((round) => ({
        name,
        task,
        round,
        readyMs: 20,
        openMs: 41,
        actionMs: 14 + stableMs,
        totalMs: 55 + stableMs,
        workflowMs: 75 + stableMs,
        ...(name === "Playwright"
          ? {}
          : {
              tokens: task === "Selenium" ? 26 : 28,
              path: "cdp",
              exact: true,
            }),
        pass: true,
      })),
    ),
  );
  return {
    meta: {
      ...host,
      ...libraryMeta,
      date: new Date(1700000000000 + stableMs).toISOString(),
      rounds: 4,
      stableMs,
      tokenAccounting: "exact",
      postCheckMs: 100,
      versions,
    },
    rows,
  };
}
it("rejects any first fill that reaches the limit including one outlier", () => {
  const data = fixture();
  checkFirst(data);
  expect(firstBudget(data.rows).pass).toBe(true);
  Object.assign(data.rows[6], { actionMs: 25, totalMs: 66, workflowMs: 86 });
  checkFirst(data);
  expect(firstBudget(data.rows).pass).toBe(false);
});
it.each([
  { tokens: 0 },
  { tokens: 28 },
  { path: undefined },
  { exact: false },
  { exact: undefined },
  { pass: false },
  { openMs: -1 },
  { readyMs: NaN },
  { workflowMs: 55 },
  { totalMs: 34 },
  { task: "Unknown" },
  { round: 2 },
  { name: "Playwright" },
])("fails closed on inconsistent attempt %j", (patch) => {
  const data = fixture();
  Object.assign(data.rows[0], patch);
  expect(() => checkFirst(data)).toThrow();
});
it("rejects missing trials and mismatched Playwright versions", () => {
  const data = fixture();
  data.meta.versions.baselinePlaywright = "different";
  expect(() => checkFirst(data)).toThrow();
  const partial = fixture();
  partial.rows.pop();
  expect(() => checkFirst(partial)).toThrow();
});
it("requires strict improvement over both baselines and inverts throughput only", () => {
  expect(compare("latency", [5, 6, 7]).pass).toBe(true);
  expect(compare("latency", [5, 6, 4]).pass).toBe(false);
  expect(compare("tokens", [5, 5, 7]).pass).toBe(false);
  expect(compare("jobsPerSec", [7, 5, 6], true).pass).toBe(true);
  expect(compare("jobsPerSec", [7, 8, 6], true).pass).toBe(false);
  expect(() => compare("latency", [1, null, 5])).toThrow();
});

it("uses matching visits even when rows arrive in different orders", () => {
  const { rows } = fixture();
  rows.reverse();
  for (const r of rows)
    r.actionMs = r.round * 5 + (r.name === "Webpilot 5.4" ? 0 : 1);
  const measure = () => paired("paired", rows, "actionMs");
  expect(measure()).toMatchObject({
    pass: true,
    pairs: 8,
    fasterThan52: 8,
    fasterThanPlaywright: 8,
  });
  for (const r of rows.filter(
    (r) => r.name === "Webpilot 5.2" && r.task === "HTTPBin",
  ))
    r.actionMs--;
  expect(measure()).toMatchObject({
    pass: false,
    fasterThan52: 4,
    fasterThanPlaywright: 8,
  });
  rows[0].round = 5;
  expect(measure).toThrow();
});
it("rejects duplicate pairs and missing samples", () => {
  const { rows } = fixture();
  expect(() => paired("paired", [...rows, rows[1]], "actionMs")).toThrow();
  expect(() => paired("paired", rows.slice(1), "actionMs")).toThrow();
});

it("requires complete runs for immediate and default, with a budget only for immediate", () => {
  const immediate = fixture(),
    defaults = fixture(100);
  const checks = firstChecks(immediate, defaults, libraryMeta, version);
  expect(checks.filter((r) => r.limitExclusive)).toEqual([
    firstBudget(immediate.rows),
  ]);
  expect(checks.filter((r) => r.metric.startsWith("default."))).toHaveLength(
    45,
  );
  expect(
    checks.find((r) => r.metric === "default.Selenium.actionMs.p50"),
  ).toMatchObject({ candidate: 114, pass: false });
  expect(
    checks.find((r) => r.metric === "first.Selenium.actionMs.p50"),
  ).toMatchObject({ candidate: 14, pass: false });
  expect(
    checks.find((r) => r.metric === "default.workflowMs.paired"),
  ).toMatchObject({ pairs: 8, pass: false });
  expect(() =>
    firstChecks(immediate, undefined, libraryMeta, version),
  ).toThrow();
  expect(() =>
    firstChecks(defaults, immediate, libraryMeta, version),
  ).toThrow();
  expect(() =>
    firstChecks(immediate, immediate, libraryMeta, version),
  ).toThrow();
});
it.each([
  { stableMs: 0 },
  { tokenAccounting: "upper-bound" },
  { tokenAccounting: undefined },
  { browser: "Google Chrome for Testing 161.0.8219.40" },
  { platform: "other" },
  { date: fixture().meta.date },
])("refuses mixed first-fill evidence %j", (patch) => {
  const defaults = fixture(100);
  Object.assign(defaults.meta, patch);
  expect(() =>
    firstChecks(fixture(), defaults, libraryMeta, version),
  ).toThrow();
});
it("rejects mislabeled immediate timings, altered token checks and partial browser version matches", () => {
  const defaults = fixture(100);
  defaults.rows[1] = fixture().rows[1];
  expect(() =>
    firstChecks(fixture(), defaults, libraryMeta, version),
  ).toThrow();
  const altered = fixture(100);
  altered.rows[9].exact = false;
  expect(() => firstChecks(fixture(), altered, libraryMeta, version)).toThrow();
  expect(() =>
    firstChecks(fixture(), fixture(100), libraryMeta, {
      ...version,
      browser: "61.0.8219.4",
    }),
  ).toThrow();
});
