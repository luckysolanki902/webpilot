import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { z } from "zod";
import {
  BrowserPool,
  WebpilotError,
  type Result,
  type Command,
} from "./sdk.js";
import { batch } from "./core/commands.js";
import { hostSet, allowed, gateway } from "./egress.js";
export type Tenant = { token: string; hosts: string[]; capacity?: number };
const permit = new Set([
  "navigate",
  "snapshot",
  "extract",
  "click",
  "type",
  "select",
  "check",
  "wait",
  "execute",
  "fill_form",
  "scroll",
]);
export function workflow(input: unknown, hosts: Set<string>) {
  const steps = batch(
    z.strictObject({ steps: z.array(z.unknown()).min(1).max(12) }).parse(input)
      .steps,
  );
  if (
    steps[0].op !== "navigate" ||
    steps.some(
      (s) =>
        !permit.has(s.op) || (s.op === "navigate" && !allowed(s.url, hosts)),
    )
  )
    throw Error("Invalid workflow");
  return steps as Command[];
}
export async function serve(options: {
  tenants: Tenant[];
  port?: number;
  deadlineMs?: number;
  relayPort?: number;
}) {
  const deadline = options.deadlineMs ?? 30000;
  if (!Number.isInteger(deadline) || deadline < 100 || deadline > 120000)
    throw Error("Invalid deadline");
  const tenants = options.tenants;
  if (
    !Array.isArray(tenants) ||
    !tenants.length ||
    tenants.length > 16 ||
    new Set(tenants.map((t) => t.token)).size !== tenants.length
  )
    throw Error("Require 1–16 distinct tenants");
  if (
    options.relayPort !== undefined &&
    (tenants.length !== 1 ||
      !Number.isInteger(options.relayPort) ||
      options.relayPort < 1 ||
      options.relayPort > 65535)
  )
    throw Error("Invalid isolated relay");
  const specs = tenants.map((t) => {
    if (
      typeof t.token !== "string" ||
      !/^[A-Za-z0-9_-]{32,128}$/.test(t.token) ||
      !Number.isInteger(t.capacity ?? 2) ||
      (t.capacity ?? 2) < 1 ||
      (t.capacity ?? 2) > 8
    )
      throw Error("Invalid tenant credential or capacity");
    return {
      secret: Buffer.from("Bearer " + t.token),
      hosts: hostSet(t.hosts),
      capacity: t.capacity ?? 2,
    };
  });
  const clients: {
    secret: Buffer;
    hosts: Set<string>;
    pool: BrowserPool;
    stop: () => void;
  }[] = [];
  const ws = new WebSocketServer({
    noServer: true,
    maxPayload: 65536,
    perMessageDeflate: false,
  });
  const server = createServer({
    requestTimeout: 10000,
    headersTimeout: 5000,
    maxHeaderSize: 4096,
  });
  server.maxConnections = 128;
  server.setTimeout(130000);
  const auth = (header?: string) => {
    const buf = Buffer.from(header ?? "");
    return clients.find(
      (c) => buf.length === c.secret.length && timingSafeEqual(buf, c.secret),
    );
  };
  type Client = (typeof clients)[number];
  async function run(
    client: Client,
    body: string,
    signal: AbortSignal,
    emit?: (v: unknown) => void,
  ) {
    let steps;
    try {
      steps = workflow(JSON.parse(body), client.hosts);
    } catch {
      return { status: 400, error: "INVALID" };
    }
    const timed = AbortSignal.timeout(deadline);
    const stop = AbortSignal.any([timed, signal]);
    const results: Result[] = [];
    try {
      await client.pool.use(async (pilot) => {
        const cancel = () => {
          void pilot.close().catch(() => {});
        };
        stop.addEventListener("abort", cancel, { once: true });
        try {
          for (const step of steps) {
            stop.throwIfAborted();
            const reply = await pilot.request(step, stop);
            stop.throwIfAborted();
            if (Buffer.byteLength(JSON.stringify(reply)) > 65536)
              throw new WebpilotError("UNCONFIRMED", "Result limit");
            emit?.({ index: results.length, result: reply });
            results.push(reply);
          }
        } finally {
          stop.removeEventListener("abort", cancel);
        }
      });
      return { status: 200, results };
    } catch (e) {
      const error = stop.aborted
        ? "UNCONFIRMED"
        : e instanceof WebpilotError
          ? e.code
          : "FAILED";
      return {
        status: error === "BUSY" ? 429 : error === "UNCONFIRMED" ? 504 : 422,
        error,
        completed: results.length,
      };
    }
  }
  server.on("request", async (req, res) => {
    const send = (status: number, value: unknown) => {
      if (!res.destroyed)
        res
          .writeHead(status, {
            "content-type": "application/json",
            "cache-control": "no-store",
          })
          .end(JSON.stringify(value));
    };
    const client = auth(req.headers.authorization);
    if (!client || req.headers.origin !== undefined)
      return send(401, { error: "UNAUTHORIZED" });
    if (req.method !== "POST" || req.url !== "/v1/run")
      return send(404, { error: "NOT_FOUND" });
    if (req.headers["content-type"]?.split(";")[0] !== "application/json")
      return send(415, { error: "JSON_REQUIRED" });
    const ctl = new AbortController();
    res.once("close", () => ctl.abort());
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) return send(413, { error: "TOO_LARGE" });
        chunks.push(chunk);
      }
      const reply = await run(
        client,
        Buffer.concat(chunks).toString(),
        ctl.signal,
      );
      send(reply.status, reply);
    } catch {
      send(400, { error: "INVALID" });
    }
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const client = auth(req.headers.authorization);
    if (
      !client ||
      req.headers.origin !== undefined ||
      req.url !== "/v1/stream"
    ) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    ws.handleUpgrade(req, socket, head, (peer) => {
      const ctl = new AbortController();
      const idle = setTimeout(() => peer.terminate(), 5000);
      peer.on("error", () => peer.terminate());
      peer.on("close", () => {
        clearTimeout(idle);
        ctl.abort();
      });
      let started = false;
      peer.on("message", async (data, binary) => {
        if (started || binary) {
          ctl.abort();
          peer.close(1008);
          return;
        }
        started = true;
        clearTimeout(idle);
        const reply = await run(client, data.toString(), ctl.signal, (msg) => {
          if (peer.bufferedAmount > 131072) {
            ctl.abort();
            peer.terminate();
            return;
          }
          peer.send(JSON.stringify(msg));
        });
        if (peer.readyState === peer.OPEN) {
          peer.send(
            JSON.stringify({ ...reply, results: undefined, done: true }),
          );
          peer.close();
        }
      });
    });
  });
  async function close() {
    const stopped = server.listening
      ? new Promise<void>((resolve) => server.close(() => resolve()))
      : Promise.resolve();
    server.closeAllConnections();
    for (const peer of ws.clients) peer.terminate();
    ws.close();
    for (const c of clients) c.stop();
    await Promise.allSettled(clients.map((c) => c.pool.close()));
    await stopped;
  }
  try {
    for (const { secret, hosts, capacity } of specs) {
      const gate = options.relayPort
        ? { server: "http://127.0.0.1:" + options.relayPort, close() {} }
        : await gateway(hosts);
      const pool = new BrowserPool(
        // Images ship their browser. A hosted service never downloads one.
        { capacity, timeout: 10000, sandbox: true, autoInstall: false },
        {
          launch: {
            env: Object.fromEntries(
              Object.entries(process.env).filter(
                ([key, value]) =>
                  value !== undefined &&
                  [
                    "PATH",
                    "HOME",
                    "SYSTEMROOT",
                    "LANG",
                    "TMP",
                    "TMPDIR",
                    "TEMP",
                    "USERPROFILE",
                    "LOCALAPPDATA",
                  ].includes(key.toUpperCase()),
              ),
            ) as Record<string, string>,
            proxy: { server: gate.server, bypass: "<-loopback>" },
            args: [
              "--disable-quic",
              "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            ],
            timeout: Math.min(deadline, 15000),
          },
          prepare: async (ctx) => {
            await ctx.route("**/*", (r) =>
              allowed(r.request().url(), hosts) ? r.continue() : r.abort(),
            );
            await ctx.routeWebSocket("**/*", (socket) => socket.close());
            ctx.on("page", (p) => {
              if (ctx.pages().length > 1) void p.close().catch(() => {});
            });
          },
        },
      );
      clients.push({ secret, hosts, pool, stop: gate.close });
    }
    server.listen(options.port ?? 0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    return { url: "http://127.0.0.1:" + address.port, close };
  } catch (e) {
    await close();
    throw e;
  }
}
export async function startService() {
  const config = process.env.WEBPILOT_TENANTS;
  if (!config) throw Error("Set WEBPILOT_TENANTS");
  delete process.env.WEBPILOT_TENANTS;
  let tenants: Tenant[];
  try {
    tenants = JSON.parse(config);
  } catch {
    throw Error("Invalid WEBPILOT_TENANTS JSON");
  }
  const api = await serve({ tenants, port: Number(process.env.PORT ?? 8787) });
  console.log(api.url);
  for (const event of ["SIGINT", "SIGTERM"])
    process.once(event, () => void api.close());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await startService();
