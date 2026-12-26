import { readFileSync, mkdirSync, writeFileSync, cpSync } from "node:fs";
import octicons from "@primer/octicons";
import { dirname, posix } from "node:path";
import MarkdownIt from "markdown-it";
import hljs from "highlight.js";
import { pages, groups, origin, repo } from "./pages.mjs";
import { schema, catalog } from "./catalog.mjs";
import { comparison } from "./comparison.mjs";
const read = (p) => readFileSync(p, "utf8");
const save = (path, data) => {
  const full = "public/" + path;
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
};
const asset = (name, path = name) => save(name, read(path));
const icons = new Map();
const icon = (name) => {
  if (!icons.has(name))
    icons.set(
      name,
      read("node_modules/lucide-static/icons/" + name + ".svg")
        .replace(/<!--.*-->/g, "")
        .replace("<svg", '<svg aria-hidden="true"')
        .replace(/width="24"/, 'width="18"')
        .replace(/height="24"/, 'height="18"'),
    );
  return icons.get(name);
};
const md = new MarkdownIt({ html: false, linkify: false });
const escape = md.utils.escapeHtml;
const slug = (s) =>
  s
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}_ -]/gu, "")
    .trim()
    .replace(/ /g, "-");
const pageFor = (source) => pages.find((p) => p.source === source);
const search = [];
let page, toc, src;
md.renderer.rules.fence = (tokens, i) => {
  const { content, info } = tokens[i],
    lang = info.trim().split(" ")[0];
  const snippet = content.trimEnd();
  const code = hljs.getLanguage(lang)
    ? hljs.highlight(snippet, { language: lang, ignoreIllegals: true }).value
    : escape(snippet);
  const label =
    {
      js: "JavaScript",
      ts: "TypeScript",
      sh: "Terminal",
      bash: "Terminal",
      json: "JSON",
      python: "Python",
    }[lang] ||
    lang ||
    "Output";
  return `<figure class="code"><figcaption>${icon(["sh", "bash"].includes(lang) ? "terminal" : "code-xml")} ${escape(label)}<button aria-label="Copy code" class="copy">${icon("copy")}<span>Copy</span></button></figcaption><pre tabindex="0"><code>${code}</code></pre></figure>`;
};
md.renderer.rules.table_open = () => '<div class="table"><table>';
md.renderer.rules.table_close = () => "</table></div>";
md.renderer.rules.heading_open = (tokens, i) => {
  let tag = tokens[i].tag,
    title = tokens[i + 1].children.map((t) => t.content).join("");
  let id = slug(title);
  while (toc.some((t) => t.id === id)) id += "-1";
  toc.push({ tag, title, id });
  return `<${tag} id="${id}"><a class="anchor" href="#${id}" aria-label="Link to ${escape(title)}">#</a>`;
};
md.renderer.rules.link_open = (tokens, i, options, env, self) => {
  const token = tokens[i],
    link = token.attrGet("href");
  if (link && !/^(?:https?:|mailto:|\/|#)/.test(link)) {
    const [file, hash] = link.split("#");
    const path = posix.normalize(posix.join(posix.dirname(page.source), file));
    const local = pageFor(path);
    token.attrSet(
      "href",
      (local?.url || repo + "/blob/main/" + path) + (hash ? "#" + hash : ""),
    );
  }
  return self.renderToken(tokens, i, options);
};
function tabs(block) {
  const parts = block
    .split(/^::: /m)
    .slice(1)
    .map((x) => [x.slice(0, x.indexOf("\n")), x.slice(x.indexOf("\n") + 1)]);
  return `<div class="example"><div class="tabs" role="tablist" aria-label="Choose an interface">${parts.map(([name], i) => `<button role="tab" aria-selected="${!i}">${escape(name)}</button>`).join("")}</div>${parts.map(([, text], i) => `<div role="tabpanel" ${i ? "hidden" : ""}>${md.render(text)}</div>`).join("")}</div>`;
}
const demo = `<section class="practice" aria-labelledby="demo-name">
<h3 id="demo-name">Travel request</h3>
<label>Destination<input type="text" name="destination" placeholder="City" autocomplete="off" maxlength="80"></label>
<label>Travel notes<textarea name="notes" placeholder="Optional" autocomplete="off" maxlength="250"></textarea></label>
<button id="preview">Preview draft</button><button id="reset">Reset</button>
<div role="status" aria-live="polite"><h3 id="receipt">No draft yet</h3></div>
<a id="sample-receipt" href="/practice/webpilot-receipt.txt" download="webpilot-receipt.txt">Download sample receipt</a></section>`;
save(
  "practice/webpilot-receipt.txt",
  "Webpilot sample receipt\nDestination: Kyoto\nTravel notes: Window seat\n",
);
const cards = () =>
  '<div class="cards">' +
  [
    ["examples", "Fill a form or save a verified PDF."],
    ["mcp", "Connect an agent with two tools."],
    ["api", "Explore sessions, methods and results."],
    ["backend", "Queue work for separate accounts."],
  ]
    .map(([id, text]) => {
      const p = pages.find((p) => p.id === id);
      return `<a href="${p.url}">${icon(p.icon)}<strong>${p.title} ${icon("arrow-up-right")}</strong><span>${text}</span></a>`;
    })
    .join("") +
  "</div>";
const link = (p) => `<a href="${p.url}">${escape(p.title)}</a>`;
for (const [index, current] of pages.entries()) {
  page = current;
  toc = [];
  src = page.id === "operations" ? catalog() : read("../" + page.source);
  if (page.id === "python")
    src = src
      .replace(/^## (?:\[[^\n]*Documentation[^\n]*)$/m, "")
      .replace(
        /## How the browser engine performed[\s\S]*?## Run a workflow/,
        "## Run a workflow",
      );
  if (page.id === "benchmarks")
    src = src.replace(
      /^# .+$/m,
      "# Benchmarks\n\nCompare Webpilot 5.3 with 5.2, Playwright and Puppeteer on public sites. Select a task to see the median and 95th percentile, then inspect the samples and method below.",
    );
  if (page.id === "performance")
    src = src.replace(
      /^# .+$/m,
      "# Latency breakdown\n\nFor current results, see the [Webpilot 5.3 phase timings](/benchmarks/#where-time-goes-inside-53). The following analysis covers Webpilot 5.2.",
    );
  src = src.replace(/^# .+$/m, "# " + page.title);
  const body = src
    .split(/(^:::tabs\n[\s\S]*?^:::end|^:::cards|^:::demo)/gm)
    .map((part) =>
      part.startsWith(":::tabs")
        ? tabs(part)
        : part === ":::cards"
          ? cards()
          : part === ":::demo"
            ? demo
            : md.render(part),
    )
    .join("");
  const desc =
    src
      .split("\n")
      .find((s) => /^[a-zA-Z]/.test(s))
      ?.replace(/[\[\]`*]/g, "")
      .slice(0, 155) ?? page.title;
  const sections = toc.filter((t) => t.tag === "h2");
  search.push({
    label: page.title,
    group: page.group,
    url: page.url,
    body: desc,
  });
  for (const t of toc.filter((t) => ["h2", "h3"].includes(t.tag)))
    search.push({
      label: t.title,
      group: page.title,
      url: page.url + "#" + t.id,
      body:
        src
          .split(" " + t.title + "\n")
          .at(1)
          ?.trim()
          .slice(0, 280) ?? "",
    });
  const sidebar = groups
    .map(
      ([name, rows]) =>
        `<section><h4>${name}</h4>${rows.map(([id, label, glyph]) => `<a href="${pages.find((p) => p.id === id).url}" ${id === page.id ? 'aria-current="page"' : ""}>${icon(glyph)}${escape(label)}</a>`).join("")}</section>`,
    )
    .join("");
  const header = `<header><div class="bar"><button class="hamburger" aria-label="Menu" aria-expanded="false">${icon("menu")}</button><a class="brand" href="/"><img src="/mark.svg" alt="" width="33" height="33">Webpilot</a><span class="divider"></span><a href="/" class="doctitle">Docs</a><span class="v">v5</span><button class="search">${icon("search")}<span>Search docs</span><kbd>⌘ K</kbd></button><div class="links">${link(pages[1])}${link(pages.find((p) => p.id === "api"))}</div><button class="theme" aria-label="Toggle theme">${icon("moon")}${icon("sun")}</button><a class="github" href="${repo}" aria-label="GitHub">${octicons["mark-github"].toSVG()}<span>GitHub</span>${icon("arrow-up-right")}</a></div></header>`;
  const neighbor = (delta, name) => {
    const p = pages[index + delta];
    return p
      ? `<a href="${p.url}">${delta < 0 ? icon("arrow-left") : ""}<span><small>${name}</small>${escape(p.title)}</span>${delta > 0 ? icon("arrow-right") : ""}</a>`
      : "<span></span>";
  };
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(page.title)} · Webpilot Docs</title><meta name="description" content="${escape(desc)}"><link rel="canonical" href="${origin}${page.url}"><link rel="icon" href="/mark.svg"><meta property="og:title" content="${escape(page.title)} · Webpilot Docs"><meta property="og:description" content="${escape(desc)}"><link rel="preload" href="/inter.woff2" as="font" type="font/woff2" crossorigin><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><script defer src="/app.js"></script></head>
 <body><a class="skip" href="#article">Skip to content</a>${header}
 <div class="layout"><nav aria-label="Documentation">${sidebar}<a href="${repo}">${icon("git-branch")}Source on GitHub${icon("arrow-up-right")}</a></nav>
 <main id="article"><div class="crumb">${escape(page.group)} ${icon("chevron-right")} ${escape(page.title)}</div>
 <article>${page.id === "benchmarks" ? body.replace("</p>", () => "</p>" + comparison()) : body}</article>
 <footer><a href="${page.source.startsWith("website/") ? page.url + "index.md" : repo + "/blob/main/" + page.source}">${icon("file-text")} View source</a><a href="${repo}/issues/new">${icon("message-square")} Report an issue</a></footer>
 <div class="pager">${neighbor(-1, "Previous")}${neighbor(1, "Next")}</div>
 </main>
 <aside><b>On this page</b>${sections.map((h) => `<a href="#${h.id}">${escape(h.title)}</a>`).join("")}<hr><a href="${page.url}index.md">${icon("file-code")} Markdown</a><a href="/llms.txt">${icon("bot")} llms.txt</a></aside></div>
 <dialog aria-label="Search documentation"><div class="query">${icon("search")}<input type="search" autocomplete="off" aria-label="Search docs" placeholder="Find a guide or operation"><button aria-label="Close search">${icon("x")}</button></div><div class="results" aria-live="polite"></div></dialog></body></html>`;
  save(page.url.slice(1) + "index.html", html);
  const markdown = src.replace(/\]\(([^)\s]+)\)/g, (match, href) => {
    if (/^(https?:|#|mailto:)/.test(href)) return match;
    if (href.startsWith("/")) return "](" + origin + href + ")";
    const [file, hash] = href.split("#");
    const target = posix.normalize(
      posix.join(posix.dirname(page.source), file),
    );
    const linked = pageFor(target);
    return (
      "](" +
      (linked ? origin + linked.url : repo + "/blob/main/" + target) +
      (hash ? "#" + hash : "") +
      ")"
    );
  });
  save(
    page.url.slice(1) + "index.md",
    markdown
      .replace(/^:::(?:tabs|end)$/gm, "")
      .replace(/^::: /gm, "### ")
      .replace(
        /^:::demo$/m,
        "[Open the live practice form](" + origin + "/practice/)",
      )
      .replace(
        /^:::cards$/m,
        "[Examples](" + origin + "/examples/) · [API](" + origin + "/api/)",
      ),
  );
}
save(
  "llms.txt",
  "# Webpilot\n\n> Browser automation for apps and AI agents.\n\n" +
    groups
      .map(
        ([name]) =>
          "## " +
          name +
          "\n\n" +
          pages
            .filter((p) => p.group === name)
            .map((p) => "- [" + p.title + "](" + origin + p.url + "index.md)")
            .join("\n"),
      )
      .join("\n\n"),
);
save("search.json", JSON.stringify(search));
save("operations.json", JSON.stringify(schema, null, 2));
for (const [op, value] of Object.entries(schema))
  save("schemas/" + op + ".json", JSON.stringify(value, null, 2));
save(
  "robots.txt",
  "User-agent: *\nAllow: /\nSitemap: " + origin + "/sitemap.xml\n",
);
save(
  "sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${pages.map((p) => "<url><loc>" + origin + p.url + "</loc></url>").join("")}</urlset>`,
);
save(
  "404.html",
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>Page not found · Webpilot</title><link rel="stylesheet" href="/style.css"><main><h1>Page not found</h1><a href="/">Open the Webpilot quickstart</a></main></html>`,
);
for (const name of [
  "mark.svg",
  "theme.js",
  "style.css",
  "app.js",
  "vercel.json",
])
  asset(name);
for (const [font, file] of [
  ["inter", "@fontsource-variable/inter/files/inter-latin-wght-normal"],
  ["plex", "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal"],
])
  cpSync("node_modules/" + file + ".woff2", "public/" + font + ".woff2");
save(
  "licenses.txt",
  [
    "@fontsource-variable/inter",
    "@fontsource/ibm-plex-mono",
    "lucide-static",
    "@primer/octicons",
  ]
    .map((p) => p + "\n" + read("node_modules/" + p + "/LICENSE"))
    .join("\n\n"),
);
console.log(
  "Built",
  pages.length,
  "guides,",
  search.length,
  "search entries and",
  Object.keys(schema).length,
  "operation schemas",
);
