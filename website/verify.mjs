import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync as read } from "node:fs";
import { pages, origin } from "./pages.mjs";
import { schema } from "./catalog.mjs";
const file = (url) => "public" + url + (url.endsWith("/") ? "index.html" : "");
const contents = (url) => read(file(url), "utf8");
for (const p of pages)
  test("render and link " + p.url, () => {
    const html = contents(p.url);
    assert.equal(html.match(/<h1\b/g)?.length, 1);
    assert(html.includes('rel="canonical" href="' + origin + p.url + '"'));
    assert(html.includes('aria-current="page"'));
    assert(html.includes('href="' + p.url + 'index.md"'));
    assert(!html.includes(":::tabs"));
    const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), (m) => m[1]);
    assert.equal(ids.length, new Set(ids).size);
    const bad = [];
    for (const [, href] of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
      const link = new URL(href, origin + p.url);
      assert(["https:", "http:", "mailto:"].includes(link.protocol), href);
      if (link.origin !== origin) continue;
      if (
        !existsSync(file(link.pathname)) ||
        (link.hash &&
          !contents(link.pathname).includes(
            'id="' + decodeURIComponent(link.hash.slice(1)) + '"',
          ))
      )
        bad.push(href);
    }
    assert.deepEqual([...new Set(bad)], []);
  });
test("every public schema has a searchable section", () => {
  const data = JSON.parse(contents("/operations.json"));
  const hits = JSON.parse(contents("/search.json"));
  assert.deepEqual(data, JSON.parse(JSON.stringify(schema)));
  for (const [op, shape] of Object.entries(data)) {
    assert.deepEqual(JSON.parse(contents("/schemas/" + op + ".json")), shape);
    assert(
      hits.some((x) => x.url === "/operations/#" + op),
      op,
    );
  }
  for (const p of pages)
    assert(contents("/llms.txt").includes(origin + p.url + "index.md"));
});
test("published examples contain valid JSON", () => {
  for (const p of pages.filter((p) => p.source.startsWith("website/"))) {
    for (const [, body] of contents(p.url + "index.md").matchAll(
      /\x60{3}json\n([\s\S]+?)\n\x60{3}/g,
    ))
      JSON.parse(body);
  }
});
test("no active third-party scripts or generated data paths", () => {
  for (const p of pages)
    assert.doesNotMatch(
      contents(p.url),
      /<script[^>]+src="https?:|\/Users\/|\/home\/runner\/|\.env\.local/,
    );
});
for (const source of ["README.md", "python/README.md", "native/README.md"]) {
  test("prominent documentation links in " + source, () => {
    const nav = read("../" + source, "utf8").split("\n")[2];
    const links = [...nav.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];
    assert.deepEqual(
      links.map((x) => x[1]),
      ["Documentation", "Quickstart", "API reference", "Examples"],
    );
    for (const [, label, href] of links) {
      const url = new URL(href);
      assert.equal(url.origin, origin, label);
      assert(existsSync(file(url.pathname)), href);
      if (url.hash)
        assert(
          contents(url.pathname).includes('id="' + url.hash.slice(1) + '"'),
        );
    }
  });
}
test("printed 5.3 timings match the public trial summaries", () => {
  const report = (id) =>
    JSON.parse(read("../bench/sdk53-" + id + ".json", "utf8")).summary;
  const readme = read("../README.md", "utf8");
  const client = read("../python/README.md", "utf8");
  const names = ["Webpilot 5.3", "Playwright", "Puppeteer"];
  const ms = (n) =>
    n.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  const values = (line) =>
    line
      .split("|")
      .slice(2, -1)
      .map((v) => v.replaceAll("**", "").trim());
  const row = (body, label) => {
    const matches = body
      .split("\n")
      .filter((l) => l.startsWith("| " + label + " |"));
    assert.equal(matches.length, 1, label);
    return values(matches[0]);
  };
  const check = (label, metrics) =>
    assert.deepEqual(
      row(readme, label),
      metrics.map((m) => (m ? ms(m.p50) : "—")),
      label,
    );
  const libs = report("libraries");
  for (const [label, group, metric] of [
    ["Fill and check a loaded form", "forms", "actionMs"],
    ["Open and fill a form", "forms", "totalMs"],
    ["Open a page and follow a link", "navigation", "totalMs"],
  ])
    check(
      label,
      names.map(
        (name) =>
          libs.find((r) => r.name === name && r.group === group)[metric],
      ),
    );
  const actions = report("actions");
  for (const [label, task] of [
    ["Select a file", "upload"],
    ["Answer a JavaScript prompt", "dialog"],
    ["Print a PDF with default settings", "pdf"],
    ["Print a PDF with matched output", "matched-pdf"],
  ])
    check(
      label,
      names.map(
        (name) =>
          actions.find((r) => r.client === name && r.task === task)?.actionMs,
      ),
    );
  for (const [index, run] of ["public", "repeat"].entries()) {
    const warm = report(run).filter((s) => s.phase === "warm");
    const metrics = ["5.3-compact", "Playwright-native"].map(
      (name) => warm.find((s) => s.variant === name).elapsedMs,
    );
    check("Queued user latency · run " + (index + 1), [...metrics, null]);
    const whole = (n) => Math.round(n).toLocaleString("en-US");
    assert.deepEqual(
      row(client, "Total latency · run " + (index + 1)),
      metrics.map((m) => whole(m.p50) + " / " + whole(m.p95)),
    );
  }
});

