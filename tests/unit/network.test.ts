import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { NetworkActions, networkShapes } from "../../src/core/network";

const url = "https://fixture.invalid/api";
const rule = { method: "GET", url, effect: { type: "block" } } as const;
const wait = { method: "POST", click: "Save", url, status: 201 } as const;

describe("network schemas", () => {
  it("exports JSON schemas for compact MCP", () => {
    for (const shape of Object.values(networkShapes))
      expect(z.toJSONSchema(z.strictObject(shape))).toHaveProperty(
        "properties",
      );
  });
  it.each([
    "http://",
    "data:text/plain,x",
    "ftp://host/",
    "//host/",
    "/path",
    "https://user:pass@example.org",
    "https://example.org/*",
    url + "#id",
    url + " ",
    url + "\\x",
    url + "A".repeat(2048),
  ])("rejects non-exact URL %s", (url) => {
    expect(
      z.strictObject(networkShapes.route).safeParse({ ...rule, url }).success,
    ).toBe(false);
    expect(
      z.strictObject(networkShapes.wait_response).safeParse({ ...wait, url })
        .success,
    ).toBe(false);
  });
  it.each([
    { type: "redirect", url },
    { type: "mock", body: "bad" },
    { type: "mock", body: "{}", status: 302 },
    { type: "mock", body: "{}", path: "file" },
    { type: "mock", body: JSON.stringify("A".repeat(16384)) },
    { type: "headers", headers: {} },
    { type: "headers", headers: { authorization: "v" } },
    { type: "headers", headers: { "x-forwarded-host": "v" } },
    { type: "headers", headers: { "x-webpilot-cookie": "v" } },
    { type: "headers", headers: { "x-webpilot-tag": "\nheader" } },
    { type: "headers", headers: { "x-webpilot-tag": "a".repeat(33) } },
    {
      type: "headers",
      headers: Object.fromEntries(
        ["a", "b", "c", "d", "e"].map((k) => ["x-webpilot-" + k, "yes"]),
      ),
    },
    { type: "block", extra: true },
  ])("rejects malformed or unsafe effect %#", (effect) => {
    expect(
      z.strictObject(networkShapes.route).safeParse({ ...rule, effect })
        .success,
    ).toBe(false);
  });
  it.each([
    { status: 199 },
    { status: 600 },
    { status: 203.1 },
    { method: "CONNECT" },
    { click: "" },
    { project: [] },
    { project: ["__proto__"] },
    { project: ["cookie"] },
    { project: ["api_key"] },
    { project: ["token"] },
    { project: ["constructor"] },
    { project: ["a.b"] },
    { project: Array(9).fill("a") },
    { timeout: 0 },
    { timeout: 60001 },
  ])("rejects unsafe response query %#", (input) => {
    expect(
      z
        .strictObject(networkShapes.wait_response)
        .safeParse({ ...wait, ...input }).success,
    ).toBe(false);
  });
  it.each([0, -1, 1.5, 65, Infinity])(
    "bounds logs to 1…64 rows, rejecting %d",
    (limit) => {
      expect(
        z
          .strictObject(networkShapes.network)
          .safeParse({ action: "read", limit }).success,
      ).toBe(false);
    },
  );
});

function fakePage() {
  return Object.assign(new EventEmitter(), {
    url: () => url,
    isClosed: () => false,
    route: vi.fn(),
    unroute: vi.fn(),
  }) as unknown as Page;
}

it("rejects mutation and data projection by default, before any click", async () => {
  const page = fakePage(),
    ops = new NetworkActions();
  for (const cmd of [
    { op: "route", ...rule },
    { op: "unroute" },
    { op: "console", action: "start", text: true },
    { op: "wait_response", ...wait, project: ["ok"] },
  ] as const) {
    const r = await ops.run(
      page,
      cmd as Parameters<NetworkActions["run"]>[1],
      100,
    );
    expect(r.status).toBe("failed");
  }
  expect(page.route).not.toHaveBeenCalled();
});

