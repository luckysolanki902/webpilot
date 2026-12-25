import { test, expect, beforeAll, afterAll } from "vitest";
import { WebSocket } from "ws";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { serve } from "../../src/service";
import { gateway } from "../../src/egress";
import { connect } from "node:net";
const token = "a".repeat(32);
let api: Awaited<ReturnType<typeof serve>>;
beforeAll(async () => {
  api = await serve({
    tenants: [
      { token, hosts: ["example.org"] },
      { token: "b".repeat(32), hosts: ["example.net"] },
    ],
  });
});
afterAll(async () => {
  await api.close();
});
const headers = {
  authorization: "Bearer " + token,
  "content-type": "application/json",
};
const post = (body: string, h: Record<string, string> = headers) =>
  fetch(api.url + "/v1/run", { method: "POST", headers: h, body });
test("REST authenticates before body parsing and bounds the payload", async () => {
  expect((await post("{", {})).status).toBe(401);
  expect(
    (
      await post("invalid", {
        ...headers,
        authorization: "Bearer " + "c".repeat(32),
      })
    ).status,
  ).toBe(401);
  expect(
    (await post("{}", { ...headers, origin: "https://example.org" })).status,
  ).toBe(401);
  expect(
    (await post("{}", { ...headers, "content-type": "text/plain" })).status,
  ).toBe(415);
  expect((await post("bad-json")).status).toBe(400);
  expect((await post("a".repeat(65537))).status).toBe(413);
  const response = await post(
    JSON.stringify({
      steps: [{ op: "navigate", url: "https://example.net/" }],
    }),
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ status: 400, error: "INVALID" });
  expect((await fetch(api.url + "/v1/run", { headers })).status).toBe(404);
});
test("websocket upgrades require backend credentials and enforce workflow validation", async () => {
  const url = api.url.replace("http:", "ws:") + "/v1/stream";
  for (const opts of [{}, { headers, origin: "https://other.test" }]) {
    const invalid = new WebSocket(url, opts);
    const [error] = await once(invalid, "error");
    expect(error.message).toContain("401");
  }
  const socket = new WebSocket(url, { headers });
  await once(socket, "open");
  socket.send('{"steps":[]}');
  const [msg] = await once(socket, "message");
  expect(JSON.parse(msg.toString())).toEqual({
    done: true,
    status: 400,
    error: "INVALID",
  });
  socket.terminate();
});
test("python client receives typed validation errors without exposing tokens", async () => {
  const r = await promisify(execFile)(
    "python3",
    [
      "-c",
      `from webpilot import Webpilot, WebpilotError
try:
    Webpilot("a"*32,${new URL(api.url).port}).run([])
except WebpilotError as e:
    print(e.code, e.completed)`,
    ],
    { cwd: "python" },
  );
  expect(r.stdout.trim()).toBe("INVALID 0");
});
test("CONNECT gateway rejects unlisted hosts, IPs, wrong ports and ordinary HTTP", async () => {
  const gate = await gateway(new Set(["example.org"]));
  try {
    for (const target of [
      "127.0.0.1:443",
      "example.org:80",
      "other.test:443",
    ]) {
      const s = connect(+new URL(gate.server).port, "127.0.0.1");
      let data = "";
      s.on("data", (chunk) => (data += chunk));
      s.end("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n\r\n");
      await once(s, "close");
      expect(data).not.toContain("200");
    }
    expect((await fetch(gate.server)).status).toBe(403);
  } finally {
    gate.close();
  }
});
import { vi } from "vitest";
import { BrowserPool, WebpilotError, type Webpilot } from "../../src/sdk";
test("returns completed counts, stops on uncertainty and refuses overflow", async () => {
  const body = JSON.stringify({
    steps: [
      { op: "navigate", url: "https://example.org/" },
      { op: "snapshot" },
      { op: "snapshot" },
    ],
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce({ status: "ok", text: "one" })
    .mockRejectedValueOnce(new WebpilotError("UNCONFIRMED", "private details"));
  const close = vi.fn().mockResolvedValue(undefined);
  const spy = vi
    .spyOn(BrowserPool.prototype, "acquire")
    .mockResolvedValueOnce({ request, close } as unknown as Webpilot)
    .mockRejectedValueOnce(new WebpilotError("BUSY", "full"));
  try {
    const reply = await post(body);
    expect(reply.status).toBe(504);
    expect(await reply.json()).toEqual({
      status: 504,
      error: "UNCONFIRMED",
      completed: 1,
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
    expect((await post(body)).status).toBe(429);
  } finally {
    spy.mockRestore();
  }
});
test("streams one bounded event per step, never repeats results in final frame", async () => {
  const request = vi.fn().mockResolvedValue({ status: "ok", text: "one" }),
    close = vi.fn().mockResolvedValue(undefined);
  const spy = vi
    .spyOn(BrowserPool.prototype, "acquire")
    .mockResolvedValueOnce({ request, close } as unknown as Webpilot);
  try {
    const socket = new WebSocket(
      api.url.replace("http:", "ws:") + "/v1/stream",
      { headers },
    );
    const frames: unknown[] = [];
    socket.on("message", (data) => frames.push(JSON.parse(data.toString())));
    await once(socket, "open");
    socket.send(
      JSON.stringify({
        steps: [{ op: "navigate", url: "https://example.org/" }],
      }),
    );
    await once(socket, "close");
    expect(frames).toEqual([
      { index: 0, result: { status: "ok", text: "one" } },
      { done: true, status: 200 },
    ]);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    spy.mockRestore();
  }
});
test("caps oversized output and enforces the service deadline", async () => {
  const short = await serve({
    tenants: [{ token, hosts: ["example.org"] }],
    deadlineMs: 120,
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce({ status: "ok", text: "x".repeat(65537) })
    .mockImplementationOnce(async (_, signal: AbortSignal) => {
      await once(signal, "abort");
      throw Error("aborted");
    });
  const close = vi.fn().mockResolvedValue(undefined);
  const spy = vi
    .spyOn(BrowserPool.prototype, "acquire")
    .mockResolvedValue({ request, close } as unknown as Webpilot);
  try {
    for (let i = 0; i < 2; i++) {
      const reply = await fetch(short.url + "/v1/run", {
        method: "POST",
        headers,
        body: JSON.stringify({
          steps: [{ op: "navigate", url: "https://example.org/" }],
        }),
      });
      expect(reply.status).toBe(504);
      expect((await reply.text()).length).toBeLessThan(100);
    }
  } finally {
    spy.mockRestore();
    await short.close();
  }
});
