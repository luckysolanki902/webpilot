# Latency breakdown

Measure the operation a user is waiting for. A backend that starts a new browser for every job pays different costs from an agent that keeps a tab open. Record the whole trip as well as the individual steps.

## Measure the first fill

A warm editing benchmark starts after navigation. The first detailed receipt in a fresh Webpilot 5.3 process can also initialize the tokenizer for exact history counts. To capture that work, run the first edit before any other browser operation that produces a detailed receipt.

Save this as `timing.mjs` and run `node timing.mjs` with the browser installed. The script opens the [practice form](/practice/), edits two fields twice and checks that the expected values remain in the page. It never submits the form.

```js
import { Webpilot } from "webpilot-cli";
import { performance } from "node:perf_hooks";

const start = performance.now();
const app = await Webpilot.launch();
try {
  const launched = performance.now();
  await app.open("https://webpilot.luckysolanki.com/practice/", {
    snapshot: false
  });
  const opened = performance.now();
  console.log({ launchMs: launched - start, openMs: opened - launched });

  for (const destination of ["Kyoto", "Lisbon"]) {
    const fields = { destination, notes: "Window seat" };
    const before = performance.now();
    const result = await app.fillNamed(fields, { stableMs: 0 });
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

The example uses immediate readback to match the [library measurements](/benchmarks/#form-timings-by-site). Keep the default stability window for sites with delayed validation and check the application’s final state. A successful readback alone cannot prove that a server accepted a change.

## Track queued requests

Record arrival, dispatch, browser acquisition, page opening, action completion and release for each request. Measure queue time from arrival to dispatch and total latency from arrival to completion. Compute percentiles from those individual durations. Adding stage percentiles can combine timings from different users.

Look at [both queued runs](/benchmarks/#user-latency-with-two-slots-and-four-arrivals). A slow navigation can keep a browser slot occupied while other users wait. If queue time grows while processing stays steady, measure available CPU and memory before increasing capacity. Inspect the slowest site's timings separately.

## Measure the cost of keeping a page ready

A [reserved page](/benchmarks/#cold-warm-and-reserved-starts) reduces work at dispatch by doing it during idle time. Include priming time and resident memory in capacity planning. Reserve only unused, unauthenticated contexts and close each after checkout. See [queues and profiles](/backend/) for account isolation and cancellation.

## Profile individual actions

Compare [instrumented calls](/benchmarks/#where-time-goes-inside-53) with the end-to-end result. Uploads check that the selected file survives the page's event handlers. Prompts involve both locating the trigger and dispatching a trusted press. For PDFs, match paper size, margins, tagging and output encoding before comparing latency. Keep correctness checks enabled in each run.
