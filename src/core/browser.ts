import {
  chromium,
  firefox,
  webkit,
  devices,
  type BrowserContextOptions,
} from "playwright";
import { z } from "zod";

export const browserTypes = { chromium, firefox, webkit };
export const engineName = z.enum(["chromium", "firefox", "webkit"]);
const dimension = z.number().int().positive().max(8192);
export const viewport = z.strictObject({ width: dimension, height: dimension });
export const geo = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(1e6).optional(),
});
const profile = z.object({
  browser: engineName.optional(),
  viewport: viewport.optional(),
  device: z.string().min(1).max(128).optional(),
  timezoneId: z.string().min(1).max(128).optional(),
  locale: z.string().min(1).max(128).optional(),
  geolocation: geo.optional(),
  geolocationOrigin: z.string().min(1).max(2048).optional(),
  artifactsDir: z.string().min(1).max(4096).optional(),
  allowRoutes: z.boolean().optional(),
});
export type BrowserOptions = z.infer<typeof profile>;

// Parse launch settings before starting any browser. Device presets include screen,
// UA, touch and scale in addition to viewport. Explicit settings take precedence.
export function settings(raw: BrowserOptions) {
  const opts = profile.parse(raw);
  if (opts.device && !Object.hasOwn(devices, opts.device))
    throw Error("Unknown Playwright device");
  const { defaultBrowserType, ...device } = opts.device
    ? devices[opts.device]
    : { defaultBrowserType: undefined };
  const browser = opts.browser ?? defaultBrowserType ?? "chromium";
  if (browser === "firefox" && "isMobile" in device && device.isMobile)
    throw Error("Firefox does not support isMobile");
  if (opts.timezoneId)
    new Intl.DateTimeFormat("en", { timeZone: opts.timezoneId });
  if (opts.locale) Intl.getCanonicalLocales(opts.locale);
  if (
    opts.geolocationOrigin &&
    (!opts.geolocation ||
      opts.geolocationOrigin.includes("*") ||
      !/^https?:\/\//.test(opts.geolocationOrigin) ||
      new URL(opts.geolocationOrigin).origin !== opts.geolocationOrigin)
  )
    throw Error(
      "Geolocation permission requires coordinates and one exact origin",
    );
  const context: BrowserContextOptions = {
    ...device,
    viewport:
      opts.viewport ??
      ("viewport" in device ? device.viewport : { width: 1440, height: 900 }),
    timezoneId: opts.timezoneId,
    geolocation: opts.geolocation,
    locale: opts.locale,
    ...(opts.allowRoutes ? { serviceWorkers: "block" } : {}),
  };
  // Desktop presets may explicitly set isMobile=false, unsupported on Firefox.
  if (browser === "firefox") delete context.isMobile;
  return { browser, context, origin: opts.geolocationOrigin };
}

// On newer macOS, even a temporary Firefox profile can try to open the user's
// protected Firefox app-data directory. Give this process its own private home.
export async function launchBrowser(
  browser: keyof typeof browserTypes,
  opts: import("playwright").LaunchOptions,
) {
  if (browser !== "firefox" || process.platform !== "darwin")
    return browserTypes[browser].launch(opts);
  const { mkdtemp, mkdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = await mkdtemp(join(tmpdir(), "wp-firefox-"));
  const clean = () =>
    rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  try {
    // Creating these before Firefox starts avoids OS-created deny-delete ACLs.
    for (const folder of [
      "Library/Application Support",
      "Library/Caches",
      "Downloads",
    ])
      await mkdir(join(home, folder), { recursive: true, mode: 0o700 });
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(opts.env ?? process.env))
      if (value !== undefined) env[name] = value;
    const instance = await firefox.launch({
      ...opts,
      env: { ...env, CFFIXED_USER_HOME: home },
    });
    instance.once("disconnected", () => void clean());
    return instance;
  } catch (error) {
    await clean();
    throw error;
  }
}
