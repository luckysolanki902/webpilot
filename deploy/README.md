# Single-tenant worker boundary

Run one Compose project per tenant on a dedicated Linux worker host. Each project owns a new socket volume, gateway and networkless browser worker. No ports are published. The trusted caller must share the worker's network namespace to reach loopback port 8787. Never grant tenants Docker access. Keep the CLI and unrestricted SDK outside this boundary.

Build and smoke test from the repository root. The test uses random credentials, rejects unauthorized requests and disallowed hosts, checks loopback-only networking and verifies direct routing fails. LIVE=1 additionally reads example.org through the sandboxed browser.

```sh
docker build -t webpilot:5 .
export IMAGE=webpilot:5 SECCOMP="$PWD/seccomp.json"
curl -fsSL https://raw.githubusercontent.com/microsoft/playwright/v1.66.1/utils/docker/seccomp_profile.json -o "$SECCOMP"
echo "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849  $SECCOMP" | shasum -a 256 -c -
LIVE=1 bash deploy/check.sh
```

## Configure one tenant

Set `HOSTS` to a JSON array of exact DNS names and `TENANT_FILE` to the absolute path of a protected JSON file containing `token`, `hosts` and `capacity`. Use the same hosts on both sides and a random 32-byte hex token. Compose mounts this file only into the worker at `/run/secrets/webpilot-tenant`. In a deployment migrating from the earlier Compose example, move the contents of `TENANT` into that file and unset the environment variable before starting the stack. The standalone service still uses `WEBPILOT_TENANTS`.

Use a secrets manager to provision the file outside your repository. Protect the parent directory with mode 0700, grant read access to the container's UID 1000 and keep operator access restricted. File-backed Compose secrets use the underlying file permissions. Docker administrators and other trusted code running in the worker can read its mounted secret. Never give an agent this credential.

```sh
export HOSTS='["example.org"]'
export TENANT_FILE=/secure/webpilot/tenant.json
export unique_project="webpilot-$(openssl rand -hex 8)"
docker compose -p "$unique_project" -f deploy/compose.yaml up -d --wait
```

Rotate credentials by draining and replacing the project. Use a fresh project name for each deployment. Remove the old project and its disposable socket volume after draining.

Chromium connects through a loopback relay to a read-only mount containing a single Unix socket. The separate gateway accepts CONNECT to allowed names on port 443, checks all resolved addresses and dials a vetted numeric address. It sees destinations, not encrypted request bodies. The worker has no default route. A gateway outage fails closed. The gateway needs DNS and outbound HTTPS. Apply host egress policy there too, including denial of management, internal, metadata and organization-owned public ranges. Use dedicated trusted origins. Shared hosting and allowed services can forward data.

Before serving unrelated customers, isolate hosts or VMs according to your threat model, restrict operator access, enforce per-user rates and billing quotas upstream, configure secret rotation and retention, and test failover and sandbox support on the actual infrastructure. No orchestrator, internet-facing ingress or external security assessment is included.

## Use the gateway with the Rust engine

Only a trusted application in the same tenant's network namespace can use this loopback relay. The default service image contains the Node service and Playwright. Build your own application image with the [matching native package and Chromium](../docs/native5.md). Run it in a separate sandboxed, unprivileged container with Compose `network_mode: "service:worker"`, or Docker `--network "container:$worker_id"`. Obtain `worker_id` using `docker compose -p "$unique_project" -f deploy/compose.yaml ps -q worker`. Do not attach another network, publish ports, mount Docker access, or pass the tenant secret to the native container. Recreate that container if the worker's network namespace changes.

```js
import { NativePool } from "webpilot-cli/native"

const pool = new NativePool({
  capacity: 2,
  proxy: "http://127.0.0.1:8788"
})
try {
  const result = await pool.run({
    account: "demo",
    url: "https://example.org/",
    selector: "h1",
    expected: "Example Domain"
  })
  console.log(result.text)
} finally {
  await pool.close()
}
```

To exercise the native path from a matching Linux host, run the following after setting `IMAGE` and `SECCOMP` as above. This also checks a sandboxed draft behind a local test proxy, denial of a disallowed destination, and absence of direct loopback connections. Set `LIVE=1` to verify a permitted read through the real gateway.

```sh
npm run native:build
WP_NATIVE_ENGINE="$PWD/native/target/release/webpilot-engine" bash deploy/check.sh
```

Keep the Chromium sandbox enabled, enforce resource and process limits, deny privilege escalation and isolate tenant storage. The proxy setting alone cannot prevent direct connections. The worker's network namespace enforces the lack of a direct route. The relay accepts connections from processes sharing that namespace. Never share the namespace with another tenant. Check loss of the gateway on your application image before deploying.

## Runtime contents

The Dockerfile pins the Node 24 build image and Ubuntu 26.04 runtime by multi-architecture digest. It copies the Node executable, the locked production modules, the headless browser and the compiled service. The runtime omits npm, npx, Corepack, Yarn, the X server and Ubuntu’s standalone Pebble supervisor. Compose supplies init. Ubuntu browser libraries and font packages resolve from signed package repositories during the build. Refresh both image pins and repeat scans periodically. The OS package inventory stays available for inspection.

The verification script checks non-root execution, read-only roots, disabled port publishing, memory and PID limits, socket permissions, secret isolation and the absence of tenant credentials from the container environment. It performs a native form edit on a local fixture in the Chromium sandbox, rejects unapproved destinations and ports through the Unix socket and loopback relay, then stops the gateway and verifies a permitted navigation fails closed. The worker refuses configuration when the gateway and worker host lists differ.

### Check the runtime before deployment

Scan the image for the target architecture and inspect the affected package paths and available fixes. Keep the vulnerability database current. A clean npm audit covers the JavaScript lockfile only. A container scan can miss bundled browser code.

```sh
trivy image --image-src docker --scanners vuln --severity HIGH,CRITICAL "$IMAGE"
trivy image --image-src docker --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 "$IMAGE"
```

The second command fails on flagged packages with a published fix. Review the full first report separately. Track unresolved findings and refresh the base image before deployment.
