import { test as base } from "playwright/test";
import { Webpilot } from "./sdk.js";
export * from "playwright/test";
/** Playwright owns the page, context, test isolation, snapshots and reporting. */
export const test = base.extend<{ pilot: Webpilot }>({
  pilot: async ({ page }, use) => {
    const pilot = Webpilot.fromPage(page);
    try {
      await use(pilot);
    } finally {
      await pilot.close();
    }
  },
});
export default test;
