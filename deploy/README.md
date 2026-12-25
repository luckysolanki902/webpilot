# Single-tenant worker boundary

Run one Compose project per tenant on a dedicated Linux worker host. Each project owns a new socket volume, gateway and networkless browser worker. No ports are published. The trusted caller must share the worker's network namespace to reach loopback port 8787. Never grant tenants Docker access. Keep the CLI and unrestricted SDK outside this boundary.

Build and smoke test from the repository root. The test uses random credentials, rejects unauthorized requests and disallowed hosts, checks loopback-only networking and verifies direct routing fails. LIVE=1 additionally reads example.org through the sandboxed browser.

```sh
docker build -t webpilot:3 .
export IMAGE=webpilot:3 SECCOMP="$PWD/seccomp.json"
curl -fsSL https://raw.githubusercontent.com/microsoft/playwright/v1.66.1/utils/docker/seccomp_profile.json -o "$SECCOMP"
echo "cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849  $SECCOMP" | shasum -a 256 -c -
LIVE=1 bash deploy/check.sh
```

Set HOSTS to a JSON array of approved exact DNS names and TENANT to one JSON object containing token, hosts and capacity. Use the same hosts on both sides. Inject a random 32-byte hex token at deployment. Docker administrators can inspect container environments. Keep rendered configuration and debug logs private. Deploy with `docker compose -p "$unique_project" -f deploy/compose.yaml up -d --wait`. Rotate credentials by draining and replacing the project. Use a fresh project name for every deployment. Remove the old project and its disposable socket volume after draining.

Chromium connects through a loopback relay to a read-only mount containing a single Unix socket. The separate gateway accepts CONNECT to allowed names on port 443, checks all resolved addresses and dials a vetted numeric address. It sees destinations, not encrypted request bodies. The worker has no default route. A gateway outage fails closed. The gateway needs DNS and outbound HTTPS. Apply host egress policy there too, including denial of management, internal, metadata and organization-owned public ranges. Use dedicated trusted origins. Shared hosting and allowed services can forward data.

Before serving unrelated customers, isolate hosts or VMs according to your threat model, restrict operator access, enforce per-user rates and billing quotas upstream, configure secret rotation and retention, and test failover and sandbox support on the actual infrastructure. No orchestrator, internet-facing ingress or external security assessment is included.

The image pins a multi-architecture Node 24 Debian 13 base digest for both stages. The runtime removes npm, npx, Corepack and Yarn after provisioning Chromium. Review the official image index and update the pin with security releases. Debian browser dependencies still resolve from live package repositories. The verification script checks non-root execution, read-only roots, disabled port publishing, memory and PID limits, socket permissions, and absence of tenant configuration in the gateway. It performs a native form edit on a local fixture in the Chromium sandbox, rejects unapproved destinations and ports, then stops the gateway and verifies a permitted navigation fails closed. The worker refuses configuration when the gateway and worker host lists differ.

### Check the runtime before deployment

Scan the image for the target architecture and inspect the affected package paths and available fixes. Keep the vulnerability database current. A clean npm audit covers the JavaScript lockfile only. A container scan can miss bundled browser code.

```sh
trivy image --image-src docker --scanners vuln --severity HIGH,CRITICAL "$IMAGE"
trivy image --image-src docker --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 "$IMAGE"
```

The second command fails on flagged packages with a published fix. Review the full first report separately. Track unresolved findings and refresh the base image before deployment.
