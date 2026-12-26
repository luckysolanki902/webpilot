// Run from the checkout after npm run build and installing Chromium.
// This local fixture represents a first-party service. It never contacts an external site.
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import {
  JobStore,
  BrowserWorker,
  ProfilePool,
  compactView,
  compactReceipt,
} from "webpilot-cli/backend";

const site = createServer((req, res) => {
  const enrollment = req.url.match(/^\/enroll\/(sample[0-9])$/)?.[1];
  const user = req.headers.cookie?.match(/^sample=(sample[0-9])$/)?.[1];
  if (enrollment)
    res.setHeader(
      "Set-Cookie",
      "sample=" + enrollment + "; HttpOnly; SameSite=Strict; Path=/",
    );
  res.setHeader("Content-Type", "text/html");
  res.end(
    "<main>" +
      (enrollment ?? user ?? "guest") +
      "</main><label>Title<input name='title'></label>",
  );
});
site.listen(0, "127.0.0.1");
await once(site, "listening");
const origin = "http://127.0.0.1:" + site.address().port;
// Use a private local path and a stable secret from your key manager in production.
const store = new JobStore({ path: ":memory:", key: randomBytes(32) });
const pool = new ProfilePool({ capacity: 4, restoreConcurrency: 2 });
const worker = new BrowserWorker({
  store,
  pool,
  tenant: "demo",
  async plan({ payload }) {
    // Do expensive inference here. Pass only approved facts to the model.
    if (typeof payload.title !== "string" || payload.title.length > 100)
      throw Error();
    return payload.title;
  },
  profile({ account, payload }) {
    // Simulated enrollment on this fixture only. Use a separate, authenticated
    // sign-in flow to bind a real account. Never derive identity from page text alone.
    const enroll = payload.step === "enroll";
    return {
      origins: [origin],
      requireState: !enroll,
      verify: async (app) => {
        await app.open(enroll ? origin + "/enroll/" + account : origin, {
          snapshot: false,
        });
        return (await compactView(app, { selector: "main" })).text === account;
      },
    };
  },
  async execute(app, title) {
    // Prepare a draft. Submission is a separate approved operation.
    return compactReceipt(await app.fillNamed({ title }));
  },
});
try {
  for (const step of ["enroll", "resume"]) {
    const jobs = Array.from({ length: 10 }, (_, i) =>
      worker.enqueue({
        tenant: "demo",
        account: "sample" + i,
        idempotencyKey: step + "-" + i,
        payload: { step, title: "Draft " + i },
      }),
    );
    await worker.drain();
    const rows = jobs.map((job) => store.get("demo", job.id));
    for (const row of rows) assert.equal(row.status, "succeeded");
    console.table(
      rows.map(({ account, result }) => ({
        step,
        account,
        receipt: result.value,
        queueMs: Math.round(result.timing.queueMs),
        processingMs: Math.round(result.timing.processingMs),
        elapsedMs: Math.round(result.timing.totalMs),
      })),
    );
  }
} finally {
  await worker.close();
  await pool.close();
  store.close();
  site.close();
}
