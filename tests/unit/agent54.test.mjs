import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkAgentForms } from "../../bench/agent54.mjs";

const load = () => JSON.parse(readFileSync("bench/agent53.json", "utf8"));

it("verifies every agent form trial with balanced first positions", () => {
  const report = load();
  expect(report.clients).toEqual([
    { name: "Webpilot MCP", version: "5.3.0" },
    { name: "Agent Browser", version: "0.45.1" },
  ]);
  checkAgentForms(report);
  for (const site of ["Selenium", "HTTPBin"]) {
    const visits = report.rows.filter((row) => row.task === site);
    expect(visits).toHaveLength(8);
    for (const { name } of report.clients)
      expect(
        visits.filter((row, i) => i % 2 === 0 && row.name === name),
      ).toHaveLength(2);
  }
});

it.each([
  { pass: false },
  { pass: "true" },
  { stage: "fill" },
  { ms: -1 },
  { ms: Infinity },
  { tokens: 0 },
  { tokens: 1.5 },
  { tokens: NaN },
  { round: 0 },
  { name: "Unknown" },
  { task: "Unknown site" },
])("rejects invalid agent trial %j", (change) => {
  const report = load();
  Object.assign(report.rows[3], change);
  expect(() => checkAgentForms(report)).toThrow();
});

it("rejects incomplete, duplicated and out-of-order trials", () => {
  const report = load();
  const { rows } = report;
  expect(() => checkAgentForms({ ...report, rows: rows.slice(1) })).toThrow(
    /Incomplete/,
  );
  expect(() =>
    checkAgentForms({ ...report, rows: rows.toReversed() }),
  ).toThrow();
  rows[0] = rows[1];
  expect(() => checkAgentForms(report)).toThrow();
});

it("rejects inconsistent protocol metadata", () => {
  const report = load();
  expect(() => checkAgentForms({ ...report, rounds: 1 })).toThrow();
  report.clients[1].version = "latest";
  expect(() => checkAgentForms(report)).toThrow();
});
