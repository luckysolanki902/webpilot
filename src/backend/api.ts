import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { z } from "zod";
import type { Job, JobStore } from "./store.js";

export type JobTenant = {
  token: string;
  tenant: string;
  /** A fixed credential sees one account. A resolver is for a trusted tenant-wide controller only. */
  account: string | ((payload: unknown) => string);
};
const input = z.strictObject({
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/),
  payload: z.unknown(),
  deadlineMs: z.number().int().min(1).max(604800000).optional(),
});
const route =
  /^\/jobs\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const identity = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_.:-]{1,256}$/.test(v);
const safeCodes = new Set([
  "INVALID",
  "FAILED",
  "UNCONFIRMED",
  "BUSY",
  "CLOSED",
  "CANCELLED",
  "NEEDS_LOGIN",
  "WRONG_ACCOUNT",
  "TIMEOUT",
  "EXPIRED",
]);
function receipt(job: Job) {
  const { id, status, createdAt, deadline, startedAt, finishedAt, resolvedAt } =
    job;
  const base = {
    id,
    status,
    createdAt,
    deadline,
    startedAt,
    finishedAt,
    resolvedAt,
    code: job.code
      ? safeCodes.has(job.code)
        ? job.code
        : "FAILED"
      : undefined,
  };
  const body = JSON.stringify({ ...base, result: job.result });
  return Buffer.byteLength(body) > 1 << 20
    ? JSON.stringify({ ...base, resultOmitted: true })
    : body;
}

/** Local durable admission only. A separate worker validates and executes the payload.
 * Keep tenant-wide tokens on a trusted server and validate the approved job schema
 * in the worker. Browser state and leases are never part of the transport envelope.
 */
export async function serveJobs(options: {
  store: JobStore;
  tenants: JobTenant[];
  port?: number;
}) {
  const { store, tenants, port = 8788 } = options;
  if (
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !Array.isArray(tenants) ||
    !tenants.length ||
    tenants.length > 64
  )
    throw Error("Invalid jobs service settings");
  const credentials = tenants.map((t) => {
    if (
      !t ||
      typeof t.token !== "string" ||
      !/^[a-zA-Z0-9_-]{32,128}$/.test(t.token) ||
      !identity(t.tenant) ||
      !(identity(t.account) || typeof t.account === "function")
    )
      throw Error("Invalid jobs service credential");
    return {
      secret: Buffer.from("Bearer " + t.token),
      tenant: t.tenant,
      account: t.account,
    };
  });
  if (new Set(tenants.map((t) => t.token)).size !== tenants.length)
    throw Error("Duplicate jobs service credential");
  const server = createServer({
    headersTimeout: 5000,
    requestTimeout: 10000,
    maxHeaderSize: 4096,
  });
  server.maxConnections = 128;
  server.setTimeout(10_000);
  server.on("request", async (req, res) => {
    const send = (status: number, body: string) => {
      if (res.destroyed) return;
      res
        .writeHead(status, {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        })
        .end(body);
    };
    const reject = (status: number, error: string) =>
      send(status, JSON.stringify({ error }));
    const header = Buffer.from(req.headers.authorization ?? "");
    const client = credentials.find(
      (c) =>
        c.secret.length === header.length && timingSafeEqual(c.secret, header),
    );
    if (
      !client ||
      req.headersDistinct.authorization?.length !== 1 ||
      req.headers.origin !== undefined ||
      req.headersDistinct.host?.length !== 1 ||
      req.headers.host !== "127.0.0.1:" + req.socket.localPort
    )
      return reject(401, "UNAUTHORIZED");
    try {
      if (req.method === "POST" && req.url === "/jobs") {
        if (
          req.headersDistinct["content-type"]?.length !== 1 ||
          req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
            "application/json" ||
          req.headers["content-encoding"] !== undefined
        )
          return reject(415, "JSON_REQUIRED");
        if (Number(req.headers["content-length"]) > 65536)
          return reject(413, "TOO_LARGE");
        let bytes = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 65536) return reject(413, "TOO_LARGE");
          chunks.push(chunk);
        }
        let data: z.infer<typeof input>, account: string;
        try {
          const raw = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              Buffer.concat(chunks),
            ),
          );
          data = input.parse(raw);
          if (!Object.hasOwn(data, "payload")) throw Error();
          account =
            typeof client.account === "string"
              ? client.account
              : client.account(data.payload);
          if (!identity(account)) throw Error();
        } catch {
          return reject(400, "INVALID");
        }
        const job = store.enqueue({ ...data, tenant: client.tenant, account });
        return send(202, receipt(job));
      }
      const match = route.exec(req.url ?? "");
      if (!match || (req.method !== "GET" && req.method !== "DELETE"))
        return reject(404, "NOT_FOUND");
      const id = match[1];
      let job = store.get(client.tenant, id);
      if (
        !job ||
        (typeof client.account === "string" && job.account !== client.account)
      )
        return reject(404, "NOT_FOUND");
      if (req.method === "DELETE") {
        store.cancel(client.tenant, id);
        job = store.get(client.tenant, id);
        if (!job) return reject(404, "NOT_FOUND");
      }
      send(200, receipt(job));
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      if (message === "Idempotency conflict") return reject(409, "CONFLICT");
      if (message === "Job queue full") return reject(429, "BUSY");
      if (message === "Expected JSON data" || message === "Invalid JSON size")
        return reject(400, "INVALID");
      reject(503, "UNCONFIRMED");
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const bound = server.address();
  if (!bound || typeof bound === "string")
    throw Error("Jobs listener unavailable");
  return {
    port: bound.port,
    url: "http://127.0.0.1:" + bound.port,
    async close() {
      const stopped = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      server.closeAllConnections();
      await stopped;
      for (const client of credentials) client.secret.fill(0);
    },
  };
}
