import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "wp-install-"));
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
try {
  const [{ filename }] = JSON.parse(
    execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", dir],
      { encoding: "utf8" },
    ),
  );
  execFileSync(
    "npm",
    [
      "install",
      "--prefix",
      dir,
      "--ignore-scripts",
      "--no-fund",
      "--no-audit",
      join(dir, filename),
    ],
    { cwd: dir },
  );
  writeFileSync(
    join(dir, "app.mts"),
    `
    import { Webpilot, browserTool } from "webpilot-cli";
    import { serve } from "webpilot-cli/service";
    import { test, expect } from "webpilot-cli/test";
    import pw, { chromium, devices, type Page } from "webpilot-cli/playwright";
    const title=(p:Page)=>p.title();
    void [pw.firefox,devices,chromium,title];
    test("public fixture",async({pilot,page})=>{
      await pilot.request({op:"network",action:"start"});
      expect(await pilot.withPage(async p=>p===page)).toBe(true);
    });
    import { BrowserWorker, ProfilePool, JobStore, serveJobs } from "webpilot-cli/backend";
    import {NativePool} from "webpilot-cli/native";
    const scheduleRead = (pool:NativePool) => pool.run({account:"demo",url:"https://example.org/",selector:"h1"});
    void [scheduleRead,BrowserWorker, ProfilePool, JobStore, serveJobs];
    async function read(browser: Webpilot) {
      await browser.open("https://example.com");
      await browser.fillNamed({ first: "Demo" }, { stableMs: 0 });
      return browser.extract({ format: "text" });
    }
    browserTool({ docs: async () => "ok" });
    void serve;
  `,
  );
  execFileSync(
    process.execPath,
    [
      join(process.cwd(), "node_modules/typescript/bin/tsc"),
      "--strict",
      "--module",
      "nodenext",
      "--target",
      "es2022",
      "--noEmit",
      "app.mts",
    ],
    { cwd: dir, stdio: "inherit", timeout: 60000 },
  );
  const app = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
     import {Webpilot,BrowserPool,WebpilotError} from "webpilot-cli";
     import {serve} from "webpilot-cli/service";
     import {ProfilePool, JobStore, BrowserWorker, serveJobs, Scheduler} from "webpilot-cli/backend";
     if([Webpilot,BrowserPool,WebpilotError,serve,ProfilePool,JobStore,BrowserWorker,serveJobs,Scheduler].some(x=>typeof x!=="function"))throw Error();
     const pilot=await Webpilot.launch();
     try { console.log((await pilot.snapshot()).status) } finally { await pilot.close() }
  `,
    ],
    { cwd: dir, encoding: "utf8", timeout: 30000 },
  );
  assert.equal(app.trim(), "ok");
  for (const name of ["webpilot", "wpilot"]) {
    const bin = join(dir, "node_modules", ".bin", name);
    assert.equal(
      execFileSync(bin, ["--version"], { cwd: dir, encoding: "utf8" }).trim(),
      version,
    );
    const reply = JSON.parse(
      execFileSync(bin, ["--agent"], {
        cwd: dir,
        input: '{"op":"stats"}\n',
        encoding: "utf8",
        timeout: 15000,
      }),
    );
    assert.equal(reply.status, "ok");
    assert.equal(JSON.parse(reply.text).actions, 0);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
