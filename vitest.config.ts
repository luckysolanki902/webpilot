import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    fsModuleCachePath: "node_modules/.vitest-cache",
    testTimeout: 15000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
