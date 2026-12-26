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
  const readme = read("../README.md", "utf8").split(
    "### Earlier Webpilot 5.0 comparisons",
  )[0];
  const client = read("../python/README.md", "utf8");
  const names = ["Webpilot 5.3", "Webpilot 5.2", "Playwright", "Puppeteer"];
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
    const metrics = ["5.3-compact", "5.2-compact", "Playwright-native"].map(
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