it("truncates logs, drops credentials and groups paths only within a capture", async () => {
  const ops = new NetworkActions();
  const p = fakePage(),
    events = p as unknown as EventEmitter;
  const read = (action: "start" | "read" | "stop", limit?: number) =>
    ops.run(p, { op: "network", action, limit }, 100);
  expect((await read("read")).status).toBe("failed");
  await read("start");
  function send(i: number) {
    const request = {
      url: () =>
        "https://user:pass@fixture.invalid/profile/sensitive-id?key=" + i,
      resourceType: () => "xhr",
      method: () => "GET",
    };
    events.emit("request", request);
    if (i % 2 === 0) events.emit("requestfailed", request);
    else
      events.emit("response", {
        request: () => request,
        status: () => 201,
        fromServiceWorker: () => false,
      });
  }
  for (let i = 0; i < 1000; i++) send(i);
  const out = await read("read");
  expect(out.text).not.toMatch(/user|pass|profile|sensitive|key=/);
  const { events: rows, seen } = JSON.parse(out.text);
  expect(seen).toBe(1000);
  expect(rows).toHaveLength(64);
  expect(rows[62]).toMatchObject({ id: 999, outcome: "failed" });
  expect(rows[63]).toMatchObject({
    id: 1000,
    status: 201,
    endpoint: rows[62].endpoint,
  });
  expect(JSON.parse((await read("read", 2)).text).events).toHaveLength(2);
  await read("start");
  expect(events.listenerCount("response")).toBe(1);
  send(0);
  expect(JSON.parse((await read("stop")).text).events[0].endpoint).not.toBe(
    rows[0].endpoint,
  );
  expect(events.eventNames()).toHaveLength(0);
});

it("redacts credentials, never includes console content by default and detaches on page close", async () => {
  const actions = new NetworkActions({ allowRoutes: true });
  const p = fakePage(),
    events = p as unknown as EventEmitter;
  const capture = (action: "start" | "read" | "stop", text?: boolean) =>
    actions.run(p, { op: "console", action, text }, 100);
  function send(text: string) {
    events.emit("console", {
      text: () => text,
      type: () => "log",
      location: () => ({ lineNumber: 4 }),
    });
  }
  await capture("start");
  send("private note");
  expect(JSON.parse((await capture("read")).text).events).toEqual([
    { id: 1, level: "log", line: 4 },
  ]);
  await capture("start", true);
  const risky = [
    "Bearer token",
    "name@example.org",
    "https://example.org/",
    "password:1",
    "a".repeat(256),
    "apiKey: test",
  ];
  for (const item of risky) send(item);
  const rows = JSON.parse((await capture("read")).text).events;
  expect(rows.map((r: { text: string }) => r.text)).toEqual(
    risky.map(() => "[redacted]"),
  );
  events.emit("close");
  expect(events.eventNames()).toHaveLength(0);
});

it("limits rules and active tabs and cleans up only owned handlers", async () => {
  const ops = new NetworkActions({ allowRoutes: true });
  const pages = Array.from({ length: 17 }, fakePage);
  const add = (i: number, key = 0) =>
    ops.run(pages[i], { op: "route", ...rule, url: url + key }, 100);
  for (let i = 0; i < 16; i++) expect((await add(i)).status).toBe("ok");
  expect((await add(16)).status).toBe("failed");
  expect((await add(0)).status).toBe("failed");
  for (let j = 1; j < 8; j++) expect((await add(0, j)).status).toBe("ok");
  expect((await add(0, 8)).status).toBe("failed");
  await ops.close();
  await ops.close();
  expect(pages[0].unroute).toHaveBeenCalledTimes(8);
  expect(vi.mocked(pages[0].unroute).mock.calls).toEqual(
    vi.mocked(pages[0].route).mock.calls,
  );
  for (const p of pages)
    expect((p as unknown as EventEmitter).eventNames()).toHaveLength(0);
});
