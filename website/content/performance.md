# Latency breakdown

Measure the operation a user is waiting for. A backend that starts a new browser for every job pays different costs from an agent that keeps a tab open. Record the whole trip as well as the individual steps.

## Measure the first fill

In the [Webpilot 5.4 first-visit test](/benchmarks/#first-visit-to-a-form), immediate verification took 28.75 ms at the median and 33.17 ms at p95. With the default 100 ms stability window, the median was 133.63 ms. The [warm session test](/benchmarks/#form-timings-by-site) measured a 7.50 ms median edit after earlier tasks in the same browser. The warm figure alone cannot predict first-use latency.

Webpilot counts standard form receipts exactly from their known structure. A separate reference encoder checked those counts after each first visit. The 25 ms target applied to the immediate edit only. Five of 12 first visits met it. The browser still needs to find and focus each control, deliver the input and verify the resulting values.

Save this as `timing.mjs` and run `node timing.mjs` with Chromium installed. Then run `node timing.mjs --immediate` in a new process. The script edits the [practice form](/practice/) twice and checks the field values after each call. It never submits the form. This example uses a different page from the published trials.

```js
import { Webpilot } from "webpilot-cli";
import { performance } from "node:perf_hooks";

const immediate = process.argv.includes("--immediate");
const start = performance.now();
const app = await Webpilot.launch();
try {
  await app.withPage(async () => {});
  const ready = performance.now();
  await app.open("https://webpilot.luckysolanki.com/practice/", {
    snapshot: false
  });
  const opened = performance.now();

  for (const destination of ["Kyoto", "Lisbon"]) {
    const fields = { destination, notes: "Window seat" };
    const before = performance.now();
    const result = await app.fillNamed(fields, immediate ? { stableMs: 0 } : {});
    const returned = performance.now();
    if (result.status !== "verified") throw Error(result.status);
    await new Promise(resolve => setTimeout(resolve, 100));
    await app.withPage(async page => {
      for (const [name, expected] of Object.entries(fields)) {
        const actual = await page.locator('[name="' + name + '"]').inputValue();
        if (actual !== expected) throw Error("Value changed for " + name);
      }
    });
    console.log({
      destination,
      immediate,
      readyMs: ready - start,
      openMs: opened - ready,
      fillMs: returned - before,
      throughCheckMs: performance.now() - before,
      sinceLaunchMs: returned - start
    });
  }
} finally {
  await app.close();
}
```

The first `sinceLaunchMs` includes launch, navigation and the first receipt. The second also includes the first independent check. Compare the two `fillMs` values to see how much the action varies in a single session. Repeat in new Node processes to measure first use. A single observation cannot estimate p95.

Keep the default stability window for sites with delayed validation and check the application’s final state. A successful readback alone cannot prove that a server accepted a change.

## Track queued requests

Record arrival, dispatch, browser acquisition, page opening, action completion and release for each request. Measure queue time from arrival to dispatch and total latency from arrival to completion. Compute percentiles from those individual durations. Adding stage percentiles can combine timings from different users.

Look at [both queued runs](/benchmarks/#user-latency-with-two-slots-and-four-arrivals). A slow navigation can keep a browser slot occupied while other users wait. If queue time grows while processing stays steady, measure available CPU and memory before increasing capacity. Inspect the slowest site's timings separately.

## Measure the cost of keeping a page ready

A [reserved page](/benchmarks/#cold-warm-and-reserved-starts) reduces work at dispatch by doing it during idle time. Include priming time and resident memory in capacity planning. Reserve only unused, unauthenticated contexts and close each after checkout. See [queues and profiles](/backend/) for account isolation and cancellation.

## Profile individual actions

Compare [instrumented calls](/benchmarks/#where-time-goes-inside-54) with the end-to-end result. Uploads check that the selected file survives the page's event handlers. Prompts involve both locating the trigger and dispatching a trusted press. For PDFs, match paper size, margins, tagging and output encoding before comparing latency. Keep correctness checks enabled in each run.
