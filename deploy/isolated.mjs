import { createServer, connect } from "node:net";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { networkInterfaces } from "node:os";
import { gateway, hostSet } from "../dist/egress.js";
import { serve } from "../dist/service.js";
const path = "/run/webpilot/connect.sock";
// JSON.parse failures include excerpts of their input in recent versions of
// Node. Never log a partial tenant credential on a configuration error.
function readConfig(name) {
  const secret = name === "TENANT" && process.env.TENANT_FILE;
  if (secret && process.env.TENANT !== undefined)
    throw Error("Ambiguous tenant configuration");
  const value = secret ? readFileSync(secret, "utf8") : process.env[name];
  delete process.env[name];
  try {
    return JSON.parse(value);
  } catch {
    throw Error("Invalid " + name + " JSON");
  }
}
const hosts = hostSet(readConfig("HOSTS"));
if (process.argv[2] === "gateway") {
  process.umask(0o077);
  if (process.env.TENANT !== undefined || process.env.TENANT_FILE !== undefined)
    throw Error("The gateway cannot receive credentials");
  const proxy = await gateway(hosts, path);
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => proxy.close());
} else {
  if (
    Object.values(networkInterfaces())
      .flat()
      .some((i) => !i.internal)
  )
    throw Error("Require --network none");
  const tenant = readConfig("TENANT");
  const authorized = hostSet(tenant?.hosts);
  if (
    hosts.size !== authorized.size ||
    [...authorized].some((host) => !hosts.has(host))
  )
    throw Error("Worker and gateway hosts must match");
  const relay = createServer((client) => {
    const peer = connect(path);
    for (const socket of [peer, client]) {
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        peer.destroy();
        client.destroy();
      });
      socket.setTimeout(45000, () => socket.destroy());
    }
    client.pipe(peer).pipe(client);
  });
  relay.maxConnections = 128;
  // Trusted callers sharing this network namespace may use the same egress
  // policy from a native worker. Do not publish this port.
  relay.listen(8788, "127.0.0.1");
  await once(relay, "listening");
  const api = await serve({
    tenants: [tenant],
    port: 8787,
    relayPort: relay.address().port,
  });
  console.log(api.url);
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, async () => {
      relay.close();
      await api.close();
    });
}
