// Diagnostic run only. Timings overlap and include Playwright transport.
import { Webpilot } from "../dist/sdk.js";
import { forms } from "./forms.mjs";
const sdk = await Webpilot.launch({ timeout: 15000 });
try {
  await sdk.snapshot();
  const page = sdk.engine.current;
  const ctx = page.context();
  let spans = [],
    zero;
  function measure(obj, method, label) {
    const original = obj[method].bind(obj);
    obj[method] = async (...args) => {
      const t = performance.now();
      const span = { op: label ?? args[0], start: +(t - zero).toFixed(2) };
      spans.push(span);
      try {
        const value = await original(...args);
        if (method === "newCDPSession") measure(value, "send");
        return value;
      } finally {
        span.ms = +(performance.now() - t).toFixed(2);
      }
    };
  }
  measure(ctx, "newCDPSession", "attach");
  for (let i = 0; i < 4; i++)
    for (const [url, site, inputs] of forms) {
      await sdk.open(url, { snapshot: false });
      spans = [];
      zero = performance.now();
      const reply = await sdk.request({
        op: "fill_form",
        fast: true,
        stableMs: 0,
        groups: [
          {
            fields: inputs.map(([, fieldName, value]) => ({
              fieldName,
              value,
            })),
          },
        ],
      });
      console.log(
        JSON.stringify({
          site,
          round: i + 1,
          ms: +(performance.now() - zero).toFixed(2),
          path: JSON.parse(reply.text).path,
          spans,
        }),
      );
    }
} finally {
  await sdk.close();
}
