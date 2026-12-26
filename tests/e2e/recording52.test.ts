import { expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, lstat, readFile } from "node:fs/promises";
import { Webpilot } from "../../src/sdk";
import { planRecordingCleanup } from "../../src/core/controls";

it("only expires finalized real recordings that appeared in the reviewed plan", async () => {
  const root = await mkdtemp(join(tmpdir(), "wp-retention-"));
  const app = await Webpilot.launch({
    artifactsDir: root,
    tokenAccounting: "upper-bound",
  });
  try {
    await app.request({ op: "trace", action: "start" });
    await app.request({ op: "video", action: "start" });
    await app.withPage((page) =>
      page.setContent("<h1>local retention test</h1>"),
    );
    await app.request({ op: "screenshot" });
    const trace = JSON.parse(
      (await app.request({ op: "trace", action: "stop" })).text,
    );
    const age = 3600000;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + age * 2);
    const plan = await planRecordingCleanup(root, age);
    vi.restoreAllMocks();
    expect(plan.artifacts).toEqual([trace.artifact]);
    expect(plan.bytes).toBe(trace.bytes);
    expect((await readFile(join(root, trace.artifact))).length).toBe(
      trace.bytes,
    );
    const video = JSON.parse(
      (await app.request({ op: "video", action: "stop" })).text,
    );
    expect(await plan.remove()).toBe(1);
    expect(await plan.remove()).toBe(0);
    await expect(lstat(join(root, trace.artifact))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await lstat(join(root, video.artifact))).size).toBe(video.bytes);
  } finally {
    vi.restoreAllMocks();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
