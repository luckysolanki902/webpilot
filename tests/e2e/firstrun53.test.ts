import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

// Run the built CLI, SDK and MCP server against empty private browser caches.
// Playwright's real installer downloads from a loopback mirror, built from the
// test browser. The normal cache is only read and no public host is contacted.
const cli = resolve("dist/index.js");
const full = chromium.executablePath();
const [source] = full.split(/[\\/]chromium-\d/);
const revision = /chromium-(\d+)/.exec(full)![1];
const shell = "chromium_headless_shell-" + revision;
let root: string, cache: string, mirror: string, site: string;
let downloads: string[] = [],
  visits = 0,
  healthy = true,
  stalled = false;
const archives = new Map<string, string>();
const files = createServer((req, res) => {
  if (req.url === "/page") {
    visits++;
    res.setHeader("content-type", "text/html");
    return res.end("<title>First</title><h1>Ready</h1>");
  }
  if (!req.url?.endsWith(".zip")) return res.writeHead(404).end();
  downloads.push(req.url);
  if (stalled) return;
  const kind = /headless-shell/.test(req.url)
    ? "shell"
    : /ffmpeg/.test(req.url)
      ? "ffmpeg"
      : "";
  const zip = archives.get(kind);
  if (!healthy || !zip) return res.writeHead(404).end();
  createReadStream(zip).pipe(res);
});
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "wp53-"));
  const builds = await readdir(source);
  for (const [kind, prefix] of [
    ["shell", shell],
    ["ffmpeg", "ffmpeg-"],
  ]) {
    const name = builds.find((n) => n.startsWith(prefix));
    if (!name) continue;
    const zip = join(root, kind + ".zip");
    execFileSync(
      "zip",
      ["-q", "-r", "-y", "-0", zip, ".", "-x", "INSTALLATION_COMPLETE"],
      { cwd: join(source, name) },
    );
    archives.set(kind, zip);
  }
  files.listen(0, "127.0.0.1");
  await once(files, "listening");
  mirror = "http://127.0.0.1:" + (files.address() as AddressInfo).port;
  site = mirror + "/page";
}, 60000);
beforeEach(async () => {
  cache = await mkdtemp(join(root, "c"));
  downloads = [];
  visits = 0;
  healthy = true;
  stalled = false;
});
afterAll(async () => {
  files.closeAllConnections();
  files.close();
  await rm(root, { recursive: true, force: true });
});

type Env = Record<string, string>;
function environment(extra: Env = {}) {
  const env: Env = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      value !== undefined &&
      !/^(?:WP_CHROMIUM|WEBPILOT_|PLAYWRIGHT_|npm_config_)/i.test(key)
    )
      env[key] = value;
  return {
    ...env,
    PLAYWRIGHT_BROWSERS_PATH: cache,
    PLAYWRIGHT_DOWNLOAD_HOST: mirror,
    TMPDIR: root,
    ...extra,
  };
}
function start(args: string[], extra?: Env) {
  const child = spawn(process.execPath, args, { env: environment(extra) });
  const text = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"] as const)
    child[name].setEncoding("utf8").on("data", (s) => (text[name] += s));
  const done = new Promise<{ code: number | null } & typeof text>((r) =>
    child.once("close", (code) => r({ code, ...text })),
  );
  return { child, done, text };
}
function run(args: string[], input?: string, extra?: Env) {
  const p = start([cli, ...args], extra);
  p.child.stdin.end(input);
  return p.done;
}
const goto = () => "goto " + site + "\n";
const shells = () => downloads.filter((u) => u.includes("headless-shell"));
const command = (engine: string, headed = false) =>
  `wpilot install --browser ${engine}${headed ? " --headed" : ""}`;
const missing = (engine: string, headed = false) =>
  `${headed ? "Headed " : ""}${engine} is not installed. Run ${command(engine, headed)} and retry.`;
const off = { WEBPILOT_SKIP_BROWSER_INSTALL: "1" };

