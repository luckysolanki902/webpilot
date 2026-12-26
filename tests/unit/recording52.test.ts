import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtemp,
  rm,
  readFile,
  writeFile,
  symlink,
  truncate,
  lstat,
  readdir,
  link,
  rename,
  chmod,
} from "node:fs/promises";
import type { Page } from "playwright";
import { Controls, planRecordingCleanup } from "../../src/core/controls";

let dir: string, c: Controls;
let file: string;
const bytes = 32 * 1024 * 1024;
const video = {
  start: vi.fn(async ({ path }: { path: string }) => {
    file = path;
    await writeFile(path, "video");
  }),
  stop: vi.fn(async () => {}),
};
const trace = {
  start: vi.fn(async () => {}),
  stop: vi.fn(async (opts?: { path: string }) => {
    if (opts) await writeFile(opts.path, "trace");
  }),
};
const page = {
  screencast: video,
  context: () => ({ tracing: trace }),
} as unknown as Page;
const run = (op: "video" | "trace", action: "start" | "stop") =>
  c.run(page, { op, action }, new AbortController().signal);
beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), "wp-recording-unit-"));
  c = new Controls(dir);
});
afterEach(async () => {
  await c.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});
it("automatically discards a timed-out video and trace and clears the timers", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await run("video", "start");
  await run("trace", "start");
  await vi.advanceTimersByTimeAsync(120000);
  await c.close();
  expect(video.stop).toHaveBeenCalledTimes(1);
  expect(trace.stop).toHaveBeenCalledWith(undefined);
  expect(await readdir(dirname(file))).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});
it("watches visible output and stops oversized video before explicit stop", async () => {
  await run("video", "start");
  await truncate(file, bytes + 1);
  await vi.waitFor(() => expect(video.stop).toHaveBeenCalledOnce(), {
    timeout: 3500,
  });
  await c.close();
  await expect(lstat(file)).rejects.toMatchObject({ code: "ENOENT" });
});
it.each([0, bytes + 1])("discards a finalized file of %d bytes", async (n) => {
  await run("video", "start");
  video.stop.mockImplementationOnce(async () => truncate(file, n));
  expect((await run("video", "stop")).status).toBe("failed");
  expect(await readdir(dirname(file))).toEqual([]);
});
it("rejects empty or oversized traces and releases quota after failures", async () => {
  await run("trace", "start");
  trace.stop.mockImplementationOnce(async (opts) => {
    file = opts!.path;
    await writeFile(file, "trace");
    await truncate(file, bytes + 1);
  });
  expect((await run("trace", "stop")).status).toBe("failed");
  expect(await readdir(dirname(file))).toEqual([]);
  for (let i = 0; i < 4; i++) {
    expect((await run("video", "start")).status).toBe("ok");
    await truncate(file, bytes);
    expect((await run("video", "stop")).status).toBe("ok");
  }
  expect((await run("trace", "start")).status).toBe("failed");
});
it("removes partial results on startup or stop failure", async () => {
  video.start.mockImplementationOnce(async ({ path }) => {
    file = path;
    await writeFile(file, "partial");
    throw Error("failed");
  });
  expect((await run("video", "start")).status).toBe("failed");
  expect(await readdir(dirname(file))).toEqual([]);
  await run("video", "start");
  video.stop.mockRejectedValueOnce(Error("failed"));
  expect((await run("video", "stop")).status).toBe("failed");
  expect(await readdir(dirname(file))).toEqual([]);
});
it("coalesces close and explicit stop", async () => {
  await run("video", "start");
  await Promise.all([run("video", "stop"), c.close(), c.close()]);
  expect(video.stop).toHaveBeenCalledOnce();
  expect((await lstat(file)).mode & 0o077).toBe(0);
});
it("rechecks file identity and skips links and unmarked lookalikes", async () => {
  await run("video", "start");
  await run("video", "stop");
  const fake = join(dirname(file), "aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa.zip");
  await writeFile(fake, "untouched", { mode: 0o600 });
  const age = 10000;
  expect((await planRecordingCleanup(dir, age)).artifacts).toHaveLength(0);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * age);
  const plan = await planRecordingCleanup(dir, age);
  expect(plan.artifacts).toHaveLength(1);
  expect(plan.bytes).toBe(5);
  expect(Object.isFrozen(plan.artifacts)).toBe(true);
  const saved = file + ".bak";
  await link(file, saved);
  expect(await plan.remove()).toBe(0);
  await rm(file);
  await symlink(fake, file);
  expect(await plan.remove()).toBe(0);
  expect(await readFile(fake, "utf8")).toBe("untouched");
  await rm(file);
  await writeFile(file, "other", { mode: 0o600 });
  expect(await plan.remove()).toBe(0);
  expect(await readFile(file, "utf8")).toBe("other");
});
it("rejects root symlinks, changed directories and insecure permissions", async () => {
  await run("video", "start");
  await run("video", "stop");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
  const plan = await planRecordingCleanup(dir, 1);
  const d = dirname(file),
    moved = d + "-moved";
  await rename(d, moved);
  await symlink(moved, d);
  expect(await plan.remove()).toBe(0);
  await expect(planRecordingCleanup(d, 1)).rejects.toThrow();
  await chmod(dir, 0o777);
  await expect(planRecordingCleanup(dir, 1)).rejects.toThrow();
});
it.each([0, -1, NaN, Infinity, 0.5])(
  "requires a positive retention age %s",
  async (age) => {
    await expect(planRecordingCleanup(dir, age)).rejects.toThrow();
  },
);
it("discards a capture whose browser start completes during teardown", async () => {
  let started!: () => void;
  const opening = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => {
    finish = resolve;
  });
  video.start.mockImplementationOnce(async ({ path }) => {
    file = path;
    await writeFile(path, "capturing");
    started();
    await ready;
  });
  const pending = run("video", "start");
  await opening;
  await c.close();
  finish();
  expect((await pending).status).toBe("failed");
  expect(await readdir(dirname(file))).toEqual([]);
});
