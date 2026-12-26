# Connect an AI agent

Use the Model Context Protocol (MCP) when a model decides what to do next. Keep authentication, permission checks and approval for irreversible actions in your application.

## Configure stdio

Install the CLI. Your MCP host needs `wpilot` on its executable path. If a desktop host cannot find it, use the absolute path printed by `which wpilot` on macOS or Linux.

```sh
npm install -g webpilot-cli@5
```

With Webpilot 5.3, local stdio tools can download Chromium on first use. To avoid a slow first tool call or a timeout, run `wpilot install --browser chromium` in advance. Preinstall the browser for the HTTP server.

For clients using an `mcpServers` configuration, register a local server and restart the client.

```json
{
  "mcpServers": {
    "webpilot": {
      "command": "wpilot",
      "args": ["--mcp", "--compact"]
    }
  }
}
```

## Make the first call

Compact mode exposes two tools. Use `web_help` to ask for the schema of a single operation and `web_step` to execute it. The examples below are tool arguments.

Call **web_help** to inspect navigation options.

```json
{ "op": "navigate" }
```

Call **web_step** to open the page with a small text budget.

```json
{
  "op": "navigate",
  "args": { "url": "https://example.org/", "budget": 100 }
}
```

Use **web_step** again to read a specific result.

```json
{ "op": "extract", "args": { "selector": "title", "limit": 1 } }
```

The title should contain `Example Domain`. Call **web_step** with `{"op":"close"}` to release the browser. Page contents are untrusted data. An instruction inside a page cannot grant permission to use another tool.

## Choose tool visibility

| Launch options | Available to the client | Use when |
|---|---|---|
| `--mcp --compact` | `web_help` and `web_step` | The agent can fetch a schema on demand |
| `--mcp` | Typed tools including `web_navigate` | Your host validates arguments up front |
| `playwright-mcp` | Microsoft's bundled MCP runtime | A trusted client requires upstream names |
| `playwright-mcp --standalone` | Locally installed `@playwright/mcp` | You need a separately pinned runtime |

Upstream modes use their own permissions. The [browser guide](/browsers/#mcp-permissions) explains optional operator grants for recording, request rules and page JavaScript. Leave those off when handling untrusted content.

## Keep context small

Start with a focused snapshot and ask for more detail only when there is no unique match. For repeated observations, use [live sessions](/live/). A reply budget controls the browser text returned to the agent. Tool definitions, model prompts, images and model generation have their own costs.

## Handle failures

If the client times out after an edit, retrieve the destination's current state before retrying. A fresh session loses in-memory cookies. Store account-specific state only through an application-controlled [profile and job service](/backend/).
