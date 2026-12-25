import { readFileSync } from "node:fs";
const rows = JSON.parse(readFileSync(process.argv[2] ?? "bench/live.json"));
const med = (a) => {
  a.sort((a, b) => a - b);
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
};
for (const name of new Set(rows.map((x) => x.name))) {
  const all = rows.filter((x) => x.name === name),
    ok = all.filter((r) => r.pass);
  const time = ok.map((x) => x.ms).sort((a, b) => a - b);
  console.log({
    name,
    success: ok.length,
    attempts: all.length,
    medianMs: med(time),
    p95: time[Math.ceil(time.length * 0.95) - 1],
    medianTokens: med(ok.map((x) => x.tokens)),
    total: all.reduce((n, x) => x.tokens + n, 0),
    warmMedian: med(ok.filter((x) => x.round > 1).map((x) => x.ms)),
  });
}
