import { Engine } from "../dist/core/engine.js";
import { count } from "../dist/core/view.js";
import { resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";
if (!process.env.WP_BASELINE || !process.env.WP_CHROMIUM)
  throw Error("Set WP_BASELINE and WP_CHROMIUM");
const baseline = await import(
  pathToFileURL(resolve(dirname(process.env.WP_BASELINE), "core/engine.js"))
    .href
);
const data = [];
const url = "https://www.selenium.dev/selenium/web/web-form.html";
const engines = [
  new baseline.Engine({ timeout: 20000 }),
  new Engine({ timeout: 20000 }),
];
try {
  for (const e of engines) await e.request({ op: "snapshot" });
  for (let round = 1; round <= 6; round++) {
    for (const index of round % 2 ? [0, 1] : [1, 0]) {
      const engine = engines[index];
      const call = (op, args = {}) => engine.request({ op, ...args });
      const nav = await call("navigate", { url, full: true });
      const ref = Number(
        nav.text
          .split("\n")
          .find((l) => l.includes("checkbox Default checkbox"))
          ?.match(/@(\d+)/)?.[1],
      );
      if (!ref) throw Error("Public fixture unavailable or changed");
      const read = async (after) =>
        index
          ? call("observe", { after, budget: 96 })
          : call("snapshot", { diff: true, budget: 96 });
      const cursor = (r) => Number(r.text.match(/^v(\d+)/)?.[1]);
      const first = index ? await read() : nav;
      let after = cursor(first);
      for (let i = 0; i <= 10; i++) {
        if (i === 10) {
          const r = await call("check", { elementId: ref });
          if (r.status !== "ok") throw Error("Fixture interaction failed");
        }
        const start = performance.now();
        const reply = await read(after);
        const ms = Math.round((performance.now() - start) * 1000) / 1000;
        const pass =
          reply.status === "ok" &&
          (i === 10
            ? reply.text
                .split("\n")
                .some(
                  (line) =>
                    line.startsWith("+ ") &&
                    line.includes("Default checkbox") &&
                    line.includes("checked=true"),
                )
            : index
              ? reply.text.includes(" idle")
              : !reply.text.includes("\n"));
        if (index) after = cursor(reply);
        data.push({
          name: index ? "Webpilot 2.2" : "Webpilot 2.1",
          round,
          kind: i === 10 ? "changed" : "idle",
          ms,
          pass,
          tokens: count(reply.text),
        });
      }
      writeFileSync(
        process.env.RESULTS ?? "bench/latest.json",
        JSON.stringify(data, null, 2) + "\n",
      );
    }
  }
} finally {
  await Promise.all(engines.map((e) => e.close()));
}
if (data.some((x) => !x.pass)) process.exitCode = 1;
