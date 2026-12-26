# Files, PDFs and JavaScript dialogs

Webpilot lets an agent select a file, retrieve a download, print a PDF or answer a native browser prompt in one operation. Each operation takes an exact HTTP(S) origin and an optional timeout in milliseconds. Use a single, unambiguous CSS selector in the main frame for actions that click or select a control.

Choose the origin and authorize each action in trusted application code. Matching the current origin protects against an unexpected redirect. A site can send selected files to any destination or submit them automatically. Verify that the user approved the site, contents and action before sending bytes. A browser event may also originate from another script on that page.

## Attach an in-memory file

Pass the bytes your application has already authorized. Webpilot accepts up to four files with a combined decoded size of 4 MiB. Use ordinary leaf names, lowercase MIME types and standard padded base64. Transport limits may be smaller. Keep personal documents out of model prompts and logs.

```ts
import { Webpilot } from "webpilot-cli";

const origin = "https://apply.example";
const app = await Webpilot.launch();
try {
  await app.open(origin + "/profile");
  const selected = await app.request({
    op: "upload",
    origin,
    selector: 'input[type="file"]',
    files: [{
      name: "cover-letter.txt",
      mimeType: "text/plain",
      base64: Buffer.from("My cover letter").toString("base64"),
    }],
  });
  console.log(selected.status);
} finally {
  await app.close();
}
```

For a button that opens a file chooser, use its selector and set `chooser: true`. Webpilot checks the selected names and sizes in the input. A verified selection says nothing about server-side processing. Check for a separate application receipt. If the site immediately removes its input, the outcome can be unconfirmed.

## Save a download from the terminal

Use `download` once to click the link and save the bytes. A separate `click --expect '{"download":true}'` verifies a browser event and leaves no file for a later command to retrieve. A second action would start a new download.

In your shell, use a named session already on the page and replace the example origin, selector and destination below. This example assumes the Downloads directory exists. [Try a working download in the practice guide](https://webpilot.luckysolanki.com/practice/#save-a-sample-receipt).

```sh
wpilot --session demo download '{"origin":"https://app.example.org","selector":"header a[href$=\"/report.pdf\"]:visible"}' --save "$HOME/Downloads/report-new.pdf"
```

- Use the exact origin after redirects, including `www` if present. Enter a plain URL inside the JSON.
- Check that exactly one element matches. If the header and footer both show the link, `:visible` still matches both. Scope the selector to `header`.
- Choose an unused path. At the interactive `wp ›` prompt, use a filename like `report-new.pdf` or an absolute path. The prompt does not expand `$HOME` or `~`.
- Webpilot 5.3 checks for an existing file before clicking and still uses exclusive creation when writing. If saving fails, check whether the action already completed before trying again.

## Retrieve a receipt or print a page

Both operations return JSON in `result.text` with `name`, `bytes` and `sha256`. Set `includeBase64: true` to receive `base64` in the same reply. Request this on the original operation if you need the contents. Webpilot discards the captured download after the operation.

Use an application-controlled path in a private directory. Create the file exclusively so an existing file cannot be overwritten. Treat browser-supplied names and content as untrusted.

```ts
import { writeFile } from "node:fs/promises";
import type { Webpilot } from "webpilot-cli";

async function saveReceipt(app: Webpilot) {
  const result = await app.request({
    op: "download",
    origin: "https://apply.example",
    selector: "#download-receipt",
    filename: "receipt.pdf",
    includeBase64: true,
  });
  const { base64 } = JSON.parse(result.text);
  if (result.status !== "verified" || typeof base64 !== "string") {
    throw Error("Missing receipt");
  }
  await writeFile("./private/receipt.pdf", Buffer.from(base64, "base64"), {
    flag: "wx", mode: 0o600,
  });
}
```

The optional `filename` must exactly match the suggested name. Only same-origin HTTP(S) or blob downloads are captured. For a Chromium printout, replace the request with `{ op: "pdf", origin, format: "A4", printBackground: true, includeBase64: true }`. Supported paper sizes are Letter (the default), A4 and Legal. Set `landscape: true` to rotate the paper.

Webpilot stops reading each artifact at 4 MiB and fails closed on size overflow. Browser-managed temporary storage, network traffic and rendering can exceed that limit. Set worker disk, memory and network quotas separately.

## Answer one native dialog

```ts
await app.request({
  op: "dialog",
  origin: "https://apply.example",
  selector: "#label-draft",
  kind: "prompt",
  message: "Draft name?",
  accept: true,
  promptText: "December application",
});
```

The action arms a one-shot listener and clicks the target. The first dialog must match the exact kind and message. Allowed kinds are `alert`, `confirm`, `prompt` and `beforeunload`. Set `accept: false` to dismiss it. Only an accepted prompt can take `promptText`. Webpilot dismisses mismatches and refuses to answer while a frame has an unknown or different origin. Use regular controls for HTML modals.

An unconfirmed action may already have had an effect. Inspect the page before deciding whether to retry.
