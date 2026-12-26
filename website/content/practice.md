# Practice form

Try a draft here or run the script below. The form keeps the two fields in this page only. It has no submit endpoint, storage or analytics. Use sample values.

:::demo

## Fill and verify

The example edits both fields, waits for the values to settle, clicks once, and verifies a receipt. It opens a new browser session, so the fields above will remain unchanged.

```js
import { Webpilot } from "webpilot-cli";

const app = await Webpilot.launch();
try {
  await app.open("https://webpilot.luckysolanki.com/practice/", {
    snapshot: false
  });
  await app.fillNamed({ destination: "Kyoto", notes: "Window seat" });
  const result = await app.click("Preview draft", {
    role: "button",
    expect: { heading: "Draft ready for Kyoto · Window seat" }
  });
  console.log(result.status);
} finally {
  await app.close();
}
```

Save as `travel.mjs`, run `node travel.mjs`, and expect `verified`. The heading check distinguishes the live receipt from the same words in the example code. Change the destination and the expectation together. When the expectation does not match, the SDK reports that the action is unconfirmed.

## Check an empty draft

On a fresh page, click **Preview draft** with an empty destination. The page asks for a destination. Use this operation with `app.request` after opening the page.

```json
{
  "op": "click",
  "name": "Preview draft",
  "role": "button",
  "expect": { "heading": "Enter a destination" }
}
```

## Save a sample receipt

The **Download sample receipt** link above serves a fixed text file. Its contents are independent of your draft. Run this example in a macOS or Linux shell from a writable directory. Choose a new filename if you have already run it.

```sh
wpilot --session practice open https://webpilot.luckysolanki.com/practice/
wpilot --session practice download '{"origin":"https://webpilot.luckysolanki.com","selector":"#sample-receipt"}' --save webpilot-receipt.txt
wpilot --session practice close
cat webpilot-receipt.txt
```

Expect `Webpilot sample receipt` on the first line. The download command clicks the link, verifies completion and saves the bytes. See [saving downloads](/files/#save-a-download-from-the-terminal) for selectors that match more than one link.

## Run from an agent

Ask your [MCP client](/mcp/) to open this page in Webpilot, fill Destination with Kyoto and Travel notes with Window seat, click Preview draft and read the status. Only the local preview should change. The result should be `Draft ready for Kyoto · Window seat`.

## Reset the state

Click **Reset** and check for `No draft yet`. In production, confirm the outcome at the destination before repeating a write.
