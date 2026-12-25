import type { Engine } from "./engine.js";
import { z } from "zod";
import { setTimeout as pause } from "node:timers/promises";
const id = z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/);
const envelope = z
  .object({
    id,
    op: z.string(),
    frames: z.number().int().min(1).max(300).optional(),
  })
  .passthrough();
export async function stream(
  engine: Engine,
  input: AsyncIterable<string>,
  write: (line: string) => Promise<void>,
) {
  const pending = new Map<
    string,
    { task: Promise<void>; abort: AbortController }
  >();
  let output = Promise.resolve();
  let broken = false;
  const send = (event: object) => {
    output = output
      .then(async () => {
        if (!broken) await write(JSON.stringify(event));
      })
      .catch(() => {
        broken = true;
        for (const { abort } of pending.values()) abort.abort();
        engine.cancel();
      });
    return output;
  };
  try {
    for await (const line of input) {
      if (broken) break;
      if (!line.trim()) continue;
      let request: z.infer<typeof envelope>;
      try {
        request = envelope.parse(JSON.parse(line));
      } catch {
        await send({ status: "failed", text: "Invalid stream request" });
        continue;
      }
      const { id: key, frames, ...cmd } = request;
      if (pending.has(key)) {
        await send({
          id: key,
          event: "rejected",
          status: "failed",
          text: "Duplicate pending id",
        });
        continue;
      }
      if (cmd.op === "cancel") {
        const active =
          typeof cmd.target === "string" ? pending.get(cmd.target) : undefined;
        if (active) active.abort.abort();
        await send({
          id: key,
          event: "result",
          status: active ? "ok" : "failed",
          text: active ? "Cancellation requested" : "Unknown pending id",
        });
        continue;
      }
      if (pending.size >= 16 || (frames && cmd.op !== "observe")) {
        await send({
          id: key,
          event: "rejected",
          status: "failed",
          text: "Invalid stream mode or queue full",
        });
        continue;
      }
      const abort = new AbortController();
      const task = (async () => {
        let args = cmd;
        if (
          frames &&
          !cmd.after &&
          typeof cmd.waitMs === "number" &&
          Number.isInteger(cmd.waitMs) &&
          cmd.waitMs > 0 &&
          cmd.waitMs <= 30000
        ) {
          args = { ...cmd, waitMs: 0 };
        }
        for (let i = 0; !broken && i < (frames ?? 1); i++) {
          const r = await engine.request(
            args,
            abort.signal,
            (index, op, status) => {
              void send({ id: key, event: "step", index, op, status });
            },
          );
          const final =
            i + 1 === (frames ?? 1) ||
            r.status === "failed" ||
            abort.signal.aborted;
          await send({ id: key, event: final ? "result" : "update", ...r });
          if (final) break;
          const after = Number(r.text.match(/^v(\d+)/)?.[1]);
          args = { ...cmd, after, waitMs: cmd.waitMs ?? 1000 };
          if (!cmd.waitMs && cmd.waitMs !== undefined) await pause(80);
        }
      })().finally(() => pending.delete(key));
      pending.set(key, { task, abort });
    }
  } finally {
    await Promise.allSettled(Array.from(pending.values(), (x) => x.task));
    await output;
    if (broken) throw Error("Stream output closed");
  }
}
