// Build 4.0 separately and set WEBPILOT40. Each burst rotates the four
// independently checked targets from sdk4.mjs, with no retries or submissions.
import { resolve } from "node:path";
import { runComparison } from "./sdk4.mjs";
await runComparison({
  choices: ["4.0-compact", "5.0-compact", "5.0-native"],
  baseline: resolve(process.env.WEBPILOT40 || "bench/node_modules/webpilot40"),
  baselineVersion: "4.0.0",
  candidateVersion: "5.0.",
  note: "4.0 and 5.0 SDKs use the same compact reads, scheduler, verified form receipts, and optional page priming. 5.0 native uses Rust without priming. Native output projects checked counts as a compact receipt, e.g. 2/2 checked (cdp). Compare compactTokens across all variants and inclusive figures for total user latency.",
  entry: import.meta.url,
  report: "bench/sdk5-public.json",
  output: "bench/sdk5-public.json",
  async createNative(options) {
    const { createNative } = await import("./native5-adapter.mjs");
    return createNative(options);
  },
});
