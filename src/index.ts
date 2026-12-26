#!/usr/bin/env node
import { createInterface } from "node:readline";
import { writeFile } from "node:fs/promises";
import { parse, split } from "./cli/parser.js";
import type { Reply } from "./core/engine.js";
const help = `Webpilot 5 • webpilot --session NAME open URL [--focus words] [--budget 300]
Commands: install, doctor, service, observe, execute, fill_form, parallel_read, drag, gesture, site_call (JSON or --file), site_tools, open, snapshot, click, type, select, check, hover, press, wait, run,
extract, stats, history, cancel, tabs, tab, newtab, closetab, back, forward,
refresh, scroll, screenshot, close. Use @id or "name" --role button.
click @2 --expect "Saved"   |   run --file workflow.json
--mcp [--compact] [--native] (stdio) | --mcp-port PORT | --stream (multiplexed JSONL) | --agent (JSONL) | --pipe | --headed`;
async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["install", "doctor"].includes(args[0]))
    return (await import("./setup.js")).setup(args[0] === "install");
  if (args.length === 1 && args[0] === "service")
    return (await import("./service.js")).startService();
  const on = (key: string) => {
    const i = args.indexOf("--" + key);
    if (i < 0) return false;
    args.splice(i, 1);
    return true;
  };
  const take = (key: string) => {
    const i = args.indexOf("--" + key);
    if (i < 0) return;
    const value = args[i + 1];
    if (!value) throw Error("Missing " + key);
    args.splice(i, 2);
    return value;
  };
  if (on("version") || args[0] === "-V") return console.log("5.0.0");
  if (on("help") || args[0] === "help") return console.log(help);
  const session = take("session"),
    serve = take("serve"),
    headed = on("headed"),
    live = on("stream"),
    json = on("agent"),
    pipe = on("pipe"),
    port = take("mcp-port"),
    mcp = on("mcp"),
    native = on("native"),
    compact = on("compact"),
    allowEval = on("allow-eval"),
    viewport = take("viewport"),
    timeout = take("timeout");
  const [width, height] = (viewport ?? "1440x900").split("x").map(Number);
  if (timeout && !/^[1-9]\d{0,4}$/.test(timeout))
    throw Error("Invalid timeout");
  const options = {
    headed,
    allowEval: !session && !serve && !mcp && !port && allowEval,
    viewport: { width, height },
    timeout: timeout ? Number(timeout) : undefined,
  };
  async function print(r: Reply, file?: string) {
    if (r.image && file) {
      await writeFile(file, Buffer.from(r.image, "base64"), { flag: "wx" });
      r = { status: "ok", text: "Saved PNG" };
    }
    console.log(
      json
        ? JSON.stringify(r)
        : [r.status === "ok" ? "" : r.status, r.text]
            .filter(Boolean)
            .join(": "),
    );
    if (["failed", "unconfirmed"].includes(r.status)) process.exitCode = 1;
  }
  async function command(
    a: string[],
    request: (cmd: Record<string, unknown>) => Promise<Reply>,
  ) {
    if (a[0] === "help") return console.log(help);
    const file = ["ss", "screenshot"].includes(a[0])
      ? (a.splice(1, 1)[0] ?? "screenshot.png")
      : undefined;
    const cmd = parse(a);
    if (
      timeout &&
      [
        "click",
        "check",
        "press",
        "navigate",
        "type",
        "wait",
        "hover",
        "select",
      ].includes(String(cmd.op))
    )
      cmd.timeout = Number(timeout);
    await print(await request(cmd), file);
  }
  if (native && (!mcp || port || session || serve || live))
    throw Error("Use --native with stdio --mcp only");
  if (live && (session || mcp || port || serve || json || pipe || args.length))
    throw Error("Use --stream alone with browser options");
  if (session) {
    const { send } = await import("./cli/session.js");
    return command(args, (cmd) =>
      send(session, cmd, [
        ...(headed ? ["--headed"] : []),
        ...(viewport ? ["--viewport", viewport] : []),
      ]),
    );
  }
  const { Engine } = await import("./core/engine.js");
  const engine = new Engine(options);
  if (serve) return (await import("./cli/session.js")).serve(serve, engine);
  if (port || mcp) {
    const transport = await import("./mcp/server.js");
    if (port) {
      transport
        .http(process.env.WEBPILOT_TOKEN ?? "", compact)
        .listen(Number(port), "127.0.0.1");
      return;
    }
    return transport.stdio(engine, compact, native);
  }
  const request = (cmd: Record<string, unknown>) => engine.request(cmd);
  try {
    if (live) {
      const { stream } = await import("./core/stream.js");
      const input = createInterface({ input: process.stdin, terminal: false });
      const stop = () => {
        engine.cancel();
        input.close();
      };
      process.once("SIGINT", stop);
      try {
        await stream(
          engine,
          input,
          (line) =>
            new Promise((resolve, reject) =>
              process.stdout.write(line + "\n", (error) =>
                error ? reject(error) : resolve(),
              ),
            ),
        );
      } finally {
        process.off("SIGINT", stop);
        input.close();
      }
      return;
    }
    if (args.length) await command(args, request);
    if (args.length && !pipe && !json && !process.stdin.isTTY) return;
    const terminal = Boolean(process.stdin.isTTY && !json && !pipe);
    const rl = createInterface({
      input: process.stdin,
      output: terminal ? process.stdout : undefined,
      terminal,
      prompt: "wp › ",
    });
    if (terminal) {
      console.log("Webpilot 5 • type help or exit");
      rl.prompt();
    }
    rl.on("SIGINT", () => {
      engine.cancel();
      rl.close();
    });
    for await (const line of rl) {
      try {
        if (["exit", "quit", "q"].includes(line.trim())) break;
        if (line.trim().startsWith("{"))
          await print(await request(JSON.parse(line)));
        else if (line.trim()) await command(split(line), request);
      } catch {
        await print({ status: "failed", text: "Invalid command" });
      }
      if (terminal) rl.prompt();
    }
  } finally {
    await engine.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
