import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const load = (name) =>
  JSON.parse(readFileSync("../bench/sdk53-" + name + ".json", "utf8")).summary;
const queued = ["5.3-compact", "5.2-compact", "Playwright-native"];
const clients = ["Webpilot 5.3", "Webpilot 5.2", "Playwright", "Puppeteer"];
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function comparison() {
  const data = [];
  const add = (label, note, rows, key, unit = "ms") => {
    assert(rows.every(Boolean), "Missing rows for " + label);
    data.push({
      label,
      note,
      unit,
      samples: rows.map((row, i) => {
        const { p50, p95 } = row[key];
        assert(
          Number.isFinite(p50) &&
            p50 >= 0 &&
            Number.isFinite(p95) &&
            p95 >= p50,
        );
        const passed = row.passed ?? row.verified;
        const count = row.attempts ?? row.attempted;
        assert(
          Number.isInteger(passed) &&
            Number.isInteger(count) &&
            passed <= count &&
            passed > 0,
        );
        return { name: clients[i], p50, p95, passed, count };
      }),
    });
  };
  const lib = load("libraries");
  const group = (id) =>
    clients.map((name) =>
      lib.find((row) => row.name === name && row.group === id),
    );
  add(
    "Open and fill a form",
    "Eight trials each on HTTPBin and Selenium. Timing includes navigation, filling and immediate readback. A separate check runs 100 ms later.",
    group("forms"),
    "totalMs",
  );
  add(
    "Fill a loaded form",
    "Immediate readback on a loaded page. The independent 100 ms recheck runs outside the timer.",
    group("forms"),
    "actionMs",
  );
  add(
    "Open and follow a link",
    "Includes the first navigation and the link action.",
    group("navigation"),
    "totalMs",
  );
  const actions = load("actions");
  for (const [task, label, note] of [
    [
      "upload",
      "Select a file",
      "Time to select a file on a loaded page. No form was submitted.",
    ],
    [
      "dialog",
      "Answer a prompt",
      "Time to trigger and answer a JavaScript prompt.",
    ],
    [
      "pdf",
      "Print a PDF · defaults",
      "Default print settings and returned data differ. Use matched output for a closer comparison.",
    ],
    [
      "matched-pdf",
      "Print a PDF · matched output",
      "Letter paper, 1 cm margins, accessibility tags and a digest receipt.",
    ],
  ])
    add(
      label,
      note,
      clients
        .slice(0, 3)
        .map((client) =>
          actions.find((row) => row.client === client && row.task === task),
        ),
      "actionMs",
    );
  for (const [index, id] of ["public", "repeat"].entries()) {
    const summary = load(id);
    const rows = queued.map((variant) =>
      summary.find((row) => row.variant === variant && row.phase === "warm"),
    );
    for (const [key, label] of [
      ["elapsedMs", "User latency"],
      ["queueMs", "Queue time"],
      ["processingMs", "Processing time"],
      ["peakMiB", "Peak memory"],
    ]) {
      add(
        label + " · run " + (index + 1),
        key === "peakMiB"
          ? "Peak sampled RSS per warm burst across six bursts. Pass counts cover the jobs."
          : "Four jobs sharing two browser slots. Six warm bursts with fresh contexts.",
        rows,
        key,
        key === "peakMiB" ? "MiB" : "ms",
      );
    }
  }
  const panels = data
    .map(({ note, unit, samples }, index) => {
      const max = Math.max(...samples.map((s) => s.p95));
      const lines = samples
        .map(
          ({ name, p50, p95, passed, count }) => `<div class="metric-row">
        <div><strong>${name}</strong><small>${passed}/${count} verified</small></div>
        <div><span>${number.format(p50)} ${unit}</span><span>${number.format(p95)} ${unit}</span></div>
        <svg aria-hidden="true" viewBox="0 0 100 1" preserveAspectRatio="none"><rect width="${(100 * p95) / max}" height="1" fill="var(--quiet)" opacity=".45"/><rect width="${(100 * p50) / max}" height="1" fill="var(--teal)"/></svg>
      </div>`,
        )
        .join("");
      return `<div data-trial="${index}" ${index ? "hidden" : ""}>${lines}<small>${note}</small></div>`;
    })
    .join("");
  return `<section class="comparison" aria-label="Compare measured performance">
    <label for="workload">Compare a workflow</label>
    <select id="workload">${data.map(({ label }, index) => `<option value="${index}">${label}</option>`).join("")}</select>
    <div class="metric-key"><span>Median</span><span>p95</span></div>
    <div aria-live="polite">${panels}</div>
    <small>Shorter is better. Each chart starts at zero. With six or 16 trials, p95 is the slowest observation.</small>
  </section>`;
}
