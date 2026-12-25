import { createServer, connect } from "node:net";
import { once } from "node:events";
import { networkInterfaces } from "node:os";
import { gateway, hostSet } from "../dist/egress.js";
import { serve } from "../dist/service.js";
const path = "/run/webpilot/connect.sock";
if (process.argv[2] === "gateway") {
  process.umask(0o077);
  await gateway(hostSet(JSON.parse(process.env.HOSTS)), path);
} else {
  if (
    Object.values(networkInterfaces())
      .flat()
      .some((i) => !i.internal)
  )
    throw Error("Require --network none");
  const tenant = JSON.parse(process.env.TENANT);
  delete process.env.TENANT;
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
  relay.listen(0, "127.0.0.1");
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
