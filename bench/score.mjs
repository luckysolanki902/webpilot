const names = ["Webpilot", "Playwright MCP", "Playwright CLI", "Agent Browser"];
const suites = [
  ["Navigation", ["Login", "Travel", "Checkboxes", "Get started"]],
  ["Forms", ["Selenium", "HTTPBin"]],
];
export function stats(rows) {
  const ok = rows.filter((r) => r.pass);
  const sorted = (k) => ok.map((r) => r[k]).sort((a, b) => a - b);
  const mid = (k) => {
    const a = sorted(k),
      n = a.length;
    return n ? (a[Math.floor((n - 1) / 2)] + a[Math.floor(n / 2)]) / 2 : "—";
  };
  return [
    ok.length + "/" + rows.length,
    mid("ms"),
    sorted("ms")[Math.ceil(0.95 * ok.length) - 1] ?? "—",
    mid("tokens"),
    mid("controlTokens"),
    mid("calls"),
  ];
}
export function report(meta, nav, forms) {
  const { rounds } = meta;
  if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20)
    throw Error("Invalid round count");
  const lines = [
    "# Webpilot comparison",
    "",
    meta.started +
      " · " +
      meta.os +
      " " +
      meta.arch +
      " · Node " +
      meta.node +
      " · " +
      meta.chromium,
    "",
    "Commit " +
      meta.commit +
      (meta.dirty ? " (modified checkout)" : "") +
      " · " +
      rounds +
      " rounds",
    "",
    Object.entries(meta.versions)
      .map(([k, v]) => k + " " + v)
      .join(" · "),
    "",
    "Timings and token counts cover successful trials. Pass counts include all attempts. Controls count just the matched lines. See [run metadata](meta.json) for lockfile hashes.",
  ];
  for (const [i, rows] of [nav, forms].entries()) {
    const [title, labels] = suites[i];
    const seen = new Set();
    for (const r of rows) {
      const key = JSON.stringify([r.name, r.label, r.round]);
      if (
        !names.includes(r.name) ||
        !labels.includes(r.label) ||
        !Number.isInteger(r.round) ||
        r.round < 1 ||
        r.round > rounds ||
        typeof r.pass !== "boolean" ||
        seen.has(key) ||
        ![r.tokens, r.ms, r.calls].every(
          (v) => Number.isSafeInteger(v) && v >= 0,
        ) ||
        r.calls < 1 ||
        (r.pass &&
          (r.stage !== "verify" ||
            !Number.isSafeInteger(r.controlTokens) ||
            r.controlTokens < 1 ||
            r.tokens < 1))
      )
        throw Error("Invalid or duplicate trial " + key);
      seen.add(key);
    }
    if (seen.size !== names.length * rounds * labels.length)
      throw Error("Incomplete " + title + " matrix");
    lines.push(
      "",
      "## [" + title + "](" + title.toLowerCase() + ".json)",
      "",
      "| Client | Passed | Median ms | p95 ms | Reply tokens | Control tokens | Calls |",
      "|---|---:|---:|---:|---:|---:|---:|",
    );
    for (const name of names)
      lines.push(
        "| " +
          [name, ...stats(rows.filter((r) => r.name === name))].join(" | ") +
          " |",
      );
    for (const r of rows.filter((r) => !r.pass))
      lines.push(
        "",
        "- Failed " +
          r.name +
          " / " +
          r.label +
          " / round " +
          r.round +
          " at " +
          r.stage +
          " after " +
          r.ms +
          " ms",
      );
  }
  return lines.join("\n") + "\n";
}
