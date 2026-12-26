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
