import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { once } from "node:events";
import { createServer } from "node:http";
import { ProfilePool, type ProfileState } from "../../src/backend/profiles";

let origin: string;
let requests = 0;
const site = createServer((req, res) => {
  requests++;
  res.setHeader("Content-Type", "text/html");
  res.end("<main>" + (req.headers.cookie ?? "guest") + "</main>");
});
beforeAll(async () => {
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const addr = site.address();
  if (!addr || typeof addr === "string") throw Error("No server");
  origin = "http://127.0.0.1:" + addr.port;
});
afterAll(() => {
  site.close();
});

function checkpoint(owner: string): ProfileState {
  return {
    cookies: [
      {
        domain: "127.0.0.1",
        path: "/",
        name: "user",
        value: owner,
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: "Strict",
      },
    ],
    origins: [
      {
        origin,
        localStorage: [{ name: "owner", value: owner }],
        indexedDB: [
          {
            name: "app",
            version: 2,
            stores: [
              {
                name: "notes",
                autoIncrement: false,
                keyPathArray: ["account", "slug"],
                indexes: [
                  {
                    name: "tags",
                    keyPath: "tags",
                    unique: false,
                    multiEntry: true,
                  },
                  {
                    name: "topic",
                    keyPathArray: ["slug", "account"],
                    unique: true,
                    multiEntry: false,
                  },
                ],
                records: [
                  {
                    value: { account: owner, slug: "draft", tags: ["a", "b"] },
                  },
                ],
              },
              {
                name: "plain",
                autoIncrement: false,
                indexes: [],
                records: [{ key: 1, value: owner }],
              },
            ],
          },
        ],
      },
    ],
  } as unknown as ProfileState;
}

it.each([false, true])(
  "checks ten fresh identities before edits with compactForms=%s",
  async (compactForms) => {
    const pool = new ProfilePool({
      compactForms,
      capacity: 10,
      restoreConcurrency: 2,
      sandbox: false,
    });
    const keys = Array.from({ length: 10 }, (_, i) => "account" + i);
    const options = (binding: string) => ({
      binding,
      origins: [origin],
      indexedDB: true,
      state: checkpoint(binding),
    });
    const count = requests;
    try {
      if (!compactForms)
        await Promise.all(keys.map((key) => pool.prime(options(key))));
      expect(requests).toBe(count);
      expect([pool.active, pool.prepared, pool.mounted]).toEqual(
        compactForms ? [0, 0, 0] : [0, 10, 10],
      );
      const jobs = [...keys].reverse().map((key) =>
        pool.run(
          {
            ...options(key),
            verify: async (app, ctx) => {
              await app.open(origin + "/account", { snapshot: false });
              const identity = await ctx.pages()[0].evaluate(async (owner) => {
                const db = await new Promise<IDBDatabase>((resolve, reject) => {
                  const req = indexedDB.open("app", 2);
                  req.onsuccess = () => resolve(req.result);
                  req.onerror = () => reject(Error("open failed"));
                });
                const tx = db.transaction(["notes", "plain"]);
                const tags = tx.objectStore("notes").index("tags").get("b");
                const topic = tx
                  .objectStore("notes")
                  .index("topic")
                  .get(["draft", owner]);
                const plain = tx.objectStore("plain").get(1);
                await new Promise<void>((resolve, reject) => {
                  tx.oncomplete = () => resolve();
                  tx.onabort = () => reject(Error("transaction failed"));
                });
                db.close();
                sessionStorage.setItem("tmp", "one tab");
                return [
                  document.querySelector("main")?.textContent,
                  localStorage.owner,
                  tags.result.account,
                  topic.result.account,
                  plain.result,
                ];
              }, key);
              expect(identity).toEqual(["user=" + key, key, key, key, key]);
              return true;
            },
          },
          async (_, ctx) => {
            expect(ctx.pages()).toHaveLength(1);
            if (compactForms) {
              expect(pool.mounted + pool.mounting).toBeLessThanOrEqual(2);
              expect(ctx.pages()[0].viewportSize()).toEqual({
                width: 800,
                height: 600,
              });
            }
            return key;
          },
        ),
      );
      const outputs = await Promise.all(jobs);
      expect(outputs.map((o) => o.value)).toEqual([...keys].reverse());
      expect(outputs.every((o) => !!o.timings.primed === !compactForms)).toBe(
        true,
      );
      expect([pool.active, pool.prepared, pool.mounted]).toEqual([0, 0, 0]);
      expect(requests).toBe(count + 10);
      const active = outputs[0];
      const opts = { ...options(active.value), state: active.state };
      if (!compactForms) await pool.prime(opts);
      const work = vi.fn(async () => true);
      await expect(
        pool.run(
          {
            ...opts,
            verify: async (app, ctx) => {
              await app.open(origin + "/account", { snapshot: false });
              expect(
                await ctx
                  .pages()[0]
                  .evaluate(() => sessionStorage.getItem("tmp")),
              ).toBeNull();
              return false;
            },
          },
          work,
        ),
      ).rejects.toMatchObject({ code: "UNCONFIRMED" });
      expect(work).not.toHaveBeenCalled();
      expect(pool.mounted).toBe(0);
    } finally {
      await pool.close();
    }
  },
  45000,
);

