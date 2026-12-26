# Quickstart

Give an app or AI agent a browser, tell it what to do, and check the result. Start with a read-only task on a public page. No API key required.

**New in Webpilot 5.4** · A first successful named fill can now record its exact token count without loading the full tokenizer. Chromium also prepares the form driver during navigation. [Compare first visits and warm sessions](/benchmarks/) or [try a form](/practice/).

## Install Webpilot

Choose the interface your project uses. The browser runs on a machine with Node.js 22.13+ or 24. The Python client also needs Python 3.10+.

:::tabs
::: Node.js
```sh
npm install webpilot-cli@5
```

Save the example below as `read.mjs`. Webpilot downloads matching Chromium at first launch if needed.
::: CLI
```sh
npm install -g webpilot-cli@5
```

Run `wpilot` and enter `goto https://example.org/` at the prompt. The first navigation installs Chromium if needed. To keep a browser open between commands on macOS or Linux, use the named session below.
::: Python
```sh
python -m pip install webpilot-cli-client
npm install webpilot-cli@5
npx wpilot install
```

Start the [local service](/python/#run-a-workflow) before running the Python example. Keep `WEBPILOT_TOKEN` in the same shell.
::: MCP
```sh
npm install -g webpilot-cli@5
```

Add the server to a trusted MCP client that can launch local processes. The first browser call can take longer while Chromium downloads. Use the [agent setup guide](/mcp/) for the compact tool format.
:::end

For CI, offline machines and private services, [install the browser ahead of time](/troubleshooting/#browser-will-not-start).

## Read a page

Open Example Domain, read the page title and release the browser. Expect `Example Domain`.

:::tabs
::: Node.js
```js
import { Webpilot } from "webpilot-cli";

const app = await Webpilot.launch();
try {
  await app.open("https://example.org/", { snapshot: false });
  const title = await app.extract({ selector: "title" });
  console.log(title.text);
} finally {
  await app.close();
}
```

Run `node read.mjs`. The `finally` block closes the browser even if the page fails to load.
::: CLI
```sh
wpilot --session demo open https://example.org/
wpilot --session demo extract --selector title
wpilot --session demo close
```

On Windows use `wpilot --agent` and send JSON operations over standard input. See the [CLI guide](/cli/).
::: Python
```python
import os
from webpilot import Webpilot

client = Webpilot(os.environ["WEBPILOT_TOKEN"], port=8787, timeout=35)
steps = [
    {"op": "navigate", "url": "https://example.org/"},
    {"op": "extract", "selector": "title", "limit": 1},
]
print(client.run(steps)[-1]["text"])
```

The service creates a fresh context per workflow. To restore an account later, read about [durable jobs](/backend/).
::: MCP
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

Restart your MCP client. Ask it to use Webpilot to open https://example.org/, extract the page title and close the session. Check that its answer includes `Example Domain`.
:::end

## Check an action

A click can succeed before the new content appears. Pass an expectation when the outcome matters. This example uses the public Quotes to Scrape demo and stops at the login form.

```js
import { Webpilot } from "webpilot-cli";

const app = await Webpilot.launch();
try {
  await app.open("https://quotes.toscrape.com/");
  const result = await app.click("Login", {
    role: "link",
    expect: { url: "https://quotes.toscrape.com/login" }
  });
  console.log(result.status, result.durationMs);
} finally {
  await app.close();
}
```

> A verified step confirms its expectation. For a payment, message or application, check the destination's receipt before retrying an uncertain action.

Try the [practice form](/practice/) to fill two fields and verify a receipt on this site.

## Where to go next

:::cards
