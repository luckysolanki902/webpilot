import { NativePool } from "../dist/native.js";
import { tree } from "./sdk4.mjs";

export async function createNative({ targets, capacity, timeout }) {
  let pool;
  const round = (t) => Math.round(t * 1000) / 1000;
  return {
    async burst(wave) {
      const afterPrimeMiB = await tree(process.pid);
      const order = targets.map((_, i) => targets[(i + wave) % targets.length]);
      const start = performance.now();
      pool ??= new NativePool({ capacity });
      const rows = await Promise.all(
        order.map(async (target) => {
          const row = { name: target.name, pass: false, queueMs: 0 };
          try {
            const fields = target.fields?.map(([, key, value]) => [key, value]);
            const r = await pool.run({
              account: target.name.replaceAll(" ", ""),
              url: target.url,
              selector: target.selector,
              expected: target.expected,
              fields: fields ? Object.fromEntries(fields) : undefined,
              timeoutMs: timeout,
              stableMs: 100,
            });
            row.queueMs = round(r.queueMs);
            row.acquireMs = round(r.acquireMs);
            row.openMs = round(r.openMs);
            row.readMs = round(r.readMs);
            if (
              r.truncated ||
              r.text !== target.expected ||
              r.checked !== (fields?.length ?? 0)
            )
              throw Error();
            row.output = [r.text];
            if (fields) {
              row.fillMs = round(r.fillMs);
              row.short = r.checked + "/" + r.checked + " checked (cdp)";
              row.output.push(row.short);
            }
            row.pass = true;
          } catch (e) {
            row.error = e.code || "unverified";
          }
          row.elapsedMs = row.inclusiveMs = round(performance.now() - start);
          row.processingMs = round(row.elapsedMs - row.queueMs);
          return row;
        }),
      );
      return { primeMs: 0, afterPrimeMiB, rows };
    },
    async close() {
      await pool?.close();
    },
  };
}
