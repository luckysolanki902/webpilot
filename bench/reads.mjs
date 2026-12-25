import { Engine } from "../dist/core/engine.js";
import { count } from "../dist/core/view.js";
import { writeFileSync } from "node:fs";
const tasks = [
  { url: "https://quotes.toscrape.com/", contains: "Login" },
  { url: "https://books.toscrape.com/", contains: "Travel" },
  { url: "https://the-internet.herokuapp.com/", contains: "Checkboxes" },
];
const data = [];
const e = new Engine();
try {
  await e.request({ op: "snapshot" });
  for (let round = 1; round <= 4; round++) {
    for (const concurrency of round % 2 ? [1, 3] : [3, 1]) {
      const start = performance.now();
      const reply = await e.request({
        op: "parallel_read",
        tasks,
        concurrency,
        timeout: 45000,
        budget: 24,
      });
      const ms = Math.round(performance.now() - start);
      const items = JSON.parse(reply.text);
      const found = tasks.filter(
        ({ contains }, i) =>
          items[i].status === "matched" && items[i].text.startsWith(contains),
      ).length;
      const row = {
        name: "Webpilot x" + concurrency,
        round,
        found,
        pass: reply.status === "verified" && found === tasks.length,
        ms,
        tokens: count(reply.text),
      };
      data.push(row);
      console.log(row);
      writeFileSync(
        process.env.RESULTS ?? "bench/latest.json",
        JSON.stringify(data, null, 2) + "\n",
      );
    }
  }
} finally {
  await e.close();
}
if (data.some((r) => !r.pass)) process.exitCode = 1;
