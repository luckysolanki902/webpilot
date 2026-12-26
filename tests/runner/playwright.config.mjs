import { defineConfig } from "webpilot-cli/test";
export default defineConfig({
  testMatch: "*.pw.mjs",
  workers: 1,
  retries: 0,
  outputDir: "../../test-results/runner",
  snapshotPathTemplate: "{testDir}/../../test-results/golden/{arg}{ext}",
  reporter: [
    ["list"],
    ["json", { outputFile: "../../test-results/runner.json" }],
    ["html", { open: "never", outputFolder: "../../playwright-report" }],
  ],
  use: { viewport: { width: 320, height: 200 }, trace: "on", video: "on" },
});
