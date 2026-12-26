# Native Webpilot builds

## [Documentation](https://webpilot.luckysolanki.com/rust/) · [Quickstart](https://webpilot.luckysolanki.com/#install-webpilot) · [API reference](https://webpilot.luckysolanki.com/api/) · [Examples](https://webpilot.luckysolanki.com/examples/)

The portable npm package keeps the JavaScript entry points and includes the locked Rust sources. To compile them after a local install, run `npm explore webpilot-cli -- npm run native:build`. A separate, private npm tarball bundles a Rust command client and a Chromium worker for the build host. Both expose the same package name, so install one variant per project. The platform tarball requires Node.js, a matching Playwright Chromium install and compatible system libraries. Consumers of the prebuilt tarball do not need Cargo.

## Build from this checkout

Use a native macOS or glibc Linux build host with Node 22.13+ or 24, Rust 1.87+ and npm. Run from the repository root.

```sh
npm ci --ignore-scripts
npm run build
npm run native:build
npm run native:test
npx --no-install playwright install chromium --only-shell
npm run native:pack
npm run native:smoke
```

The release build remaps local source paths. The pack step stages a fresh directory, verifies its contents against the portable allowlist plus exactly two binaries and writes a tarball and SHA-256 checksum under `native/target/packages/`. The package omits install hooks and includes platform metadata. A tarball for a different CPU, OS or libc might not run. The smoke test installs that tarball with scripts disabled, checks both CLI names, verifies the compact MCP tools, and reads and fills a local synthetic form using the installed SDK.

## Use a prebuilt tarball

For example, in the directory holding a trusted macOS arm64 build and its checksum, verify integrity before installing. Check the provenance of the build separately.

```sh
shasum -a 256 -c webpilot-cli-5.0.0-darwin-arm64.tgz.sha256
npm install --ignore-scripts ./webpilot-cli-5.0.0-darwin-arm64.tgz
npx --no-install wpilot install
npx --no-install wpilot --version
```

## How commands run

The `webpilot` and `wpilot` aliases in the native package launch the Rust client directly. Existing named sessions accept common commands such as `extract`, `snapshot`, `click`, `type` and `stats` over the private Unix socket. The original Node command validator and browser session process remain authoritative. Startup of a new session, streaming, MCP, screenshots and unsupported syntax delegate to the installed JS CLI before dispatch. If a connection ends after dispatch, verify the result before attempting another write.

`node bench/cli5.mjs --smoke` checks named sessions against Chromium from the built checkout. Set `WEBPILOT40` to a built 4.0 checkout and run `node bench/cli5.mjs` to compare clients. Each client launches a new process per verified read on the same warm session. The runner repeats on both server versions. This measures command latency on a local page and excludes startup of Chromium. Check the saved report offline with `node bench/cli5.mjs --check`.
