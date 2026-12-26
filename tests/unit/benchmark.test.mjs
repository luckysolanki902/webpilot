import { it, expect } from "vitest";
import { stats, report } from "../../bench/score.mjs";
import { drivers, order } from "../../bench/sdk-drivers.mjs";
const sample = {
  ms: 12,
  tokens: 20,
  controlTokens: 4,
  pass: true,
  stage: "verify",
  round: 1,
  calls: 2,
};
const suite = (labels) =>
  labels.flatMap((label) =>
    ["Webpilot", "Playwright MCP", "Playwright CLI", "Agent Browser"].map(
      (name) => ({ ...sample, label, name }),
    ),
  );
function fixture() {
  return [
    { rounds: 1, versions: {}, commit: "abc", dirty: true },
    suite(["Login", "Travel", "Checkboxes", "Get started"]),
    suite(["Selenium", "HTTPBin"]),
  ];
}
it("uses successful medians and nearest-rank p95 without masking failures", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...sample,
    ms: i + 1,
  })).reverse();
  expect(stats([...rows, { ...sample, ms: 9999, pass: false }])).toEqual([
    "20/21",
    10.5,
    19,
    20,
    4,
    2,
  ]);
  expect(stats([{ ...sample, pass: false }])).toEqual([
    "0/1",
    "—",
    "—",
    "—",
    "—",
    "—",
  ]);
});
it("separates suites and records failures with their stage", () => {
  const [meta, nav, forms] = fixture();
  Object.assign(forms[0], {
    pass: false,
    stage: "fill",
    controlTokens: undefined,
  });
  const result = report(meta, nav, forms);
  expect(result).toContain("modified checkout");
  expect(result).toContain("Webpilot | 4/4");
  expect(result).toContain("Webpilot | 1/2");
  expect(result).toContain("Selenium / round 1 at fill");
});
it.each([
  { ms: -1 },
  { tokens: NaN },
  { calls: 0 },
  { controlTokens: undefined },
  { stage: "click" },
  { pass: "false" },
  { round: 2 },
  { name: "Unknown" },
  { label: "HTTPBin" },
])("rejects malformed successful trial %j", (change) => {
  const [meta, nav, forms] = fixture();
  Object.assign(nav[0], change);
  expect(() => report(meta, nav, forms)).toThrow(/Invalid/);
});
it("rejects missing rows and duplicates even if counts match", () => {
  const [meta, nav, forms] = fixture();
  expect(() => report(meta, nav.slice(1), forms)).toThrow(/Incomplete/);
  nav[0] = nav[1];
  expect(() => report(meta, nav, forms)).toThrow(/duplicate/);
});
import { readFileSync } from "node:fs";
it.each(["2.2.1", "2.2.1-linux"])("rebuilds %s from all 96 trials", (run) => {
  const read = (name) =>
    readFileSync("bench/results/" + run + "/" + name, "utf8");
  const [meta, nav, forms] = ["meta", "navigation", "forms"].map((n) =>
    JSON.parse(read(n + ".json")),
  );
  expect(meta.rounds).toBe(4);
  expect(meta.dirty).toBe(false);
  expect(report(meta, nav, forms)).toBe(read("README.md"));
  for (const rows of [nav, forms]) {
    for (const label of new Set(rows.map((r) => r.label))) {
      const starts = rows
        .filter((r) => r.label === label)
        .filter((_, i) => i % 4 === 0);
      expect(new Set(starts.map((r) => r.name)).size).toBe(4);
    }
  }
});
it.each(["5.3", "5.4"])(
  "balances client position and predecessor for every %s task",
  (series) => {
    const names = drivers(series + ".0");
    expect(names).toEqual([
      "Webpilot " + series,
      "Webpilot 5.2",
      "Playwright",
      "Puppeteer",
    ]);
    const three = names.slice(0, 3);
    for (const [clients, rounds] of [
      [names, 4],
      [three, 6],
    ])
      for (let task = 0; task < 4; task++) {
        const runs = Array.from({ length: rounds }, (_, round) =>
          order(clients, task, round),
        );
        for (const run of runs) expect(new Set(run).size).toBe(clients.length);
        const tally = (keys) =>
          Object.values(Object.groupBy(keys, (k) => k)).map((v) => v.length);
        const positions = tally(runs.flatMap((r) => r.map((n, i) => n + i)));
        expect(positions).toEqual(
          Array(clients.length ** 2).fill(rounds / clients.length),
        );
        const pairs = tally(
          runs.flatMap((r) => r.slice(1).map((n, i) => r[i] + ">" + n)),
        );
        expect(pairs).toHaveLength(clients.length * (clients.length - 1));
        expect(new Set(pairs).size).toBe(1);
      }
  },
);
