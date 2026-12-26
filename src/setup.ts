import {
  browserTypes,
  installArgs,
  launchBrowser,
  LaunchError,
} from "./core/browser.js";
import { execFileSync } from "node:child_process";
export async function setup(
  install: boolean,
  browserName: keyof typeof browserTypes = "chromium",
  headed = false,
) {
  if (install)
    execFileSync(process.execPath, installArgs(browserName, headed), {
      stdio: "inherit",
    });
  try {
    const browser = await launchBrowser(browserName, {
      headless: !headed,
      executablePath:
        browserName === "chromium" ? process.env.WP_CHROMIUM : undefined,
    });
    try {
      console.log(
        JSON.stringify({
          node: process.version,
          platform: process.platform,
          [browserName]: browser.version(),
          customExecutable:
            browserName === "chromium" && Boolean(process.env.WP_CHROMIUM),
        }),
      );
    } finally {
      await browser.close();
    }
  } catch (error) {
    if (error instanceof LaunchError && error.reason !== "failed") throw error;
    throw Error(
      "Cannot launch " +
        browserName +
        ". Check OS dependencies" +
        (browserName === "chromium" && process.env.WP_CHROMIUM
          ? " and WP_CHROMIUM."
          : "."),
    );
  }
}
