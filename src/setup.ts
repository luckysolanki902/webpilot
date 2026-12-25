import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
export async function setup(install: boolean) {
  if (install) {
    const file = createRequire(import.meta.url).resolve(
      "playwright/package.json",
    );
    execFileSync(
      process.execPath,
      [join(dirname(file), "cli.js"), "install", "chromium", "--only-shell"],
      { stdio: "inherit" },
    );
  }
  try {
    const browser = await chromium.launch({
      executablePath: process.env.WP_CHROMIUM,
    });
    try {
      console.log(
        JSON.stringify({
          node: process.version,
          platform: process.platform,
          chromium: browser.version(),
          customExecutable: Boolean(process.env.WP_CHROMIUM),
        }),
      );
    } finally {
      await browser.close();
    }
  } catch {
    throw Error(
      "Cannot launch Chromium. Run wpilot install and check OS dependencies or WP_CHROMIUM.",
    );
  }
}
