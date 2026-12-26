import { browserTypes, launchBrowser } from "./core/browser.js";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
export async function setup(
  install: boolean,
  browserName: keyof typeof browserTypes = "chromium",
) {
  if (install) {
    const file = createRequire(import.meta.url).resolve(
      "playwright/package.json",
    );
    execFileSync(
      process.execPath,
      [
        join(dirname(file), "cli.js"),
        "install",
        browserName,
        ...(browserName === "chromium" ? ["--only-shell"] : []),
      ],
      { stdio: "inherit" },
    );
  }
  try {
    const browser = await launchBrowser(browserName, {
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
  } catch {
    throw Error(
      "Cannot launch " +
        browserName +
        ". Run wpilot install --browser " +
        browserName +
        " and check OS dependencies.",
    );
  }
}
