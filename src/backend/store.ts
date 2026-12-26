import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";

export type Job = {
  id: string;
  tenant: string;
  account: string;
  status:
    | "queued"
    | "running"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "expired"
    | "outcome_unknown";
  createdAt: number;
  deadline: number;
  startedAt?: number;
  finishedAt?: number;
  resolvedAt?: number;
  code?: string;
  result?: unknown;
};
export type Claim = Job & { lease: string; payload: unknown; state?: unknown };
export type Enqueue = Pick<Job, "tenant" | "account"> & {
  idempotencyKey: string;
  payload: unknown;
  /** Relative to first acceptance. Repeated requests never extend the deadline. */
  deadlineMs?: number;
};
type Stored = Job & { output: Uint8Array | null; fingerprint: string };
type Owner = Pick<Job, "tenant" | "account">;

const schema = `
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id=1), marker BLOB NOT NULL, turn INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tenants (tenant TEXT PRIMARY KEY, turn INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS accounts (
  tenant TEXT NOT NULL, account TEXT NOT NULL, turn INTEGER NOT NULL DEFAULT 0,
  state BLOB, PRIMARY KEY(tenant,account)
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, tenant TEXT NOT NULL, account TEXT NOT NULL,
  request TEXT NOT NULL, fingerprint TEXT NOT NULL,
  payload BLOB, output BLOB, status TEXT NOT NULL, lease TEXT, until INTEGER,
  attempted INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL, startedAt INTEGER, finishedAt INTEGER, resolvedAt INTEGER,
  deadline INTEGER NOT NULL, UNIQUE(tenant,request)
);
CREATE INDEX IF NOT EXISTS pending ON jobs(status,deadline);
CREATE INDEX IF NOT EXISTS owners ON jobs(tenant,account,status);
CREATE INDEX IF NOT EXISTS blocked ON jobs(tenant,account)
  WHERE status='running' OR (status='outcome_unknown' AND resolvedAt IS NULL);
CREATE UNIQUE INDEX IF NOT EXISTS exclusive ON jobs(tenant,account) WHERE status='running';
`;

// Turn numbers live in the database, so polling workers share the same
// round-robin order. A blocked account cannot hold up the rest of its tenant.
const ready = `
FROM jobs j
JOIN accounts a ON a.tenant=j.tenant AND a.account=j.account
JOIN tenants t ON t.tenant=j.tenant
WHERE j.status='queued' AND (? IS NULL OR j.tenant=?)
AND NOT EXISTS (
  SELECT 1 FROM jobs other WHERE other.tenant=j.tenant AND other.account=j.account
    AND (other.status='running' OR (other.status='outcome_unknown' AND other.resolvedAt IS NULL))
)`;
const fields =
  "id, tenant, account, status, createdAt, startedAt, finishedAt, resolvedAt, deadline, output, fingerprint";
const lease =
  "tenant=? AND account=? AND id=? AND status='running' AND lease=?";

function id(value: string) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    Buffer.byteLength(value) > 256 ||
    /[\u0000-\u001f]/u.test(value) ||
    Buffer.from(value).toString() !== value
  )
    throw Error("Invalid identifier");
  return value;
}
function duration(value: number, max = 3_600_000) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max)
    throw Error("Invalid duration");
  return value;
}
function serialize(value: unknown, limit = 1 << 20, canonical = false) {
  let json: string;
  try {
    json = JSON.stringify(value, (_, v) => {
      if (
        (typeof v === "number" && !Number.isFinite(v)) ||
        ["function", "bigint", "symbol"].includes(typeof v)
      )
        throw Error();
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const proto = Object.getPrototypeOf(v);
        if (proto !== Object.prototype && proto !== null) throw Error();
        if (!canonical) return v;
        return Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        );
      }
      return v;
    });
  } catch {
    throw Error("Expected JSON data");
  }
  if (!json || Buffer.byteLength(json) > limit)
    throw Error("Invalid JSON size");
  return json;
}
function binding(kind: string, owner: Owner, job?: string) {
  return Buffer.from(
    JSON.stringify(["webpilot.v1", kind, owner.tenant, owner.account, job]),
  );
}

