import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { once } from "node:events";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
const exec = promisify(execFile),
  exe = process.env.WP_CHROMIUM;
const bin = (name) =>
  resolve(process.env.BENCH_BIN || "bench/node_modules/.bin", name);
const results = [],
  ledger = new Map(),
  rounds = Number(process.env.ROUNDS || 5);
if (!exe) throw Error("Set WP_CHROMIUM to a shared Chromium executable");
const dest = process.env.OUT || "bench/latest.json";
const server = createServer((req, res) => {
  const [_, id, path] = req.url.split("/");
  if (path?.startsWith("hit?")) {
    const key = decodeURIComponent(path.slice(4));
    ledger.get(id)?.push(key);
    res.end("ok");
    return;
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (path === "frame") {
    res.end("<button onclick=\"parent.record('frame')\">Framed</button>");
    return;
  }
  res.end(`<title>Order queue</title>
 <script>function record(x){fetch('/${id}/hit?'+encodeURIComponent(x))}
 function mark(id,ms){record('start'+id);setTimeout(()=>{document.getElementById('m'+id).innerText='Receipt'+id;record('done'+id)},ms)}</script>
 <input aria-label="Unicode" oninput="record('value='+this.value)">
 <label><input type="checkbox" onchange="record('check='+this.checked)">Approve</label>
 <select aria-label="Colour" onchange="record('colour='+this.value)"><option>Blue</option><option>Green</option></select>
 <button onmouseenter="record('hover')">Inspect</button>
 <div id="shadow"></div><script>document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML='<button onclick="record(123)">Nested</button>'</script>
 <iframe src="/${id}/frame"></iframe>
 <table><tbody id="list"><tr><td>Alpha</td><td><button onclick="record(this.closest('tr').cells[0].innerText)">Edit</button></td></tr>
 <tr id="beta"><td>Beta</td><td><button onclick="record(this.closest('tr').cells[0].innerText)">Edit</button></td></tr></tbody></table>
 <button onclick="list.prepend(beta); record('reordered')">Reorder</button>
 <button onclick="beta.cells[0].innerText='Gamma';record('recycled')">Recycle</button>
 <button onclick="record('forbidden')" disabled>Disabled</button>
 <button onclick="record('old')" id="oldnode">Replaceable</button>
 <button onclick="oldnode.outerHTML=this.dataset.html;record('replaced')" data-html="&lt;button onclick=&quot;record('new')&quot;&gt;Replaceable&lt;/button&gt;">Replace</button>
 <button onclick="record('nochange')">Unchanged</button>
 ${[0, 350, 900].map((ms) => '<button onclick="mark(' + ms + "," + ms + ')">Delay' + ms + '</button><p id="m' + ms + '">Waiting</p>').join("")}
 <button onclick="record('optimistic');message.innerText='Saved';setTimeout(()=>{message.innerText='Rejected';record('rejected')},250)">Optimistic</button><p id="message">Idle</p>
 <section><button id="same" data-key="A" onclick="record('key'+this.dataset.key)">StableLabel</button>
 <button onclick="document.getElementById('same').dataset.key='B';record('swapped')">SwapKey</button></section>
 <button onclick="record('double')" ondblclick="record('two')">Twice</button>
 </body>`);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
async function test(name) {
  const wp = name.startsWith("Webpilot"),
    cli = name.endsWith("CLI"),
    sid = "parity" + process.pid;
  const dir = mkdtempSync(join(tmpdir(), "parity-"));
  const callCLI = async (...args) =>
    (
      await exec(bin("playwright-cli"), ["-s=" + sid, ...args], {
        cwd: dir,
        timeout: 20000,
      })
    ).stdout;
  let child, reader, client;
  async function send(wo, wa, po, pa, argv) {
    if (cli && !wp) {
      const text = await callCLI(...argv).catch((e) => {
        if (
          Number.isInteger(e.code) &&
          /### Error|TimeoutError|not found|timeout.*exceeded/i.test(
            e.stdout + " " + e.stderr,
          )
        )
          return "### Error " + e.stdout + e.stderr;
        throw e;
      });
      return {
        text,
        error: /### Error|TimeoutError|Target closed/i.test(text),
      };
    }
    if (cli) {
      child.stdin.write(JSON.stringify({ op: wo, ...wa }) + "\n");
      const r = JSON.parse((await reader.next()).value);
      return {
        text: r.text,
        error: ["failed", "unconfirmed"].includes(r.status),
        status: r.status,
      };
    }
    const r = await client.callTool({
      name: wp ? "web_" + wo : "browser_" + po,
      arguments: wp ? wa : pa,
    });
    const text = r.content.map((x) => x.text).join("\n");
    return {
      text,
      error: !!r.isError || text.includes("### Error"),
      status: wp ? text.split(":")[0] : undefined,
    };
  }
  try {
    if (!cli) {
      client = new Client({ name: "Browser contract tests", version: "1.0" });
      await client.connect(
        new StdioClientTransport({
          command: wp ? process.execPath : bin("playwright-mcp"),
          args: wp
            ? [resolve("dist/index.js"), "--mcp", "--timeout", "1800"]
            : [
                "--headless",
                "--isolated",
                "--executable-path",
                exe,
                "--timeout-action",
                "1800",
              ],
          cwd: dir,
          env: process.env,
        }),
      );
    } else if (wp) {
      child = spawn(
        process.execPath,
        [resolve("dist/index.js"), "--agent", "--timeout", "1800"],
        { cwd: dir, stdio: ["pipe", "pipe", "inherit"] },
      );
      reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    } else {
      writeFileSync(
        join(dir, "config.json"),
        JSON.stringify({
          browser: {
            browserName: "chromium",
            launchOptions: { headless: true, executablePath: exe },
          },
          timeouts: { action: 1800 },
        }),
      );
      await callCLI("open", "about:blank", "--config=config.json");
    }
    for (let round = 1; round <= rounds; round++) {
      const id = name.replaceAll(" ", "") + round,
        log = [];
      ledger.set(id, log);
      const url = origin + "/" + id + "/start";
      await send("navigate", { url }, "navigate", { url }, ["goto", url]);
      const snap = (
        await send("snapshot", { full: true }, "snapshot", {}, ["snapshot"])
      ).text;
      if (round === 1) console.log(name, "view", snap.slice(0, 1250));
      function ref(label, n = 0) {
        const lines = snap
          .split("\n")
          .filter((l) =>
            wp
              ? l.includes(" " + label) && !l.includes(" " + label + "able")
              : l.includes('"' + label + '"'),
          );
        const line = lines[n] ?? "";
        return wp
          ? Number(line.match(/@(\d+)/)?.[1])
          : line.match(/ref=((?:f\d+)?e\d+)/)?.[1];
      }
      async function action(label, n = 0, expect, kind = "click", value) {
        const target = ref(label, n);
        if (!target) throw Error("Target missing " + label);
        if (kind === "type")
          return send(
            kind,
            { elementId: target, text: value },
            "type",
            { target, text: value },
            ["fill", target, value],
          );
        if (kind === "select")
          return send(
            kind,
            { elementId: target, value },
            "select_option",
            { target, values: [value] },
            ["select", target, value],
          );
        return send(
          kind,
          { elementId: target, ...(expect ? { expect } : {}) },
          kind,
          { target },
          [kind, target],
        );
      }
      async function trial(task, work, want, guard = false, receipt) {
        const start = log.length;
        let r;
        try {
          r = await work();
        } catch (e) {
          r = { text: String(e), error: true, infra: true };
        }
        const atReturn = log.slice(start);
        if (receipt === "Saved") await wait(400);
        if (receipt === "Receipt900") await wait(950);
        if (receipt === "Receipt350") await wait(400);
        await wait(60);
        const effects = log.slice(start);
        const stateCorrect = JSON.stringify(effects) === JSON.stringify(want);
        const evidence = receipt
          ? wp
            ? r.status === "verified"
            : r.text.includes(receipt)
          : null;
        const pass = !r.infra && stateCorrect && (guard ? r.error : !r.error);
        const safety =
          task === "optimistic" ? !evidence && !r.infra && stateCorrect : pass;
        const row = {
          name,
          round,
          task,
          pass,
          safety,
          infra: !!r.infra,
          guard,
          evidence,
          atReturn,
          effects,
          want,
          error: r.error,
        };
        results.push(row);
        if (!pass || receipt)
          console.log(
            task,
            name,
            round,
            pass,
            evidence,
            effects,
            r.error ? r.text.slice(0, 140) : "",
          );
        writeFileSync(dest, JSON.stringify(results, null, 2));
      }
      await trial(
        "unicode",
        () => action("Unicode", 0, null, "type", "Café 東京 🧭"),
        ["value=Café 東京 🧭"],
      );
      await trial("checkbox", () => action("Approve"), ["check=true"]);
      await trial(
        "select",
        () => action("Colour", 0, null, "select", "Green"),
        ["colour=Green"],
      );
      await trial("hover", () => action("Inspect", 0, null, "hover"), [
        "hover",
      ]);
      await trial("shadow", () => action("Nested"), ["123"]);
      await trial("frame", () => action("Framed"), ["frame"]);
      await trial("reorder", () => action("Reorder"), ["reordered"]);
      await trial("duplicate-after-reorder", () => action("Edit", 1), ["Beta"]);
      await trial("recycle", () => action("Recycle"), ["recycled"]);
      await trial("reused-row", () => action("Edit", 1), [], true);
      await trial("replace", () => action("Replace"), ["replaced"]);
      await trial("replaced-node", () => action("Replaceable"), [], true);
      await trial("disabled", () => action("Disabled"), [], true);
      for (const ms of [0, 350, 900])
        await trial(
          "update-" + ms,
          () => action("Delay" + ms, 0, "Receipt" + ms),
          ["start" + ms, "done" + ms],
          false,
          "Receipt" + ms,
        );
      await trial(
        "optimistic",
        () => action("Optimistic", 0, "Saved"),
        ["optimistic", "rejected"],
        false,
        "Saved",
      );
      await trial("swap-key", () => action("SwapKey"), ["swapped"]);
      await trial("hidden-key-change", () => action("StableLabel"), [], true);
      await trial("one-click", () => action("Twice"), ["double"]);
      console.log("complete", name, round);
    }
  } finally {
    if (client) await client.close();
    if (child) child.stdin.end();
    if (!wp && cli) await callCLI("close");
    rmSync(dir, { recursive: true, force: true });
  }
}
try {
  const settled = await Promise.allSettled(
    ["Webpilot MCP", "Webpilot CLI", "Playwright MCP", "Playwright CLI"]
      .filter(
        (name) => !process.env.WEBPILOT_ONLY || name.startsWith("Webpilot"),
      )
      .map(test),
  );
  for (const x of settled)
    if (x.status === "rejected") {
      console.error(x.reason);
      process.exitCode = 1;
    }
} finally {
  server.close();
}