test("site medians and paired comparisons match individual 5.3 trials", () => {
  const { rows } = JSON.parse(read("../bench/sdk53-libraries.json", "utf8"));
  const report = contents("/benchmarks/index.md");
  const [sites, pairs] = report.split("### Matched timings");
  const names = ["Webpilot 5.3", "Playwright", "Puppeteer"];
  const trials = (name, group) => {
    const records = rows.filter((r) => r.name === name && r.group === group);
    assert.equal(records.length, 16);
    assert(records.every((r) => r.pass));
    return records;
  };
  for (const task of ["HTTPBin", "Selenium"]) {
    for (const [label, key] of [
      ["open", "openMs"],
      ["fill and check", "actionMs"],
      ["total", "totalMs"],
    ]) {
      const medians = names.map((name) => {
        const us = trials(name, "forms")
          .filter((r) => r.task === task)
          .map((r) => Math.round(r[key] * 1000))
          .sort((a, b) => a - b);
        assert.equal(us.length, 8);
        return ((us[3] + us[4]) / 2000).toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      });
      const row = [task + " · " + label, ...medians].join(" | ");
      assert(sites.includes("| " + row + " |"), row);
    }
  }
  for (const name of names.slice(1)) {
    const counts = [];
    for (const group of ["forms", "navigation"]) {
      const other = trials(name, group);
      const matched = trials(names[0], group).map((r) => {
        const matches = other.filter(
          (s) => s.task === r.task && s.round === r.round,
        );
        assert.equal(matches.length, 1);
        return [r, matches[0]];
      });
      for (const key of ["actionMs", "totalMs"]) {
        const faster = matched.filter(([r, s]) => r[key] < s[key]);
        counts.push(faster.length + "/" + matched.length);
      }
      if (group === "forms" && name === "Playwright") {
        const slower = matched.filter(([r, s]) => r.totalMs > s.totalMs);
        assert.equal(slower.length, 8);
        assert.equal(slower.filter(([r]) => r.task === "HTTPBin").length, 7);
        assert(slower.every(([r, s]) => r.openMs > s.openMs));
        assert(slower.every(([r, s]) => r.actionMs < s.actionMs));
      }
    }
    const row = [name, ...counts].join(" | ");
    assert(pairs.split("## File, prompt")[0].includes("| " + row + " |"), row);
  }
});

test("public benchmark pages only compare the released SDK to external clients", () => {
  for (const id of ["benchmarks", "performance"]) {
    for (const suffix of ["", "index.md"]) {
      const page = contents("/" + id + "/" + suffix);
      assert.doesNotMatch(
        page,
        /Webpilot (?:[234]\.|5\.[012])|\b5\.2-compact\b|Playwright (?:CLI|MCP)/,
      );
    }
  }
  const documents = [
    ...pages.map((p) => p.url + "index.md"),
    "../README.md",
    "../python/README.md",
    "../native/README.md",
  ];
  for (const path of documents) {
    const md = path.startsWith("/") ? contents(path) : read(path, "utf8");
    for (const table of md.match(/(?:^\|.*\n)+/gm) ?? []) {
      const versions = new Set(
        Array.from(table.matchAll(/Webpilot (\d+\.\d+)\b/g), (m) => m[1]),
      );
      assert(versions.size < 2, "Mixed Webpilot versions in " + path);
      assert.doesNotMatch(
        table,
        /^\|\s*(?:\*\*)?Playwright (?:CLI|MCP)\b/m,
        path,
      );
    }
  }
});

test("agent workflow table and chart agree with the recorded trials", () => {
  const { clients, rows, rounds } = JSON.parse(
    read("../bench/agent53.json", "utf8"),
  );
  const markdown = contents("/benchmarks/index.md");
  const chart = contents("/benchmarks/")
    .split('<section class="comparison"')[1]
    .split("</section>")[0]
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  assert.deepEqual(clients, [
    { name: "Webpilot MCP", version: "5.3.0" },
    { name: "Agent Browser", version: "0.45.1" },
  ]);
  assert.equal(rounds, 4);
  assert.equal(rows.length, 16);
  for (const { name, version } of clients) {
    const attempts = rows.filter((r) => r.name === name);
    assert.equal(attempts.length, 8);
    assert(attempts.every((r) => r.pass));
    for (const task of ["Selenium", "HTTPBin"]) {
      const times = attempts.filter((r) => r.task === task).map((r) => r.round);
      assert.deepEqual(times.sort(), [1, 2, 3, 4]);
    }
    const row = [name + " " + version, "8/8"];
    for (const key of ["ms", "tokens"]) {
      const samples = attempts.map((r) => r[key]).sort((a, b) => a - b);
      const median = ((samples[3] + samples[4]) / 2).toLocaleString("en-US");
      const p95 = samples[7].toLocaleString("en-US");
      row.push(median + " / " + p95);
      const expected = [name, "8/8 verified", median, key, p95, key].join(" ");
      assert(chart.includes(expected), expected);
    }
    assert(markdown.includes("| " + row.join(" | ") + " |"), name);
  }
});