it("requires the full Playwright serializer for encoded IndexedDB records and still performs live verification", async () => {
  const pool = new ProfilePool({ capacity: 1, sandbox: false });
  const options = { binding: "complex", origins: [origin], indexedDB: true };
  try {
    const captured = await pool.run(
      {
        ...options,
        verify: async (app) => {
          await app.open(origin + "/fixture", { snapshot: false });
          return true;
        },
      },
      async (_, ctx) =>
        ctx.pages()[0].evaluate(async () => {
          const req = indexedDB.open("binary", 1);
          await new Promise<void>((resolve, reject) => {
            req.onupgradeneeded = () =>
              req.result
                .createObjectStore("dates")
                .put(new Date("2020-01-01T00:00:00Z"), "key");
            req.onsuccess = () => {
              req.result.close();
              resolve();
            };
            req.onerror = () => reject(Error("open failed"));
          });
        }),
    );
    expect(JSON.stringify(captured.state)).toContain("valueEncoded");
    const count = requests;
    await pool.prime({ ...options, state: captured.state });
    expect(requests).toBe(count);
    const reply = await pool.run(
      {
        ...options,
        state: captured.state,
        verify: async (app, ctx) => {
          await app.open(origin + "/fixture", { snapshot: false });
          return ctx.pages()[0].evaluate(async () => {
            const open = indexedDB.open("binary", 1);
            return new Promise<boolean>((resolve, reject) => {
              open.onsuccess = () => {
                const read = open.result
                  .transaction("dates")
                  .objectStore("dates")
                  .get("key");
                read.onsuccess = () => {
                  open.result.close();
                  resolve(
                    read.result instanceof Date &&
                      read.result.getUTCFullYear() === 2020,
                  );
                };
                read.onerror = () => reject(Error("read failed"));
              };
              open.onerror = () => reject(Error("open failed"));
            });
          });
        },
      },
      async () => 42,
    );
    expect(reply.value).toBe(42);
    expect(reply.timings.primed).toBe(true);
    expect(requests).toBe(count + 1);
  } finally {
    await pool.close();
  }
});

it("disposes a preparation with duplicate keys without reaching the live origin", async () => {
  const pool = new ProfilePool({ sandbox: false });
  const state = checkpoint("first");
  const raw = state.origins[0] as unknown as {
    indexedDB: { stores: { records: unknown[] }[] }[];
  };
  const records = raw.indexedDB[0].stores[0].records;
  records.push(structuredClone(records[0]));
  const count = requests;
  try {
    await expect(
      pool.prime({ binding: "one", origins: [origin], state, indexedDB: true }),
    ).rejects.toMatchObject({ code: "FAILED" });
    expect([pool.prepared, pool.active, pool.mounted]).toEqual([0, 0, 0]);
    expect(requests).toEqual(count);
  } finally {
    await pool.close();
  }
});
