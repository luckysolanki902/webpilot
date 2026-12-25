import { readFileSync } from "node:fs";
import { resolve } from "node:path";
export const forms = [
  [
    "https://www.selenium.dev/selenium/web/web-form.html",
    "Selenium",
    [
      ["Text input", "my-text", "Pilot"],
      ["Textarea", "my-textarea", "Draft"],
    ],
  ],
  [
    "https://httpbin.org/forms/post",
    "HTTPBin",
    [
      ["Customer name:", "custname", "Pilot"],
      ["Telephone:", "custtel", "5550101"],
      ["E-mail address:", "custemail", "test@example.org"],
    ],
  ],
];
export async function formTrial(
  name,
  [url, label, fields],
  round,
  { clients, cli, agent, tok, dir },
) {
  const wp = name.startsWith("Webpilot"),
    ab = name === "Agent Browser",
    call = clients[name];
  const start = performance.now();
  let calls = 0,
    tokens = 0,
    openMs,
    controlTokens,
    stage = "navigate",
    pass = false;
  async function read(promise) {
    calls++;
    const t = await promise;
    tokens += tok(t);
    if (t.includes("### Error")) throw Error("returned error");
    return t;
  }
  try {
    let snap = await read(
      wp
        ? call("web_navigate", { url, full: true, timeout: 20000 })
        : ab
          ? agent("open", url)
          : call
            ? call("browser_navigate", { url })
            : cli("goto", url),
    );
    if (ab) snap = await read(agent("snapshot", "-i"));
    const file = snap.match(/\[Snapshot\]\(([^)]+)\)/)?.[1];
    if (file) {
      const local = resolve(dir, file);
      if (!local.startsWith(dir + "/")) throw Error();
      snap = readFileSync(local, "utf8")
        .split("\n")
        .filter((l) => fields.some(([text]) => l.includes(text)))
        .join("\n");
      tokens += tok(snap);
    }
    openMs = Math.round(performance.now() - start);
    stage = "locate";
    const controls = [];
    const refs = fields.map(([text]) => {
      const line = snap
        .split("\n")
        .find((l) => l.includes("textbox") && l.includes(text));
      const id =
        line?.match(/\[ref=((?:f\d+)?e\d+)\]/)?.[1] ??
        line?.match(/@(\d+) /)?.[1];
      if (!id) throw Error("missing " + text + " " + snap.slice(0, 250));
      controls.push(line.trim());
      return id;
    });
    controlTokens = tok(controls.join("\n"));
    stage = "fill";
    if (wp) {
      const result = await read(
        call("web_fill_form", {
          groups: [
            {
              fields: fields.map(([, , value], i) => ({
                elementId: +refs[i],
                value,
              })),
            },
          ],
        }),
      );
      if (!result.startsWith("verified:")) throw Error("no receipt");
    } else if (call)
      await read(
        call("browser_fill_form", {
          fields: fields.map(([name, , value], i) => ({
            target: refs[i],
            name,
            type: "textbox",
            value,
          })),
        }),
      );
    else
      for (let i = 0; i < fields.length; i++)
        await read(
          ab
            ? agent("fill", "@" + refs[i], fields[i][2])
            : cli("fill", refs[i], fields[i][2]),
        );
    stage = "verify";
    if (wp) {
      const reply = await read(
        call("web_run", {
          steps: fields.map(([, , value], i) => ({
            op: "wait",
            expect: { field: +refs[i], value },
            timeout: 1500,
          })),
        }),
      );
      pass =
        reply.split("\n").filter((l) => l.includes("wait verified")).length ===
        fields.length;
    } else {
      const expr =
        JSON.stringify(fields.map(([, key, value]) => [key, value])) +
        '.every(([key,value])=>document.getElementsByName(key)[0]?.value===value)?"ALL_CORRECT":"WRONG"';
      const result = await read(
        ab
          ? agent("eval", expr)
          : call
            ? call("browser_evaluate", { function: "()=>" + expr })
            : cli("eval", "()=>" + expr),
      );
      pass = result.split("\n").some((l) => /^"?ALL_CORRECT"?$/.test(l.trim()));
    }
  } catch (e) {
    console.error(name, label, stage, String(e).slice(0, 220));
  }
  return {
    name,
    label,
    round,
    pass,
    ms: Math.round(performance.now() - start),
    openMs,
    controlTokens,
    calls,
    tokens,
    stage,
  };
}
