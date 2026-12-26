// Test a fresh consumer installation outside the checkout, including the
// actual npm bin symlinks. Chromium only contacts a loopback test fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { name, version } = JSON.parse(readFileSync("package.json", "utf8"));
const filename =
  [
    name,
    version,
    process.platform,
    process.arch,
    ...(process.platform === "linux" ? ["glibc"] : []),
  ].join("-") + ".tgz";
const path = resolve("native/target/packages", filename);
const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
assert.equal(
  readFileSync(path + ".sha256", "utf8"),
  digest + "  " + filename + "\n",
);
const dir = mkdtempSync(join(tmpdir(), "wp-native-"));
try {
  execFileSync(
    "npm",
    [
      "install",
      "--prefix",
      dir,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      path,
    ],
    { cwd: dir, stdio: "inherit" },
  );
  const installed = join(dir, "node_modules", name);
  const meta = JSON.parse(
    readFileSync(join(installed, "package.json"), "utf8"),
  );
  assert.equal(meta.version, version);
  assert.equal(meta.private, true);
  assert.deepEqual(meta.os, [process.platform]);
  assert.deepEqual(meta.cpu, [process.arch]);
  assert.equal(meta.scripts, undefined);
  for (const alias of ["webpilot", "wpilot"]) {
    const cmd = join(dir, "node_modules/.bin", alias);
    assert.equal(
      execFileSync(cmd, ["--version"], {
        cwd: dir,
        env: { ...process.env, PATH: "/nonexistent" },
        encoding: "utf8",
      }).trim(),
      version,
    );
    const stats = JSON.parse(
      execFileSync(cmd, ["--agent"], {
        cwd: dir,
        input: '{"op":"stats"}\n',
        timeout: 15000,
        encoding: "utf8",
      }),
    );
    assert.equal(stats.status, "ok");
    assert.equal(JSON.parse(stats.text).actions, 0);
  }
  for (const native of [false, true]) {
    const client = new Client({ name: "native-smoke", version });
    try {
      await client.connect(
        new StdioClientTransport({
          command: join(dir, "node_modules/.bin/wpilot"),
          args: ["--mcp", "--compact", ...(native ? ["--native"] : [])],
          env: Object.fromEntries(
            Object.entries(process.env).filter(([name]) =>
              [
                "WP_CHROMIUM",
                "PLAYWRIGHT_BROWSERS_PATH",
                "XDG_CACHE_HOME",
                "TMPDIR",
              ].includes(name),
            ),
          ),
          cwd: dir,
        }),
      );
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), [
        ...(native ? ["native_read"] : []),
        "web_help",
        "web_step",
      ]);
      if (native) {
        const rejected = await client.callTool({
          name: "native_read",
          arguments: {
            url: "http://127.0.0.1/",
            selector: "main",
            fields: { note: "unexpected" },
          },
        });
        assert.equal(rejected.isError, true);
      }
      const stats = await client.callTool({
        name: "web_step",
        arguments: { op: "stats" },
      });
      assert.notEqual(stats.isError, true);
      assert.match(JSON.stringify(stats.content), /actions/);
    } finally {
      await client.close();
    }
  }

  writeFileSync(
    join(dir, "probe.mjs"),
    String.raw`import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {Webpilot} from "webpilot-cli";
import {BrowserWorker} from "webpilot-cli/backend";
import {NativePool} from "webpilot-cli/native";
assert.equal(typeof Webpilot.launch, "function");
assert.equal(typeof BrowserWorker, "function");
const server=createServer((_req,res)=>{
  res.setHeader("content-type","text/html; charset=utf-8");
  res.end('<main>Local fixture</main><label>Note<input name="note"></label>');
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const pool=new NativePool({capacity:1,sandbox:false});
try {
  const task={account:"synthetic",url:"http://127.0.0.1:"+server.address().port+"/",selector:"main",fields:{note:"test input"}};
  await assert.rejects(pool.run({...task,expected:"Wrong identity"}));
  const row=await pool.run({...task,expected:"Local fixture"});
  assert.equal(row.text,"Local fixture");
  assert.equal(row.checked,1);
  assert.equal(row.truncated,false);
  assert.equal(JSON.stringify(row).includes("test input"),false);
}finally{
  await pool.close();
  server.close();
}
`,
  );
  execFileSync(process.execPath, ["probe.mjs"], {
    cwd: dir,
    timeout: 45000,
    stdio: "inherit",
  });
  console.log(
    "Verified native package, both aliases, agent, MCP and SDK browser execution.",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
