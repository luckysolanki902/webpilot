#!/usr/bin/env node
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { lstat, writeFile } from "node:fs/promises";
import { parse, split } from "./cli/parser.js";
import type { Reply } from "./core/engine.js";
const help = `Webpilot 5 • webpilot --session NAME open URL [--focus words] [--budget 300]
Commands: install, doctor, service, observe, execute, fill_form, parallel_read, drag, gesture, site_call (JSON or --file), site_tools, open, snapshot, click, type, select, check, hover, press, wait, run,
extract, stats, history, cancel, tabs, tab, newtab, closetab, back, forward,
refresh, scroll, screenshot, close.
JSON commands: upload, download, dialog, pdf, network, console, wait_response, route,
pointer, keyboard, resize, media, location, video, trace. Clear rules with unroute.
download and pdf accept --save NEW_FILE. Use --file INPUT.json for large arguments.
install and doctor accept --browser ENGINE and --headed.
--browser chromium|firefox|webkit --device NAME --timezone ZONE --locale LANGUAGE
--geolocation LAT,LON --geolocation-origin ORIGIN --artifacts DIR --allow-routes
playwright [args] | playwright-cli [--standalone] [args] | playwright-mcp [--standalone] [args] (trusted upstream modes)
test [Playwright Test options] | show-report [directory] | show-trace FILE
--allow-mcp-eval enables arbitrary page JavaScript for trusted stdio only.
 Use @id or "name" --role button.
click @2 --expect "Saved"   |   run --file workflow.json
--mcp [--compact] [--native] (stdio) | --mcp-port PORT | --stream (multiplexed JSONL) | --agent (JSONL) | --pipe | --headed`;
class SaveError extends Error {
  constructor(
    readonly status: "failed" | "unconfirmed",
    message: string,
  ) {
    super(message);
  }
}
async function main() {
  const args = process.argv.slice(2);
  // Select the upstream runtime only from the operator's command line.
  // Never reinterpret MCP arguments, sessions or page content as host commands.
  if (
    [
      "playwright",
      "playwright-cli",
      "playwright-mcp",
      "test",
      "show-trace",
      "show-report",
    ].includes(args[0])
  ) {
    const [entry, ...rest] = args;
    const resolve = createRequire(import.meta.url).resolve;
    if (
      (entry === "playwright-cli" || entry === "playwright-mcp") &&
      rest[0] === "--standalone"
    ) {
      // The optional official packages may track a newer release than the
      // stable SDK. Pin the executable name and never install at runtime.
      const isMcp = entry === "playwright-mcp";
      const peer = isMcp ? "@playwright/mcp" : "@playwright/cli";
      let pkg: string;
      try {
        pkg = resolve(peer + "/package.json");
      } catch {
        throw Error(
          "Install " + peer + " alongside webpilot-cli to use --standalone",
        );
      }
      const bin = join(dirname(pkg), isMcp ? "cli.js" : "playwright-cli.js");
      process.argv = [process.execPath, bin, ...rest.slice(1)];
      await import(pathToFileURL(bin).href);
      return;
    }
    const prefix =
      entry === "playwright"
        ? []
        : entry === "playwright-cli"
          ? ["cli"]
          : entry === "playwright-mcp"
            ? ["mcp"]
            : [entry];
    const pkg = resolve("playwright/package.json");
    const cli = join(dirname(pkg), "cli.js");
    process.argv = [process.execPath, cli, ...prefix, ...rest];
    await import(pathToFileURL(cli).href);
    return;
  }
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
  if (on("version") || args[0] === "-V") return console.log("5.4.0");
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
    mcpEval = on("allow-mcp-eval"),
    allowRoutes = on("allow-routes"),
    artifactsDir = take("artifacts"),
    browser = take("browser"),
    device = take("device"),
    timezoneId = take("timezone"),
    locale = take("locale"),
    coords = take("geolocation"),
    geolocationOrigin = take("geolocation-origin"),
    viewport = take("viewport"),
    timeout = take("timeout");
  if (
    browser &&
    browser !== "chromium" &&
    browser !== "firefox" &&
    browser !== "webkit"
  )
    throw Error("Invalid browser");
  if (args.length === 1 && ["install", "doctor"].includes(args[0])) {
    return (await import("./setup.js")).setup(
      args[0] === "install",
      browser as import("./core/browser.js").BrowserOptions["browser"],
      headed,
    );
  }
  if (mcpEval && (!mcp || port || session || serve))
    throw Error("Use --allow-mcp-eval only with local --mcp");
  if (
    port &&
    (allowRoutes ||
      artifactsDir ||
      device ||
      browser ||
      coords ||
      locale ||
      timezoneId ||
      geolocationOrigin)
  )
    throw Error("Local browser settings require stdio");
  if (viewport && !/^\d+x\d+$/.test(viewport)) throw Error("Invalid viewport");
  if (coords && !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(coords))
    throw Error("Invalid geolocation");
  const [latitude, longitude] = (coords ?? "").split(",").map(Number);
  const [width, height] = (viewport ?? "").split("x").map(Number);
  if (timeout && !/^[1-9]\d{0,4}$/.test(timeout))
    throw Error("Invalid timeout");
  const options = {
    headed,
    allowEval: mcpEval || (!session && !serve && !mcp && !port && allowEval),
    allowRoutes,
    artifactsDir,
    browser: browser as import("./core/browser.js").BrowserOptions["browser"],
    device,
    timezoneId,
    locale,
    geolocation: coords ? { latitude, longitude } : undefined,
    geolocationOrigin,
    viewport: viewport ? { width, height } : undefined,
    timeout: timeout ? Number(timeout) : undefined,
    // A detached session has no terminal. Its foreground client installs.
    autoInstall: !serve && !port,
  };
  // Never overwrite. The path stays out of the message because output is
  // often forwarded to agents and logs.
  async function save(file: string, base64: string) {
    try {
      await writeFile(file, Buffer.from(base64, "base64"), {
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      throw new SaveError(
        "unconfirmed",
        (error as NodeJS.ErrnoException).code === "EEXIST"
          ? "Action completed. Could not save file because it already exists. Choose a new filename and check state before retrying."
          : "Action completed. Could not save file. Check path and state before retrying.",
      );
    }
  }
  async function print(r: Reply, file?: string) {
    if (r.image && file) {
      await save(file, r.image);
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
    let destination: string | undefined;
    if (["download", "pdf"].includes(a[0]) && a.includes("--save")) {
      const pair = a.splice(a.indexOf("--save"), 2);
      destination = pair[1];
      if (!destination || destination.startsWith("--"))
        throw Error("Missing output path");
    }
    const cmd = parse(a);
    const output = destination ?? file;
    // Check first so a name clash cannot cost a download click or a print.
    if (
      output &&
      (await lstat(output).then(
        () => true,
        () => false,
      ))
    )
      throw new SaveError(
        "failed",
        "Could not save. Output file already exists. Choose a new filename. No action performed.",
      );
    if (destination) cmd.includeBase64 = true;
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
        "dialog",
        "upload",
        "pdf",
        "download",
        "wait_response",
      ].includes(String(cmd.op))
    )
      cmd.timeout = Number(timeout);
    const reply = await request(cmd);
    if (destination && reply.status === "verified") {
      const { base64, ...metadata } = JSON.parse(reply.text);
      if (typeof base64 !== "string") throw Error("Artifact missing");
      await save(destination, base64);
      reply.text = JSON.stringify(metadata);
    }
    await print(reply, file);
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
        ...(allowRoutes ? ["--allow-routes"] : []),
        ...Object.entries({
          browser,
          device,
          timezone: timezoneId,
          locale,
          geolocation: coords,
          "geolocation-origin": geolocationOrigin,
          artifacts: artifactsDir,
        }).flatMap(([flag, value]) => (value ? ["--" + flag, value] : [])),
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
      } catch (error) {
        await print(
          error instanceof SaveError
            ? { status: error.status, text: error.message }
            : { status: "failed", text: "Invalid command" },
        );
      }
      if (terminal) rl.prompt();
    }
  } finally {
    await engine.close();
  }
}
main().catch((e) => {
  console.error(
    e instanceof SyntaxError ? "Invalid JSON arguments" : e.message,
  );
  process.exitCode = 1;
});
