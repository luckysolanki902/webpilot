import {
  chromium,
  firefox,
  webkit,
  devices,
  type Browser,
  type BrowserContextOptions,
} from "playwright";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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

type Reason = "missing" | "custom" | "failed" | "install";
/** Safe to show to callers. Never carries Playwright's paths or browser logs. */
export class LaunchError extends Error {
  constructor(
    readonly reason: Reason,
    readonly browser: keyof typeof browserTypes,
    // The default Chromium download is headless only. Other engines use one build.
    readonly headed = false,
  ) {
    const name = (headed ? "Headed " : "") + browser;
    const command = `wpilot install --browser ${browser}${headed ? " --headed" : ""}`;
    super(
      {
        missing: `${name} is not installed. Run ${command} and retry.`,
        custom:
          "Custom browser executable not found. Check WP_CHROMIUM or executablePath.",
        failed: `Cannot launch ${browser}. Run wpilot doctor --browser ${browser}.`,
        install: `Could not install ${name} automatically. Check network, proxy and cache permissions, then run ${command} and retry.`,
      }[reason],
    );
  }
}

/** Automatic first-use installation can be turned off by the operator, by
 * Playwright's own setting, or by running npm offline. */
export function installAllowed(env = process.env) {
  const on = (name: string) => {
    const value = env[name] ?? env["npm_config_" + name.toLowerCase()];
    return !!value && value !== "0" && value !== "false";
  };
  return (
    !on("WEBPILOT_SKIP_BROWSER_INSTALL") &&
    !on("PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD") &&
    env.npm_config_offline !== "true"
  );
}
export function installArgs(
  browser: keyof typeof browserTypes,
  headed = false,
) {
  const file = createRequire(import.meta.url).resolve(
    "playwright/package.json",
  );
  return [
    join(dirname(file), "cli.js"),
    "install",
    browser,
    ...(browser === "chromium" && !headed ? ["--only-shell"] : []),
  ];
}
// Playwright writes a marker after extracting a build, and holds a directory
// lock while it does. A binary without the marker may still be incomplete.
function managed(headed: boolean) {
  try {
    const match = /^(.*[\\/])chromium-(\d+)[\\/]/.exec(
      chromium.executablePath(),
    );
    if (!match) return;
    const [, cache, revision] = match;
    const build =
      (headed ? "chromium-" : "chromium_headless_shell-") + revision;
    return {
      complete: existsSync(join(cache, build, "INSTALLATION_COMPLETE")),
      busy: existsSync(join(cache, "__dirlock")),
    };
  } catch {
    // An unsupported platform has no managed build to inspect.
  }
}
export const chromiumReady = () => managed(false)?.complete === true;

type Install = {
  child: ChildProcess;
  done: Promise<void>;
  waiting: number;
};
const installs = new Map<boolean, Install>();
function startInstall(headed: boolean) {
  const note = (text: string) =>
    process.stderr.write("Webpilot: " + text + "\n");
  note(
    `installing ${headed ? "headed " : ""}chromium for first use. Later starts skip this.`,
  );
  const child = spawn(process.execPath, installArgs("chromium", headed), {
    stdio: ["ignore", "pipe", "pipe"],
    // Never remove browsers that other projects keep in a shared cache.
    // Electron needs its flag to run a script instead of opening the app.
    env: {
      ...process.env,
      PLAYWRIGHT_SKIP_BROWSER_GC: "1",
      ELECTRON_RUN_AS_NODE: "1",
    },
  });
  // Forward percentages only. Installer logs can hold paths and proxy details.
  let shown = "";
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (text: string) => {
      const latest = text.match(/\b\d{1,3}% of \d{2,}(?:\.\d+)? MiB/g)?.at(-1);
      if (latest && latest !== shown) note("downloading " + (shown = latest));
    });
  const kill = () => child.kill();
  process.once("exit", kill);
  const done = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(Error("Install failed")),
    );
  }).finally(() => {
    installs.delete(headed);
    process.off("exit", kill);
  });
  done.catch(() => {});
  const job: Install = { child, done, waiting: 0 };
  installs.set(headed, job);
  return job;
}
/** Run Playwright's pinned installer once per process. It also locks the cache,
 * so separate processes starting together wait for a single download. */
export async function installChromium(headed = false, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const job = installs.get(headed) ?? startInstall(headed);
  const handles = [
    job.child,
    job.child.stdout,
    job.child.stderr,
  ] as unknown as {
    ref?(): void;
    unref?(): void;
  }[];
  if (!job.waiting++) for (const h of handles) h.ref?.();
  let stop: (() => void) | undefined;
  try {
    await Promise.race([
      job.done,
      new Promise<never>((_, reject) => {
        stop = () => reject(Error("Cancelled"));
        signal?.addEventListener("abort", stop, { once: true });
      }),
    ]);
  } catch {
    signal?.throwIfAborted();
    throw new LaunchError("install", "chromium", headed);
  } finally {
    signal?.removeEventListener("abort", stop!);
    // A cancelled caller leaves the download running for the next one, without
    // keeping an otherwise finished process alive.
    if (!--job.waiting) for (const h of handles) h.unref?.();
  }
}

/** Launch, installing a missing managed Chromium first when `install` is set.
 * Nothing has reached a page at this point, so launching again is safe. */
export async function launchBrowser(
  browser: keyof typeof browserTypes,
  opts: import("playwright").LaunchOptions,
  { install = false, signal }: { install?: boolean; signal?: AbortSignal } = {},
): Promise<Browser> {
  const headed = browser === "chromium" && opts.headless === false;
  const eligible =
    install &&
    browser === "chromium" &&
    !opts.executablePath &&
    !opts.channel &&
    installAllowed();
  if (eligible) {
    const state = managed(headed);
    if (state?.busy && !state.complete) await installChromium(headed, signal);
  }
  const classify = (error: unknown) => {
    const [first] = String(error instanceof Error ? error.message : "").split(
      "\n",
      1,
    );
    if (!/executable doesn't exist at /i.test(first))
      return new LaunchError("failed", browser, headed);
    return new LaunchError(
      opts.executablePath ? "custom" : "missing",
      browser,
      headed,
    );
  };
  try {
    return await launch(browser, opts);
  } catch (error) {
    const problem = classify(error);
    if (
      !eligible ||
      (problem.reason !== "missing" && managed(headed)?.complete !== false)
    )
      throw problem;
  }
  await installChromium(headed, signal);
  signal?.throwIfAborted();
  try {
    return await launch(browser, opts);
  } catch (error) {
    throw classify(error);
  }
}
// On newer macOS, even a temporary Firefox profile can try to open the user's
// protected Firefox app-data directory. Give this process its own private home.
async function launch(
  browser: keyof typeof browserTypes,
  opts: import("playwright").LaunchOptions,
) {
  if (browser !== "firefox" || process.platform !== "darwin")
    return browserTypes[browser].launch(opts);
  const { mkdtemp, mkdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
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
