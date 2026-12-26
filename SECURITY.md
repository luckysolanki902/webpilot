# Security policy

## Report a vulnerability privately

[Open a private vulnerability report](https://github.com/luckysolanki902/webpilot/security/advisories/new) for the maintainer. Use this channel for possible session leaks, unintended browser actions, authentication failures, disclosure of private content or package integrity problems. Avoid public issues and pull requests containing sensitive details.

Include the affected package version or commit, OS, Node and Chromium versions, interface, expected behavior, actual impact and a minimal local reproduction using synthetic data. Mention any workaround you have tested. Remove tokens, cookies, private URLs, page captures and personal information. If you exposed a credential, revoke it at its source before sharing the report.

Use the private report thread to coordinate a fix and disclosure. For ordinary usability bugs, use the [public bug form](https://github.com/luckysolanki902/webpilot/issues/new?template=bug.yml).

## Version scope

Include reports for the current release and main. For an older version, identify the exact version and whether the issue persists on the latest release if you can safely check. Fixes for older releases are not guaranteed.

## Webpilot 5 native worker

The [Rust worker](docs/native5.md) processes trusted commands over private pipes. The caller must authorize the destination and account. Use an outbound firewall or proxy with explicit allowlists, including redirects and subresources. The URL check runs after navigation. Use the [isolated worker and network gateway](deploy/README.md) with the tenant credential in a read-only secret mount. A browser proxy option alone cannot enforce tenant isolation. Separate mutually untrusted customers in sandboxed workers with independent storage. Keep the browser sandbox enabled. The unsandboxed fixture mode checks the initial loopback URL only.

An uncertain draft might already have triggered autosave. The native job adapter records the first edit attempt and quarantines the account after an uncertain outcome. Inspect the destination before resolving that job and reconnect the account. Never feed an agent a lease, key, cookie or profile snapshot. Review the [audit findings](docs/audits.md) before deploying. Build from a reviewed commit and verify artifacts through a trusted channel.

## Operate Webpilot safely

- Treat the browser as a client with access to the host network. Isolated contexts separate browser state but do not restrict network reach. Use a separate OS account or isolated environment for untrusted workloads.
- Prefer stdio for local MCP. Keep the HTTP listener on loopback with a strong unique WEBPILOT_TOKEN. Do not expose the port through a public tunnel. Stop the server and rotate the token if access is no longer trusted.
- Treat page text and site tool definitions as untrusted input. Leave local evaluation off unless necessary. Only allow WebMCP origins whose tools you trust. Use a separate test account for editing tasks.
- Screenshots, patches, extracted text, workflow files, terminal output and shell history can hold secrets. Limit what you capture, where it goes and how long it is retained.
- Review consequential actions before dispatch. A cancelled or unconfirmed action may already have reached a server. Inspect the resulting state before retrying.

[Security and reliability reviews](docs/audits.md) document the checks and remaining risks.

## Webpilot 3 application boundary

Keep the workflow service on loopback and authenticate callers in your application. Enforce the browser sandbox, kernel resource limits and an external egress policy. Use separate containers or VMs for untrusted tenants. Browser contexts provide state isolation only. Never forward raw client commands, provider credentials or arbitrary URLs from the frontend. Treat all page text as untrusted, including tool results sent to model APIs. See the [deployment guide](docs/apps.md) and [candidate review](docs/audits.md).

## Webpilot 4 jobs and profiles

Bind each jobs credential to an authorized account on your server. Keep the listener on loopback. Verify the live identity after every restore. Treat session snapshots, provider endpoints, the database, its journal and backups as secrets. Store the encryption key separately and limit retention. For a report, use synthetic identities and remove all cookies, tokens, browser state and job payloads.

Browser profiles scope storage. Operators must separately sandbox the worker, enforce outbound network policy and isolate untrusted tenants. The private jobs backend does not inherit the isolated HTTP deployment's gateway. Revoke both local and provider sessions on disconnect. Reconcile uncertain writes before resuming an account. See [backend responsibilities](docs/backend.md) and [image findings](docs/audits.md#container-findings).
