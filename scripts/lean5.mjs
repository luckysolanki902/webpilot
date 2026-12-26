// Reuse the complete ten-account fixture. All ten jobs enter the same
// ProfilePool immediately. Gate mounted contexts separately from restoration.
import assert from "node:assert/strict";
import { ProfilePool, Scheduler } from "../dist/backend/index.js";
import { runAccountLoad } from "./load4.mjs";

const width = { "--two": 2, "--three": 3 }[process.argv[2]];
assert.ok(Number.isInteger(width), "Specify --two or --three");
class CappedPool extends ProfilePool {
  #slots = new Scheduler({ capacity: width });
  #arrivals = 0;
  async run(request, work) {
    assert.equal(request.beforeAcquire, undefined);
    const key = String(++this.#arrivals);
    const ready = Promise.withResolvers();
    const done = Promise.withResolvers();
    let ticket;
    try {
      return await super.run(
        {
          ...request,
          beforeAcquire: (signal) => {
            ticket = this.#slots.run(
              key,
              async () => {
                // Hold one permit through verification, editing, saving and close.
                // No context is created until the grant, so all wait is in queueMs.
                assert.ok(this.mounted + this.mounting < width);
                ready.resolve();
                await done.promise;
              },
              { signal },
            );
            ticket.catch(ready.reject);
            return ready.promise;
          },
        },
        work,
      );
    } finally {
      done.resolve();
      await ticket;
    }
  }
  async close() {
    this.#slots.close();
    await super.close();
  }
}
await runAccountLoad({
  ProfilePool: CappedPool,
  benchmark: true,
  measurePreparation: true,
});
