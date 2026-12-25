import { createServer } from "node:http";
import { isIP, connect, type Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import ipaddr from "ipaddr.js";
export function publicIP(value: string) {
  if (!isIP(value)) return false;
  const ip = ipaddr.parse(value);
  return (
    ip.range() === "unicast" &&
    (ip.kind() === "ipv4" || (ip.toByteArray()[0] & 224) === 32)
  );
}
export function hostSet(values: string[]) {
  if (!Array.isArray(values) || !values.length || values.length > 64)
    throw Error("Specify 1–64 HTTPS hosts");
  for (const host of values) {
    if (
      typeof host !== "string" ||
      host.length > 253 ||
      !host.includes(".") ||
      isIP(host) ||
      host
        .split(".")
        .some((s) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) ||
      new URL("https://" + host).hostname !== host
    )
      throw Error("Expected exact lowercase DNS names");
  }
  return new Set(values);
}
export function allowed(raw: string, hosts: Set<string>) {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      !u.port &&
      !u.username &&
      !u.password &&
      hosts.has(u.hostname)
    );
  } catch {
    return false;
  }
}
// Resolve each tunnel once and connect to the vetted IP, never the name.
export async function gateway(hosts: Set<string>, socketPath?: string) {
  const sockets = new Set<Socket>();
  const track = (s: Socket) => {
    sockets.add(s);
    s.on("error", () => s.destroy());
    s.once("close", () => sockets.delete(s));
    s.setTimeout(45000, () => s.destroy());
  };
  const proxy = createServer((_, r) => {
    r.writeHead(403).end();
  });
  proxy.maxConnections = 128;
  proxy.on("connection", track);
  proxy.on("connect", async (req, s, head) => {
    const host = req.url?.split(":")[0];
    if (!host || !hosts.has(host) || req.url !== host + ":443") {
      s.destroy();
      return;
    }
    try {
      const ips = await lookup(host, { all: true, order: "ipv4first" });
      if (
        !ips.length ||
        ips.some((i) => !publicIP(i.address)) ||
        s.destroyed ||
        !proxy.listening
      ) {
        s.destroy();
        return;
      }
      const upstream = connect(443, ips[0].address);
      track(upstream);
      s.once("close", () => upstream.destroy());
      upstream.once("close", () => s.destroy());
      upstream.once("connect", () => {
        s.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        s.pipe(upstream).pipe(s);
      });
    } catch {
      s.destroy();
    }
  });
  if (socketPath) proxy.listen(socketPath);
  else proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const addr = proxy.address();
  if (!addr) throw Error();
  return {
    server: typeof addr === "string" ? addr : "http://127.0.0.1:" + addr.port,
    close() {
      proxy.close();
      for (const s of sockets) s.destroy();
    },
  };
}
