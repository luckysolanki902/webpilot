import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      thresholds: {
        lines: 65,
        statements: 62,
        functions: 62,
        branches: 62,
        "src/backend/**/*.ts": {
          lines: 92,
          statements: 90,
          branches: 85,
          functions: 90,
        },
        "src/core/**/*.ts": {
          lines: 80,
          statements: 80,
          branches: 80,
          functions: 75,
        },
      },
      include: ["src/**/*.ts"],
      reporter: ["text", "json-summary"],
    },
    fsModuleCachePath: "node_modules/.vitest-cache",
    testTimeout: 15000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