test("the first goto installs Chromium once, continues, and later starts are silent", async () => {
  const first = await run(["--pipe"], goto());
  expect(first).toMatchObject({ code: 0 });
  expect(first.stdout).toContain("Ready");
  expect(first.stdout).not.toMatch(/install|download|Webpilot:/i);
  expect(first.stderr).toContain("installing chromium for first use");
  for (const line of first.stderr.trim().split("\n"))
    expect(line).toMatch(/^Webpilot: |^\(|ExperimentalWarning/);
  expect(first.stderr).not.toContain(cache);
  expect(shells()).toHaveLength(1);
  expect(visits).toBe(1);

  const warm = await run(
    ["--agent"],
    JSON.stringify({ op: "navigate", url: site }) + "\n",
  );
  expect(JSON.parse(warm.stdout).status).toBe("ok");
  expect(warm.stderr).not.toContain("Webpilot:");
  expect(shells()).toHaveLength(1);
  expect(visits).toBe(2);
}, 60000);

test("separate processes starting together share one download", async () => {
  const runs = await Promise.all(
    Array.from({ length: 3 }, () => run(["--pipe"], goto())),
  );
  for (const r of runs) {
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Ready");
  }
  expect(shells()).toHaveLength(1);
  expect(visits).toBe(3);
}, 90000);

test("an SDK pool shares one install and can opt out", async () => {
  const script = join(root, "sdk.mjs");
  await writeFile(
    script,
    `import { BrowserPool } from ${JSON.stringify(pathToFileURL(resolve("dist/sdk.js")).href)};
    const off = new BrowserPool({ autoInstall: false });
    const refused = await off.acquire().catch((e) => [e.code, e.message]);
    await off.close();
    const pool = new BrowserPool({ capacity: 4, browserCount: 2 });
    const seen = await Promise.all(Array.from({ length: 4 }, () => pool.use(async (app) => {
      await app.open(${JSON.stringify(site)}, { snapshot: false });
      return (await app.extract({ selector: "h1", full: true })).text;
    })));
    await pool.close();
    console.log(JSON.stringify({ refused, seen }));`,
  );
  const p = start([script]);
  p.child.stdin.end();
  const { stdout, code } = await p.done;
  expect(code).toBe(0);
  expect(JSON.parse(stdout)).toEqual({
    refused: ["FAILED", missing("chromium")],
    seen: Array(4).fill("Ready"),
  });
  expect(shells()).toHaveLength(1);
}, 60000);

test("closing a pool does not wait for a stalled download", async () => {
  stalled = true;
  const script = join(root, "stalled.mjs");
  await writeFile(
    script,
    `import { BrowserPool } from ${JSON.stringify(pathToFileURL(resolve("dist/sdk.js")).href)};
    const pool = new BrowserPool();
    const waiting = pool.acquire().catch((e) => e.code);
    process.stdin.once("data", async () => {
      const start = performance.now();
      await pool.close();
      console.log(await waiting, performance.now() - start < 2000);
    });`,
  );
  const p = start([script]);
  await expect.poll(() => shells().length, { timeout: 20000 }).toBe(1);
  p.child.stdin.end("close");
  const { stdout, code } = await p.done;
  expect(stdout).toBe("FAILED true\n");
  expect(code).toBe(0);
}, 40000);

test("MCP answers discovery without a browser, then installs on first use", async () => {
  const client = new Client({ name: "first-run", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cli, "--mcp"],
      env: environment(),
      stderr: "ignore",
    }),
  );
  try {
    expect((await client.listTools()).tools.length).toBeGreaterThan(5);
    expect(downloads).toEqual([]);
    const reply = await client.callTool({
      name: "web_navigate",
      arguments: { url: site },
    });
    expect(JSON.stringify(reply.content)).toContain("Ready");
    expect(shells()).toHaveLength(1);
  } finally {
    await client.close();
  }
}, 60000);

