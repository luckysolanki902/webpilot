import { readFileSync } from "node:fs";
const files =
  process.argv.length > 2
    ? process.argv.slice(2)
    : ["bench/live.json", "bench/repeat.json"];
const rows = files.flatMap((file) => JSON.parse(readFileSync(file, "utf8")));
function med(values) {
  const a = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!a.length) return null;
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
}
for (const name of new Set(rows.map((r) => r.name))) {
  const all = rows.filter((r) => r.name === name),
    ok = all.filter((r) => r.pass);
  const time = ok.map((x) => x.ms).sort((a, b) => a - b);
  console.log({
    name,
    success: ok.length,
    attempts: all.length,
    medianMs: med(time),
    p95: time[Math.ceil(time.length * 0.95) - 1],
    maximumMs: time.at(-1),
    medianTokens: med(ok.map((x) => x.tokens)),
    medianFilteredTokens: med(ok.map((x) => x.filteredTokens)),
    totalTokens: all.reduce((n, x) => n + x.tokens, 0),
    warmMedian: med(ok.filter((x) => x.round > 1).map((x) => x.ms)),
  });
}
