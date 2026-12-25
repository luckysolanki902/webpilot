# Contributing to Webpilot

A useful first contribution can be a minimal failing page, a clearer CLI example, or a regression test. Search [existing issues](https://github.com/luckysolanki902/webpilot/issues) before opening a new one. Report security problems through [private disclosure](SECURITY.md).

## Build a local checkout

Fork the repository and clone your fork. Use Node.js 22.13+ or 24 and npm. CI runs on Linux. Named sessions need Unix sockets.

```sh
cd webpilot
git switch -c fix/describe-the-problem
npm ci --ignore-scripts
npx --no-install playwright install chromium --only-shell
npm run build
node dist/index.js --version
```

On Linux hosts missing browser libraries, use `npx --no-install playwright install --with-deps chromium --only-shell`. This can require system package installation. Run the CLI from dist to avoid changing a global install. Rebuild after changes before testing the packaged CLI or MCP server.

## Find the right file

| If you are changing… | Start here | Check |
|---|---|---|
| Command arguments or validation | src/cli/parser.ts and src/core/commands.ts | tests/unit/cli.test.ts and tests/unit/contract.test.ts |
| Target identity or browser actions | src/core/engine.ts | tests/e2e/browser.test.ts |
| Forms, parallel reads or gestures | src/core/planner.ts | tests/unit/planner.test.ts and tests/e2e/planner.test.ts |
| Live updates or stream handling | src/core/live.ts and src/core/stream.ts | tests/unit/live.test.ts and tests/e2e/live.test.ts |
| MCP, daemon or JSONL behavior | src/mcp/server.ts, src/cli/session.ts and src/index.ts | tests/e2e/transport.test.ts |
| Release contents | package.json and scripts/package.mjs | npm run verify:package and npm run smoke |

For a focused test cycle, run `npx --no-install vitest run tests/unit/live.test.ts` or replace the path with the suite you changed.

## Test the behavior

Use local HTML fixtures and synthetic values. Assert the resulting page state, including which record changed and whether a write ran more than once. For a regression, first reproduce the failure, then fix it. Include an error or cancellation case when it matters. Keep external accounts, credentials and public site availability out of required CI.

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run coverage
npm run verify:package
npm run smoke
```

Coverage includes browser and performance tests. Smoke installs a packed tarball in a temporary directory and needs registry access. Use `npm run format` for formatting and inspect the resulting diff. If you add a runtime file, update the package allowlist and test the installed commands.

## Submit a pull request

Push your branch to your fork and open a PR against main. Include the user-visible change, a small reproduction, checks run and any compatibility impact. Update the [command guide](docs/guide.md) when an interface changes. Leave version bumps and publication to the maintainer.

For speed claims, record client and browser versions, sample sizes, failed attempts, medians and tail latency. State what you counted as tokens. Keep raw fixtures free of private data. [Live benchmark instructions](docs/live.md#reproduction) are opt-in and generate external traffic. Run them only on sites you have permission to automate.

Review the [community guidelines](CODE_OF_CONDUCT.md) before participating.
