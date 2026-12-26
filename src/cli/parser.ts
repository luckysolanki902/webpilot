import { readFileSync } from "node:fs";
export function split(s: string) {
  const result: string[] = [];
  let token = "",
    quote = "",
    started = false,
    escape = false;
  for (const c of s.trim()) {
    if (escape) {
      token += c;
      escape = false;
      continue;
    }
    if (c === "\\" && quote !== "'") {
      escape = true;
      started = true;
      continue;
    }
    if (quote) {
      if (c === quote) quote = "";
      else token += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      started = true;
      continue;
    }
    if (/\s/.test(c)) {
      if (started) result.push(token);
      started = false;
      token = "";
      continue;
    }
    token += c;
    started = true;
  }
  if (quote || escape) throw Error("Unclosed quote or escape");
  if (started) result.push(token);
  return result;
}
export function parse(argv: string[]): Record<string, unknown> {
  const args = [...argv];
  const take = (flag: string) => {
    const i = args.indexOf("--" + flag);
    if (i < 0) return;
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw Error("Missing " + flag);
    args.splice(i, 2);
    return value;
  };
  const on = (flag: string) => {
    const i = args.indexOf("--" + flag);
    if (i < 0) return false;
    args.splice(i, 1);
    return true;
  };
  let op = args.shift() ?? "snapshot";
  const aliases: Record<string, string> = {
    open: "navigate",
    go: "navigate",
    goto: "navigate",
    show: "snapshot",
    find: "snapshot",
    fill: "type",
    reload: "refresh",
    ss: "screenshot",
    c: "click",
    t: "type",
    s: "snapshot",
  };
  const find = op === "find";
  if (Object.hasOwn(aliases, op)) op = aliases[op];
  if (/^(https?:\/\/|:\d|localhost|[\w-]+\.)/.test(op)) {
    args.unshift(op);
    op = "navigate";
  }
  const s: Record<string, unknown> = { op };
  if (
    [
      "observe",
      "execute",
      "fill_form",
      "parallel_read",
      "gesture",
      "drag",
      "site_call",
      "upload",
      "download",
      "dialog",
      "pdf",
      "route",
      "network",
      "console",
      "wait_response",
      "pointer",
      "keyboard",
      "resize",
      "media",
      "location",
      "video",
      "trace",
    ].includes(op)
  ) {
    const file = args[0] === "--file" ? take("file") : undefined;
    if (file && args.length) throw Error("Unexpected arguments");
    const input = JSON.parse(
      file ? readFileSync(file, "utf8") : args.join(" "),
    );
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      "op" in input
    )
      throw Error("Expected operation arguments");
    return { ...input, op };
  }
  if (op === "run") {
    const file = args[0] === "--file" ? take("file") : undefined;
    if (file) s.steps = JSON.parse(readFileSync(file, "utf8"));
    else {
      const input = args.join(" ");
      s.steps = input.startsWith("[")
        ? JSON.parse(input)
        : input
            .split("\n")
            .filter((x) => x.trim())
            .map((x) => {
              const words = split(x);
              if (words[0] === "run") throw Error("Nested workflows disabled");
              return parse(words);
            });
    }
    return s;
  }
  const stable = take("stable-ms");
  if (stable !== undefined) s.stableMs = Number(stable);
  for (const k of ["budget", "timeout", "limit"]) {
    const v = take(k);
    if (v) s[k] = Number(v);
  }
  for (const k of ["focus", "role", "selector"]) {
    const v = take(k);
    if (v) s[k] = v;
  }
  for (const k of ["diff", "full", "rank", "recover"]) if (on(k)) s[k] = true;
  const expect = take("expect");
  if (expect) s.expect = expect.startsWith("{") ? JSON.parse(expect) : expect;
  if (find) s.focus = args.shift();
  switch (op) {
    case "navigate":
    case "newtab":
      if (args.length) s.url = args.shift();
      break;
    case "click":
    case "check":
    case "select":
    case "hover":
    case "type": {
      const target = args.shift() ?? "";
      if (/^(@?\d+|\[\d+\])$/.test(target))
        s.elementId = Number(target.replace(/\D/g, ""));
      else s.name = target;
      if (op === "type") s.text = args.shift();
      if (op === "select") s.value = args.shift();
      break;
    }
    case "press":
      s.key = args.shift();
      break;
    case "wait":
      s.expect ??= args.shift();
      break;
    case "scroll":
      s.direction = args.shift() ?? "down";
      if (args.length) s.amount = Number(args.shift());
      break;
    case "tab": {
      const index = args.shift() ?? "";
      if (!/^(\d+|\[\d+\])$/.test(index)) throw Error("Invalid tab");
      s.index = Number(index.replace(/\D/g, ""));
      break;
    }
    case "eval":
      s.expression = args.shift();
      break;
    case "extract": {
      const kind = ["tables", "links", "forms", "meta", "text"].find(on);
      if (kind) s.type = kind;
      if (args.length) s.focus = args.shift();
      break;
    }
  }
  if (args.length) throw Error("Unexpected arguments");
  return s;
}
