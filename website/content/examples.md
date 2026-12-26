# Examples

Run these examples in an ESM project after [installing Chromium](/#install-webpilot). Each program owns its browser and closes it in a `finally` block. The public examples leave every form unsubmitted.

## Prepare a draft

The Selenium demo has two fields named `my-text` and `my-textarea`. Use their exact HTML names to avoid matching an unrelated label.

```js
import { Webpilot } from "webpilot-cli";

const pilot = await Webpilot.launch();
try {
  await pilot.open("https://www.selenium.dev/selenium/web/web-form.html",
    { snapshot: false });
  const result = await pilot.fillNamed({
    "my-text": "Ada",
    "my-textarea": "Please send the schedule."
  });
  console.log(result.status, JSON.parse(result.text).completed);
} finally {
  await pilot.close();
}
```

The default stability window checks for delayed changes. Only set `stableMs: 0` when immediate readback is enough. A site can still change later. Use [dependent field groups](/forms/) when one choice reveals the next field.

## Run independent reads

Two slots let two jobs run concurrently. Each job gets a different browser context. This application owns the URL list. For untrusted destinations start with the [deployment controls](/deployment/).

```js
import { BrowserPool } from "webpilot-cli";

const pool = new BrowserPool({ capacity: 2 });
try {
  const urls = ["https://example.org/", "https://example.com/"];
  const titles = await Promise.all(urls.map(url =>
    pool.use(async app => {
      await app.open(url, { snapshot: false });
      return (await app.extract({ selector: "title" })).text;
    })
  ));
  console.log(titles);
} finally {
  await pool.close();
}
```

`BrowserPool` rejects excess work with `BUSY`. Queue it in your application, or use [durable jobs](/backend/) to record admission, dispatch, processing and completion.

## Share a Playwright page

The original caller retains ownership. This self-contained fixture needs no network access.

```js
import { chromium } from "webpilot-cli/playwright";
import { Webpilot } from "webpilot-cli";

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(
    '<button onclick="this.textContent=\'Ready\'">Start</button>'
  );
  const app = Webpilot.fromPage(page);
  try {
    await app.click("Start", { role: "button", expect: "Ready" });
  } finally {
    await app.close();
  }
  console.log(await page.getByRole("button").innerText());
} finally {
  await browser.close();
}
```

## Generate a PDF receipt

By default `pdf` returns metadata. Request bytes explicitly, check the digest and use exclusive file creation to avoid overwriting a previous run.

```js
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Webpilot } from "webpilot-cli";

const app = await Webpilot.launch();
try {
  const origin = "https://example.org";
  await app.open(origin, { snapshot: false });
  const result = await app.request({
    op: "pdf", origin, format: "A4", includeBase64: true
  });
  const file = JSON.parse(result.text);
  const data = Buffer.from(file.base64, "base64");
  if (createHash("sha256").update(data).digest("hex") !== file.sha256) {
    throw new Error("Receipt mismatch");
  }
  await writeFile("example.pdf", data, { flag: "wx", mode: 0o600 });
} finally {
  await app.close();
}
```

See [files and dialogs](/files/) for the limits, file pickers, download handling and prompts.

## Recover from uncertainty

If a destination accepts a write but loses the response, retrying the click can create a duplicate. Read the server's authoritative status first. This helper leaves recovery to the caller when the browser cannot establish what happened.

```js
import { WebpilotError } from "webpilot-cli";

export async function saveDraft(app) {
  try {
    await app.click("Save draft", { role: "button", expect: "Draft saved" });
    return "confirmed";
  } catch (err) {
    if (err instanceof WebpilotError && err.code === "UNCONFIRMED") {
      return "check-destination";
    }
    throw err;
  }
}
```

See [network verification](/network/) to pair one click with an exact response. Confirm a durable record through the application when a status code alone is insufficient.