test("the HTTP server never downloads a browser", async () => {
  const token = "x".repeat(32);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = start([cli, "--mcp-port", String(port)], {
    WEBPILOT_TOKEN: token,
  });
  const client = new Client({ name: "first-run", version: "1.0.0" });
  try {
    await expect
      .poll(
        () =>
          fetch(`http://127.0.0.1:${port}/mcp`).then(
            (r) => r.status,
            () => 0,
          ),
        { timeout: 9000 },
      )
      .toBe(401);
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/mcp`),
        { requestInit: { headers: { authorization: "Bearer " + token } } },
      ),
    );
    const reply = await client.callTool({
      name: "web_navigate",
      arguments: { url: site },
    });
    expect(JSON.stringify(reply.content)).toContain(missing("chromium"));
    expect(downloads).toEqual([]);
  } finally {
    await client.close();
    p.child.kill();
    await p.done;
  }
});

test.runIf(process.platform !== "win32")(
  "a named session installs from the foreground client",
  async () => {
    const args = ["--session", "first53"];
    try {
      const refused = await run([...args, "open", site], undefined, off);
      expect(refused.stdout).toBe("failed: " + missing("chromium") + "\n");
      // Closing a session that never had a browser must not fetch one.
      expect((await run([...args, "close"])).code).toBe(0);
      expect(downloads).toEqual([]);
      const opened = await run([...args, "open", site]);
      expect(opened).toMatchObject({ code: 0 });
      expect(opened.stdout).toContain("Ready");
      expect(opened.stderr).toContain("installing chromium");
      expect(visits).toBe(1);
    } finally {
      await run([...args, "close"]);
    }
  },
  60000,
);

test("a failed download is actionable, private and recoverable in the same REPL", async () => {
  healthy = false;
  const secret = mirror.replace("http://", "http://demo:private-token@");
  const p = start([cli, "--pipe"], { PLAYWRIGHT_DOWNLOAD_HOST: secret });
  p.child.stdin.write(goto());
  const text = `Could not install chromium automatically. Check network, proxy and cache permissions, then run ${command("chromium")} and retry.`;
  await expect
    .poll(() => p.text.stdout, { timeout: 30000 })
    .toBe("failed: " + text + "\n");
  expect(visits).toBe(0);
  healthy = true;
  p.child.stdin.end(goto());
  const { stdout, stderr } = await p.done;
  expect(stdout).toContain("Ready");
  expect(visits).toBe(1);
  for (const value of ["private-token", cache, mirror])
    expect(stdout + stderr).not.toContain(value);
}, 60000);

test("an interrupted extraction is repaired instead of reported as broken", async () => {
  const partial = join(
    cache,
    shell,
    relative(join(source, shell), await binary()),
  );
  await mkdir(dirname(partial), { recursive: true });
  await writeFile(partial, "#!/bin/sh\nexit 1\n");
  await chmod(partial, 0o755);
  const r = await run(["--pipe"], goto());
  expect(r.stdout).toContain("Ready");
  expect(shells()).toHaveLength(1);
}, 60000);
async function binary() {
  const [folder] = (await readdir(join(source, shell))).filter((n) =>
    n.startsWith("chrome-headless-shell-"),
  );
  return join(source, shell, folder, "chrome-headless-shell");
}

test.each([
  [[], off, missing("chromium")],
  [["--headed"], off, missing("chromium", true)],
  [[], { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1" }, missing("chromium")],
  [[], { npm_config_offline: "true" }, missing("chromium")],
  // Only Chromium is installed automatically.
  [["--browser", "firefox"], {}, missing("firefox")],
  [["--browser", "webkit", "--headed"], {}, missing("webkit")],
] as [string[], Env, string][])(
  "%j with %j names the exact install command and downloads nothing",
  async (flags, env, text) => {
    const [repl, agent, doctor] = await Promise.all([
      run([...flags, "--pipe"], goto(), env),
      run(
        [...flags, "--agent"],
        JSON.stringify({ op: "navigate", url: site }) + "\n",
        env,
      ),
      run([...flags, "doctor"], undefined, env),
    ]);
    expect(repl).toMatchObject({ code: 1, stdout: "failed: " + text + "\n" });
    expect(JSON.parse(agent.stdout)).toEqual({ status: "failed", text });
    expect(doctor).toMatchObject({ code: 1, stdout: "", stderr: text + "\n" });
    expect(downloads).toEqual([]);
    expect(await readdir(cache)).toEqual([]);
  },
);

test("headed mode requests the headed build", async () => {
  const r = await run(["--headed", "--pipe"], goto());
  expect(r.stdout).toContain("run " + command("chromium", true));
  expect(downloads.length).toBeGreaterThan(0);
  expect(downloads[0]).not.toContain("headless-shell");
}, 60000);

test.each([
  [
    "missing",
    "Custom browser executable not found. Check WP_CHROMIUM or executablePath.",
  ],
  ["broken", "Cannot launch chromium. Run wpilot doctor --browser chromium."],
])(
  "a %s custom executable never installs, suggests it or prints its path",
  async (mode, text) => {
    const WP_CHROMIUM = join(root, "private-" + mode);
    if (mode === "broken") {
      await writeFile(WP_CHROMIUM, "#!/bin/sh\nexit 1\n");
      await chmod(WP_CHROMIUM, 0o755);
    }
    const repl = await run(["--pipe"], goto(), { WP_CHROMIUM });
    expect(repl).toMatchObject({ code: 1, stdout: "failed: " + text + "\n" });
    const doctor = await run(["doctor"], undefined, { WP_CHROMIUM });
    expect(doctor.code).toBe(1);
    for (const { stdout, stderr } of [repl, doctor]) {
      expect(stdout + stderr).not.toMatch(/wpilot install|snapshot/);
      expect(stdout + stderr).not.toContain(WP_CHROMIUM);
    }
    expect(downloads).toEqual([]);
  },
);

test("help and version never look for a browser", async () => {
  for (const flag of ["--help", "--version", "-V"]) {
    const r = await run([flag]);
    expect(r).toMatchObject({ code: 0, stderr: "" });
  }
  expect(downloads).toEqual([]);
  expect(existsSync(join(cache, ".links"))).toBe(false);
});
