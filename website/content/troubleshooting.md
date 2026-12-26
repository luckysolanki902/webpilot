# Troubleshooting

Start by isolating browser installation, target selection and action verification. Run these checks from the project that owns the dependency.

```sh
node --version
npx wpilot --version
npx wpilot doctor
```

## Browser will not start

Use Node 22.13+ or 24. Run `npx wpilot install` as the user who runs the worker. A custom `WP_CHROMIUM` must point to a compatible executable. Check the browser cache location, user permissions and OS libraries. For Firefox and WebKit, install the matching Playwright browsers with `npx playwright install firefox webkit`. Review the [deployment guide](/deployment/) before running a browser on a shared host.

## The wrong element matches

Read a fresh snapshot. Match an exact accessible name and role, or select a fresh reference. If a page has multiple matching controls, inspect its current state first. A reference from an earlier document may be stale. For a frame, use a trusted Playwright page callback.

## An edit was unconfirmed

A timeout can arrive after a form submission. Keep the original job ID and check the resulting record before retrying. If you control the backend, use an idempotency key and a read API to resolve uncertain outcomes. Record status and duration without logging credentials or form contents.

## The queue keeps growing

Compare arrival-to-dispatch time with processing time. High queue time with short processing suggests insufficient capacity or an account lock. Long processing times need a breakdown by restore, navigation, action and save. Start with the [load guidance](/backend/) and measure with representative pages before increasing capacity.

## A browser lost its session

Named CLI sessions expire after idle time. A durable worker must load the right profile, verify the signed-in identity and save a checkpoint before disposal. A website can expire cookies or ask for fresh consent at any time. Ask the account owner to reconnect if verification fails.

## An MCP tool is missing

Compact mode lists only `web_help` and `web_step`. Standard mode lists individual typed tools. Recording, routing and evaluation require explicit local startup options. Check the client's executable path and restart the server after changing configuration. See [MCP setup](/mcp/).
