import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Webpilot } from "../../src/sdk.js";

// A real page linked the same file from its header and footer.
let downloads = 0,
  origin: string,
  dir: string;
const server = createServer((req, res) => {
  if (req.url === "/resume.pdf") {
    downloads++;
    res.setHeader("content-disposition", 'attachment; filename="resume.pdf"');
    return res.end("resume bytes");
  }
  res.setHeader("content-type", "text/html");
  res.end(`<header><a href="/resume.pdf">Private header</a></header>
  <input type="file" class="doc"><input type="file" class="doc">
  <button class="ask" onclick="prompt('Name?')">A</button>
  <button class="ask" onclick="prompt('Name?')">B</button>
  <footer><a href="/resume.pdf">Private footer</a></footer>`);
});
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wp53-save-"));
  downloads = 0;
  return () => rm(dir, { recursive: true, force: true });
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
const link = 'a[href$="/resume.pdf"]:visible';
const duplicate =
  "Selector must match exactly one element. Narrow it and retry. No action performed.";
const exists =
  "Could not save. Output file already exists. Choose a new filename. No action performed.";
async function repl(...lines: string[]) {
  const child = spawn(process.execPath, [resolve("dist/index.js"), "--pipe"], {
    cwd: dir,
  });
  let out = "";
  for (const s of [child.stdout, child.stderr])
    s.setEncoding("utf8").on("data", (text) => (out += text));
  child.stdin.end(lines.join("\n") + "\n");
  await once(child, "close");
  return out;
}
const download = (selector: string, file: string) =>
  `download '${JSON.stringify({ origin, selector })}' --save ${file}`;

test("duplicate matches name the rule, reveal nothing and dispatch nothing", async () => {
  const app = await Webpilot.launch({ timeout: 4000 });
  try {
    await app.open(origin, { snapshot: false });
    const files = [{ name: "a.txt", mimeType: "text/plain", base64: "YQ==" }];
    for (const command of [
      { op: "download", origin, selector: link },
      { op: "upload", origin, selector: ".doc", files },
      { op: "upload", origin, selector: ".doc", files, chooser: true },
      {
        op: "dialog",
        origin,
        selector: ".ask",
        kind: "prompt",
        message: "Name?",
        accept: true,
      },
    ] as const)
      await expect(app.request(command as never)).rejects.toMatchObject({
        code: "FAILED",
        message: duplicate,
      });
    expect(downloads).toBe(0);
    const scoped = await app.request({
      op: "download",
      origin,
      selector: "header " + link,
    });
    expect(scoped.status).toBe("verified");
    expect(downloads).toBe(1);
  } finally {
    await app.close();
  }
});

test("the CLI reports duplicates and never clicks when the output exists", async () => {
  await writeFile(join(dir, "taken.pdf"), "keep me");
  await writeFile(join(dir, "taken.png"), "keep me");
  const pdf = JSON.stringify({ origin });
  const out = await repl(
    "goto " + origin,
    download(link, "new.pdf"),
    download("header " + link, "taken.pdf"),
    `pdf '${pdf}' --save taken.pdf`,
    "screenshot taken.png",
    "stats",
  );
  expect(out.split("failed: " + duplicate)).toHaveLength(2);
  expect(out.split("failed: " + exists)).toHaveLength(4);
  expect(out).not.toMatch(/taken|EEXIST|strict mode/);
  expect(downloads).toBe(0);
  for (const name of ["taken.pdf", "taken.png"])
    expect(await readFile(join(dir, name), "utf8")).toBe("keep me");
  expect((await readdir(dir)).sort()).toEqual(["taken.pdf", "taken.png"]);

  // A one-shot command keeps reporting save problems on stderr, as in 5.2.
  const single = spawn(process.execPath, [
    resolve("dist/index.js"),
    "screenshot",
    join(dir, "taken.png"),
  ]);
  const text = { stdout: "", stderr: "" };
  for (const name of ["stdout", "stderr"] as const)
    single[name].setEncoding("utf8").on("data", (part) => (text[name] += part));
  const code = await new Promise((done) => single.on("close", done));
  expect({ code, ...text }).toEqual({
    code: 1,
    stdout: "",
    stderr: exists + "\n",
  });

  const saved = await repl(
    "goto " + origin,
    download("header " + link, "new.pdf"),
  );
  expect(saved).toContain("verified: ");
  expect(downloads).toBe(1);
  expect(await readFile(join(dir, "new.pdf"), "utf8")).toBe("resume bytes");
});
