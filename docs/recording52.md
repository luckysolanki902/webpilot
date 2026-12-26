# Recording limits and retention

Trace archives can contain page snapshots, network activity, credentials and personal data. Video captures visible content. Only enable recording for sessions where storing this material is appropriate.

Use an operator-owned, dedicated directory in a trusted filesystem. Configure `artifactsDir` when launching the SDK or use `--artifacts DIR` for a trusted local process. On POSIX, the root must belong to the current user and disallow group and other writes. Webpilot creates a private session directory, generates the filenames and restricts completed files to the owner. On Windows, configure private ACLs on the parent directory.

```ts
import { Webpilot } from "webpilot-cli";

const app = await Webpilot.launch({ artifactsDir: "/srv/webpilot/recordings" });
try {
  await app.request({ op: "trace", action: "start" });
  await app.open("https://example.org");
  const receipt = await app.request({ op: "trace", action: "stop" });
  const { artifact, bytes } = JSON.parse(receipt.text);
  console.log(artifact, bytes);
} finally {
  await app.close();
}
```

Use `video` for a WebM recording of the current tab. A trace covers the browser context. Explicitly stop each capture to get its relative path and byte count.

| Limit | Behavior |
| --- | --- |
| Two minutes per recording | Webpilot requests a stop and discards the capture at the deadline. |
| 32 MiB per output, 128 MiB retained per session | Visible output is checked every 500 ms. Finalized files are checked again before a receipt is returned. Failed and oversized outputs are removed when possible. |
| 32 start attempts per session | At most one active video and one active trace can run simultaneously. |

These limits apply to retained output. Playwright can buffer data, create intermediate files outside the artifact directory or write the final file only during shutdown. Scheduling and browser shutdown can delay a stop. For hard disk limits, use filesystem quotas for the recording and browser temporary directories. Inspect these directories after crashes and I/O failures.

## Review and remove expired recordings

Run cleanup from trusted operator code. This example previews captures older than seven days.

```ts
import { planRecordingCleanup } from "webpilot-cli";

const plan = await planRecordingCleanup("/srv/webpilot/recordings", 7 * 86400000);
console.log(plan.artifacts, plan.bytes);
// After reviewing this specific plan, explicitly call
// const removed = await plan.remove();
```

Only finalized Webpilot captures with a matching `.wp-recording` sidecar qualify. The helper rechecks file identity, age, permissions and markers before removing a listed recording and its sidecar. It skips links, changed files and unmarked outputs. It leaves directories intact. Keep untrusted users and processes from writing anywhere in this tree. Metadata markers help identify completed files and cannot establish provenance against an attacker with the same filesystem access. Schedule cleanup according to your retention policy.
