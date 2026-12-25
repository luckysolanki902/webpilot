import { readFileSync, writeFileSync } from "node:fs";
import { report, stats } from "./score.mjs";
const dir = process.argv[2];
if (!dir) throw Error("Supply a run directory");
const [meta, nav, forms] = ["meta", "navigation", "forms"].map((n) =>
  JSON.parse(readFileSync(dir + "/" + n + ".json", "utf8")),
);
report(meta, nav, forms);
const data = JSON.stringify({ meta, nav, forms }).replaceAll("<", "\\u003c");
writeFileSync(
  dir + "/explore.html",
  `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Webpilot • Browser benchmark explorer</title>
<style>
*{box-sizing:border-box}body{background:#0c0e19;color:#f5f6ff;font:16px/1.55 system-ui;margin:0}
main{max-width:1010px;margin:auto;padding:45px 5vw}header{color:#b1ff75;font:600 14px monospace;letter-spacing:2px}
h1{font-size:clamp(32px,5vw,64px);line-height:1.08;letter-spacing:-.05em;margin:22px 0}
p,small{color:#b6c1d9}small{display:block;overflow-wrap:anywhere}a{color:#b1ff75}
nav{display:flex;flex-wrap:wrap;gap:12px;margin:24px 0}label{flex:1;min-width:165px;color:#b6c1d9}
select{display:block;width:100%;margin-top:6px;font:inherit;color:white;background:#1d2238;border:1px solid #414760;border-radius:10px;padding:11px}
section{background:#171b2d;padding:22px;border-radius:18px}
article{margin:12px 0 24px}article:last-child{margin-bottom:8px}b{float:right;color:#c9d3ff}i{display:block;background:#282e46;border-radius:4px;margin-top:10px}
em{display:block;background:#a3adff;height:13px;border-radius:4px}article:first-child em{background:#b1ff75}
details{margin:22px 0}summary{cursor:pointer}div{overflow-x:auto}table{width:100%;text-align:left;white-space:nowrap;border-collapse:collapse}td,th{padding:10px;border-bottom:1px solid #383d54}
</style><main>
<header>WEBPILOT / BENCHMARK EXPLORER</header>
<h1>Four browser clients.<br>Six public sites.</h1>
<p id="summary"></p>
<nav><label>Task<select id="suite"><option value="nav">Navigation</option><option value="forms">Form filling</option></select></label>
<label>Site<select id="site"></select></label>
<label>Measure<select id="metric"><option value="3">Reply tokens</option><option value="4">Control tokens</option><option value="1">Median time</option><option value="2">p95 time</option><option value="5">Tool calls</option></select></label></nav>
<section aria-live="polite" id="chart"></section>
<p id="note"></p>
<p>Pass counts include failures. The chart uses successful attempts only. Each site has few samples, so p95 can be a single slow request. Compare clients within one run.</p>
<details><summary>Inspect every selected trial</summary><div><table><thead><tr><th>Client</th><th>Target</th><th>Round</th><th>Result</th><th>ms</th><th>Reply</th><th>Control</th><th>Calls</th></tr></thead><tbody id="rows"></tbody></table></div></details>
<small id="env"></small><p><a href="https://github.com/luckysolanki902/webpilot/tree/main/bench">Method and rerun instructions</a> · <a href="https://github.com/luckysolanki902/webpilot/issues/new?template=benchmark.yml">Share a replication</a></p></main>
<script>
const data=${data};
${stats.toString()}
const get=id=>document.getElementById(id),m=data.meta;
const sites={Login:"Quotes to Scrape",Travel:"Books to Scrape",Checkboxes:"The Internet","Get started":"Playwright docs",Selenium:"Selenium",HTTPBin:"HTTPBin"};
get("summary").textContent=m.rounds+" rounds per site · "+(data.nav.length+data.forms.length)+" scripted trials · "+m.started.slice(0,10);
get("env").textContent=Object.entries(m.versions).map(([n,v])=>n+" "+v).join(" · ")+" | "+m.chromium+" · "+m.os+" "+m.arch+" · "+m.node+" | "+m.commit+(m.dirty?" (modified)":"");
function node(tag,text,parent){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el}
function update(){
const rows=data[get("suite").value].filter(r=>!get("site").value||get("site").value===r.label), k=+get("metric").value;
const series=["Webpilot","Playwright MCP","Playwright CLI","Agent Browser"].map(name=>[name,stats(rows.filter(r=>r.name===name))]);
const max=Math.max(1,...series.map(([,a])=>Number(a[k])||0));
get("chart").replaceChildren();
for(const [name,a] of series){
const bar=node("article",name,get("chart"));
node("b",a[k]+(k<3?" ms":""),bar);node("small",a[0]+" passed",bar);
node("em","",node("i","",bar)).style.width=((Number(a[k])||0)*100/max)+"%";
}
get("note").textContent=["","Median elapsed time from navigation to verification. Browser launch excluded.","Nearest-rank 95th percentile from navigation to verification.","Median text tokens captured by the harness, including selected lines from file-backed snapshots. Excludes prompts, images and tool schemas.","Median tokens in just the matched link or textbox lines. This excludes confirmation and all surrounding context.","Median client calls including verification. One call may perform several actions."][k];
get("rows").replaceChildren();
for(const r of rows){const tr=node("tr","",get("rows"));for(const v of [r.name,r.label,r.round,r.pass?"Pass":"Failed / "+r.stage,r.ms,r.tokens,r.controlTokens??"—",r.calls])node("td",v,tr)}
}
function choose(){get("site").replaceChildren(new Option("All sites",""));for(const l of new Set(data[get("suite").value].map(r=>r.label)))get("site").add(new Option(sites[l],l));update()}
get("suite").onchange=choose;get("metric").onchange=get("site").onchange=update;choose()
</script></html>`,
);