/**
 * One private SQLite file on a trusted local host. Keep the parent directory
 * private. Payloads, results and browser state are encrypted. Routing IDs,
 * timestamps and status are metadata, so use opaque tenant and account IDs.
 * All methods are synchronous. Never hold a transaction across browser I/O.
 */
export class JobStore {
  #db: DatabaseSync;
  #key: Buffer;
  #mac: Buffer;
  #now: () => number;
  #max: number;
  #statements = new Map<string, StatementSync>();
  #closed = false;
  #wakeups = new Set<() => void>();
  #scheduled = false;

  /** Coalesce same-process arrivals after COMMIT. Other connections still poll. */
  onEnqueue(wake: () => void) {
    if (this.#closed || typeof wake !== "function")
      throw Error("Invalid listener");
    this.#wakeups.add(wake);
    return () => {
      this.#wakeups.delete(wake);
    };
  }
  #notify() {
    if (this.#scheduled || !this.#wakeups.size) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      for (const wake of [...this.#wakeups]) {
        try {
          wake();
        } catch {
          /* Pending work is durable even if an observer fails. */
        }
      }
    });
  }

  constructor(options: {
    path: string;
    key: Buffer;
    maxPending?: number;
    now?: () => number;
  }) {
    if (!Buffer.isBuffer(options.key) || options.key.length !== 32)
      throw Error("Expected a 32-byte store key");
    this.#now = options.now ?? Date.now;
    this.#max = duration(options.maxPending ?? 1000, 100_000);
    const { path } = options;
    if (
      typeof path !== "string" ||
      !path ||
      path.includes("\0") ||
      path.startsWith("file:")
    )
      throw Error("Invalid store path");
    if (path !== ":memory:") {
      const fd = openSync(
        path,
        constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        const info = fstatSync(fd);
        if (
          !info.isFile() ||
          (process.platform !== "win32" && (info.mode & 0o077) !== 0)
        )
          throw Error("Expected a private database file");
      } finally {
        closeSync(fd);
      }
    }
    this.#key = Buffer.from(
      hkdfSync("sha256", options.key, "webpilot.v1", "records", 32),
    );
    this.#mac = Buffer.from(
      hkdfSync("sha256", options.key, "webpilot.v1", "idempotency", 32),
    );
    this.#db = new DatabaseSync(path);
    try {
      this.#db.exec(
        "PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;",
      );
      this.#transaction(() => {
        this.#db.exec(schema);
        const marker = this.#sql("SELECT marker FROM settings WHERE id=1").get()
          ?.marker;
        const aad = Buffer.from("webpilot.v1.marker");
        if (marker) this.#open(marker as Uint8Array, aad);
        else
          this.#sql("INSERT INTO settings VALUES(1,?,0)").run(
            this.#seal("true", aad),
          );
      }, false);
    } catch (e) {
      this.close();
      throw e;
    }
  }
  #sql(sql: string) {
    let stmt = this.#statements.get(sql);
    if (!stmt) {
      stmt = this.#db.prepare(sql);
      this.#statements.set(sql, stmt);
    }
    return stmt;
  }
  #seal(plain: string, aad: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(aad);
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }
  #open(data: Uint8Array, aad: Buffer): unknown {
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.#key,
        data.subarray(0, 12),
        { authTagLength: 16 },
      );
      decipher.setAAD(aad);
      decipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(
        Buffer.concat([
          decipher.update(data.subarray(28)),
          decipher.final(),
        ]).toString(),
      );
    } catch {
      throw Error("Store authentication failed");
    }
  }
  #transaction<T>(work: (now: number) => T, sweep = true) {
    if (this.#closed) throw Error("Closed job store");
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const now = this.#now();
      if (
        !Number.isSafeInteger(now) ||
        now < 0 ||
        now > Number.MAX_SAFE_INTEGER - 604_800_000
      )
        throw Error("Invalid clock");
      if (sweep) this.#expire(now);
      const value = work(now);
      this.#db.exec("COMMIT");
      return value;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }
  #expire(now: number) {
    const uncertain = this.#sql(
      `UPDATE jobs SET status='outcome_unknown', finishedAt=?, payload=NULL, lease=NULL, until=NULL
      WHERE status='running' AND attempted=1 AND until<=? RETURNING tenant,account`,
    ).all(now, now);
    for (const row of uncertain) this.#forget(row as Owner);
    this.#sql(
      `UPDATE jobs SET status='expired', finishedAt=?, payload=NULL, lease=NULL, until=NULL
      WHERE status IN ('queued','running') AND deadline<=?`,
    ).run(now, now);
    this.#sql(
      `UPDATE jobs SET status='queued', lease=NULL, until=NULL, startedAt=NULL
      WHERE status='running' AND until<=?`,
    ).run(now);
  }
  #forget({ tenant, account }: Owner) {
    this.#sql(
      "UPDATE accounts SET state=NULL WHERE tenant=? AND account=?",
    ).run(tenant, account);
  }
  #public(row: Stored): Job {
    const { output, fingerprint, ...meta } = row;
    const job = Object.fromEntries(
      Object.entries(meta).filter(([, v]) => v !== null),
    ) as Job;
    if (output) {
      const data = this.#open(output, binding("output", job, job.id));
      if (job.status === "succeeded") job.result = data;
      else job.code = data as string;
    }
    return job;
  }
  enqueue(input: Enqueue): Job {
    const tenant = id(input.tenant),
      account = id(input.account);
    const ttl = duration(input.deadlineMs ?? 300_000, 604_800_000);
    const payload = serialize(input.payload);
    const digest = (purpose: string, text: string) =>
      createHmac("sha256", this.#mac)
        .update(tenant)
        .update("\0")
        .update(purpose)
        .update(text)
        .digest("hex");
    const request = digest("request:", id(input.idempotencyKey)),
      fingerprint = digest(
        "payload:",
        serialize(JSON.parse(payload), undefined, true),
      );
    let inserted = false;
    const accepted = this.#transaction((now) => {
      const old = this.#sql(
        `SELECT ${fields} FROM jobs WHERE tenant=? AND request=?`,
      ).get(tenant, request) as Stored | undefined;
      if (old) {
        if (old.account !== account || old.fingerprint !== fingerprint)
          throw Error("Idempotency conflict");
        return this.#public(old);
      }
      const pending = this.#sql(
        "SELECT count(*) n FROM jobs WHERE status IN ('queued','running')",
      ).get();
      if (Number(pending?.n) >= this.#max) throw Error("Job queue full");
      const job: Job = {
        id: randomUUID(),
        tenant,
        account,
        status: "queued",
        createdAt: now,
        deadline: now + ttl,
      };
      // Give a newly seen scope one turn before the most recently
      // scheduled scope, without starving older accounts under steady arrivals.
      this.#sql(
        "INSERT OR IGNORE INTO tenants(tenant,turn) SELECT ?,max(0,turn-1) FROM settings",
      ).run(tenant);
      this.#sql(
        "INSERT OR IGNORE INTO accounts(tenant,account,turn) SELECT ?,?,max(0,turn-1) FROM settings",
      ).run(tenant, account);
      this.#sql(
        `INSERT INTO jobs(id,tenant,account,request,fingerprint,payload,status,createdAt,deadline)
        VALUES(?,?,?,?,?,?,'queued',?,?)`,
      ).run(
        job.id,
        tenant,
        account,
        request,
        fingerprint,
        this.#seal(payload, binding("payload", job, job.id)),
        now,
        job.deadline,
      );
      inserted = true;
      return job;
    });
    if (inserted) this.#notify();
    return accepted;
  }
  get(tenant: string, jobId: string): Job | undefined {
    return this.#transaction(() => {
      const row = this.#sql(
        `SELECT ${fields} FROM jobs WHERE tenant=? AND id=?`,
      ).get(id(tenant), id(jobId));
      return row ? this.#public(row as Stored) : undefined;
    });
  }
  claim(leaseMs = 30_000, tenant?: string): Claim | undefined {
    duration(leaseMs);
    const scope = tenant === undefined ? null : id(tenant);
    return this.#transaction((now) => {
      const row = this.#sql(
        `SELECT j.id, j.tenant, j.account, j.payload, j.createdAt, j.deadline, a.state
         FROM jobs j JOIN accounts a ON a.tenant=j.tenant AND a.account=j.account
         WHERE j.rowid=(SELECT j.rowid ${ready} ORDER BY t.turn, a.turn, j.rowid LIMIT 1)`,
      ).get(scope, scope) as
        | (Pick<Job, "tenant" | "account" | "id" | "createdAt" | "deadline"> & {
            payload: Uint8Array;
            state: Uint8Array | null;
          })
        | undefined;
      if (!row) return;
      const { payload, state, ...meta } = row;
      const ticket: Claim = {
        ...meta,
        startedAt: now,
        status: "running",
        lease: randomUUID(),
        payload: this.#open(payload, binding("payload", meta, meta.id)),
      };
      if (state) ticket.state = this.#open(state, binding("state", meta));
      const turn = this.#sql(
        "UPDATE settings SET turn=turn+1 WHERE id=1 RETURNING turn",
      ).get()!.turn;
      this.#sql("UPDATE tenants SET turn=? WHERE tenant=?").run(
        turn,
        meta.tenant,
      );
      this.#sql("UPDATE accounts SET turn=? WHERE tenant=? AND account=?").run(
        turn,
        meta.tenant,
        meta.account,
      );
      this.#sql(
        "UPDATE jobs SET status='running', startedAt=?, lease=?, until=min(deadline,?) WHERE id=?",
      ).run(now, ticket.lease, now + leaseMs, meta.id);
      return ticket;
    });
  }
  /** Transfer an unattempted claim exactly once. Copies of the old lease are invalid. */
  adopt(c: Claim, leaseMs = 30_000): Claim | undefined {
    duration(leaseMs);
    const replacement = randomUUID();
    return this.#transaction((now) => {
      const changed = this.#sql(
        `UPDATE jobs SET lease=?, until=min(deadline,?) WHERE ${lease} AND attempted=0`,
      ).run(replacement, now + leaseMs, c.tenant, c.account, c.id, c.lease);
      return changed.changes ? { ...c, lease: replacement } : undefined;
    });
  }
  /** Check a live claim without extending it or writing a new WAL record. */
  owns(c: Claim): boolean {
    return this.#transaction(
      (now) =>
        !!this.#sql(
          `SELECT 1 FROM jobs WHERE ${lease} AND until>? AND deadline>?`,
        ).get(c.tenant, c.account, c.id, c.lease, now, now),
      false,
    );
  }
  renew(c: Claim, leaseMs = 30_000): boolean {
    duration(leaseMs);
    return this.#transaction(
      (now) =>
        !!this.#sql(`UPDATE jobs SET until=min(deadline,?) WHERE ${lease}`).run(
          now + leaseMs,
          c.tenant,
          c.account,
          c.id,
          c.lease,
        ).changes,
    );
  }
  /** Fence the one irreversible step. Proceed only on true. */
  markAttempt(c: Claim): boolean {
    return this.#transaction(
      () =>
        !!this.#sql(
          `UPDATE jobs SET attempted=1 WHERE ${lease} AND attempted=0`,
        ).run(c.tenant, c.account, c.id, c.lease).changes,
    );
  }
  /** Persist a fresh checkpoint atomically with success. Omit to retain, pass null to clear. */
  complete(c: Claim, result: unknown, state?: unknown): boolean {
    const output = this.#seal(serialize(result), binding("output", c, c.id));
    const snapshot =
      state == null
        ? null
        : this.#seal(serialize(state, 8 << 20), binding("state", c));
    return this.#transaction((now) => {
      const updated = this.#sql(
        `UPDATE jobs SET status='succeeded', finishedAt=?, output=?, payload=NULL, lease=NULL, until=NULL WHERE ${lease}`,
      ).run(now, output, c.tenant, c.account, c.id, c.lease);
      if (!updated.changes) return false;
      if (state !== undefined)
        this.#sql(
          "UPDATE accounts SET state=? WHERE tenant=? AND account=?",
        ).run(snapshot, c.tenant, c.account);
      return true;
    });
  }
  fail(c: Claim, code: string): boolean {
    if (typeof code !== "string" || !code || code.length > 64)
      throw Error("Invalid failure code");
    const output = this.#seal(serialize(code), binding("output", c, c.id));
    return this.#transaction((now) => {
      const row = this.#sql(
        `UPDATE jobs SET status=CASE attempted WHEN 1 THEN 'outcome_unknown' ELSE 'failed' END,
        finishedAt=?, output=?, payload=NULL, lease=NULL, until=NULL WHERE ${lease} RETURNING attempted`,
      ).get(now, output, c.tenant, c.account, c.id, c.lease);
      if (row?.attempted) this.#forget(c);
      return !!row;
    });
  }
  cancel(tenant: string, jobId: string): boolean {
    return this.#transaction((now) => {
      const row = this.#sql(
        `UPDATE jobs SET status=CASE attempted WHEN 1 THEN 'outcome_unknown' ELSE 'cancelled' END,
        finishedAt=?, payload=NULL, lease=NULL, until=NULL WHERE tenant=? AND id=? AND status IN ('queued','running')
        RETURNING tenant,account,attempted`,
      ).get(now, id(tenant), id(jobId));
      if (row?.attempted) this.#forget(row as Owner);
      return !!row;
    });
  }
  /** Invalidate all leases and pending work. Future use requires a fresh connection. */
  revoke(tenant: string, account: string): void {
    this.#transaction((now) => {
      this.#forget({ tenant: id(tenant), account: id(account) });
      this.#sql(
        `UPDATE jobs SET status=CASE attempted WHEN 1 THEN 'outcome_unknown' ELSE 'cancelled' END,
        finishedAt=?, payload=NULL, lease=NULL, until=NULL WHERE tenant=? AND account=? AND status IN ('queued','running')`,
      ).run(now, tenant, account);
    });
  }
  /** Only after external reconciliation. Never retries the uncertain job. */
  resolve(tenant: string, jobId: string): boolean {
    return this.#transaction(
      (now) =>
        !!this.#sql(
          `UPDATE jobs SET resolvedAt=? WHERE tenant=? AND id=? AND status='outcome_unknown' AND resolvedAt IS NULL`,
        ).run(now, id(tenant), id(jobId)).changes,
    );
  }
  counts(tenant?: string) {
    const scope = tenant === undefined ? null : id(tenant);
    return this.#transaction((now) => {
      const totals = this.#sql(
        `SELECT count(*) FILTER(WHERE status='queued') AS queued,
        count(*) FILTER(WHERE status='running') AS running,
        count(*) FILTER(WHERE status='outcome_unknown' AND resolvedAt IS NULL) AS quarantined,
        min(createdAt) FILTER(WHERE status='queued') AS oldest
        FROM jobs WHERE (? IS NULL OR tenant=?) AND status IN ('queued','running','outcome_unknown')`,
      ).get(scope, scope)!;
      const available = this.#sql(
        `SELECT count(*) n, min(first) oldest FROM (
        SELECT min(j.createdAt) first ${ready} GROUP BY j.tenant,j.account)`,
      ).get(scope, scope)!;
      const age = (x: unknown) =>
        x === null ? 0 : Math.max(0, now - Number(x));
      return {
        queued: Number(totals.queued),
        running: Number(totals.running),
        ready: Number(available.n),
        quarantined: Number(totals.quarantined),
        oldestQueuedMs: age(totals.oldest),
        oldestReadyMs: age(available.oldest),
      };
    });
  }
  /** Dropping receipts also ends their idempotency window. */
  prune(before: number): number {
    if (!Number.isSafeInteger(before) || before < 0)
      throw Error("Invalid cutoff");
    return this.#transaction(() => {
      const deleted = this.#sql(
        `DELETE FROM jobs WHERE finishedAt<? AND (status!='outcome_unknown' OR resolvedAt IS NOT NULL)`,
      ).run(before);
      this.#db.exec(`DELETE FROM accounts WHERE state IS NULL AND NOT EXISTS (
        SELECT 1 FROM jobs WHERE jobs.tenant=accounts.tenant AND jobs.account=accounts.account);
        DELETE FROM tenants WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE accounts.tenant=tenants.tenant)`);
      return Number(deleted.changes);
    });
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#key.fill(0);
    this.#mac.fill(0);
    this.#statements.clear();
    this.#wakeups.clear();
    this.#db.close();
  }
}
