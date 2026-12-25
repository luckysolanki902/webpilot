// Explicitly opt in to this live test. No server credentials are persisted.
import { randomBytes } from "node:crypto";
import { serve } from "../dist/service.js";
import { WebSocket } from "ws";
import { once } from "node:events";
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
const token = randomBytes(32).toString("hex");
const api = await serve({ tenants: [{ token, hosts: ["playwright.dev"] }] });
const steps = [
  { op: "navigate", url: "https://playwright.dev/", budget: 60 },
  { op: "extract", selector: "h1", limit: 1 },
];
try {
  const { stdout } = await promisify(execFile)(
    "python3",
    [
      "-c",
      `import json,os
from webpilot import Webpilot
result=Webpilot(os.environ["TOKEN"],${new URL(api.url).port}).run(json.loads(os.environ["STEPS"]))
assert "Playwright" in result[1]["text"] or "testing" in result[1]["text"].lower()
print("Python REST passed")`,
    ],
    {
      cwd: "python",
      env: {
        PATH: process.env.PATH,
        TOKEN: token,
        STEPS: JSON.stringify(steps),
      },
      timeout: 40000,
    },
  );
  console.log(stdout.trim());
  const socket = new WebSocket(api.url.replace("http:", "ws:") + "/v1/stream", {
    headers: { authorization: "Bearer " + token },
  });
  const messages = [];
  socket.on("message", (s) => messages.push(JSON.parse(s.toString())));
  await once(socket, "open");
  socket.send(JSON.stringify({ steps }));
  await once(socket, "close");
  assert.deepEqual(
    messages.map((m) => m.index),
    [0, 1, undefined],
  );
  assert.equal(messages.at(-1).status, 200);
  assert.match(messages[1].result.text, /playwright|testing/i);
  console.log("WebSocket passed");
} finally {
  await api.close();
}
