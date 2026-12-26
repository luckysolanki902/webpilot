import { createConnection, createServer } from "node:net";
import { mkdirSync, lstatSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Engine, Reply } from "../core/engine.js";
import {
  installAllowed,
  installChromium,
  LaunchError,
} from "../core/browser.js";
const maxRequest = 6 * 1024 * 1024;
export function socket(name: string) {
  if (!/^[a-z0-9_-]{1,24}$/i.test(name) || !process.getuid)
    throw Error("Use a short local session name on Unix");
  const dir = join(tmpdir(), "wp2-" + process.getuid());
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077)
    throw Error("Unsafe session directory");
  return join(dir, name + ".sock");
}
export function serve(name: string, engine: Engine) {
  const timer = setTimeout(() => void close(), 600000).unref();
  async function close() {
    engine.cancel();
    server.close();
    await engine.close();
  }
  const server = createServer({ allowHalfOpen: true }, (client) => {
    timer.refresh();
    client.setEncoding("utf8");
    client.on("error", () => {});
    let data = "";
    client.on("data", (s) => {
      data += s;
      if (data.length > maxRequest) client.destroy();
    });
    client.setTimeout(90000, () => client.destroy());
    client.on("end", async () => {
      try {
        const cmd = JSON.parse(data);
        if (["eval", "source"].includes(cmd.op)) throw Error();
        if (cmd.op === "cancel") engine.cancel();
        const result =
          cmd.op === "cancel"
            ? { status: "ok", text: "Cancellation requested" }
            : await engine.request(cmd);
        client.end(JSON.stringify({ ...result, missing: engine.missing }));
        if (cmd.op === "close") await close();
      } catch {
        client.end(
          JSON.stringify({ status: "failed", text: "Invalid request" }),
        );
      }
    });
  });
  server.listen(socket(name));
  process.on("SIGTERM", () => void close());
}
export async function send(
  name: string,
  cmd: Record<string, unknown>,
  flags: string[],
) {
  const wire = JSON.stringify(cmd);
  if (wire.length > maxRequest)
    throw Error("Session request exceeds 6 MiB. No action sent.");
  const address = socket(name);
  const exchange = () =>
    new Promise<Reply & { missing?: Engine["missing"] }>((resolve, reject) => {
      const c = createConnection(address);
      c.setEncoding("utf8");
      let response = "";
      c.once("connect", () => c.end(wire));
      c.on("data", (chunk) => (response += chunk));
      c.on("error", reject);
      c.on("end", () => {
        try {
          resolve(JSON.parse(response));
        } catch {
          reject(Error("Session ended. Check state before retrying."));
        }
      });
    });
  // The server could not start a browser, so it dispatched nothing. Install
  // here, where progress is visible, then send the same command once more.
  const call = async (): Promise<Reply> => {
    const { missing, ...reply } = await exchange();
    if (
      reply.status !== "failed" ||
      missing?.browser !== "chromium" ||
      !installAllowed()
    )
      return reply;
    try {
      await installChromium(missing.headed);
    } catch (error) {
      if (!(error instanceof LaunchError)) throw error;
      return { status: "failed", text: error.message };
    }
    const { missing: _, ...retried } = await exchange();
    return retried;
  };
  try {
    return await call();
  } catch (e) {
    if (
      (e as NodeJS.ErrnoException).code !== "ENOENT" ||
      !["navigate", "newtab"].includes(String(cmd.op))
    )
      throw Error(
        "Session unavailable. Start with open. Check state before retrying.",
      );
  }
  const child = spawn(
    process.execPath,
    [process.argv[1], "--serve", name, ...flags],
    { stdio: "ignore", detached: true },
  );
  child.unref();
  for (let i = 0; i < 100; i++) {
    await delay(50);
    try {
      return await call();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  throw Error("Session did not start");
}
