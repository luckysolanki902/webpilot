import { it, expect } from "vitest";
import { publicIP, allowed, hostSet } from "../../src/egress";
import { workflow, serve } from "../../src/service";
import { BrowserPool } from "../../src/sdk";
const hosts = hostSet(["example.com"]),
  first = { op: "navigate", url: "https://example.com" };
it.each([
  "127.0.0.1",
  "::1",
  "10.1.2.3",
  "172.16.1.2",
  "192.168.1.1",
  "0.0.0.0",
  "169.254.169.254",
  "100.64.2.2",
  "::",
  "::ffff:127.0.0.1",
  "fc00::1",
  "fe80::1",
  "64:ff9b::1",
  "192.0.2.1",
  "198.18.0.1",
  "224.0.0.1",
  "2001:db8::1",
  "ff02::1",
  "bad ip",
])("refuses non-public address %s", (ip) => expect(publicIP(ip)).toBe(false));
it.each(["1.1.1.1", "2606:4700:4700::1111"])("accepts public IP %s", (ip) =>
  expect(publicIP(ip)).toBe(true),
);
it.each([
  "localhost",
  "*.example.com",
  "127.0.0.1",
  "invalid.",
  "foo..bar",
  "user@host.io",
  "file:///etc",
  "[::1]",
  "Example.com",
  "2130706433",
  "foo.com:80",
  "-x.com",
])("refuses invalid host %s", (h) => expect(() => hostSet([h])).toThrow());
it.each([
  "http://example.com",
  "https://user@example.com",
  "https://example.com:444",
  "https://example.com.evil.test",
  "https://x.example.com",
  "https://127.0.0.1",
  "data:text/plain,x",
  "file:///tmp/a",
  "bad",
])("requires exact HTTPS host %s", (u) =>
  expect(allowed(u, hosts)).toBe(false),
);
it.each([
  { op: "source" },
  { op: "eval", expression: "1" },
  { op: "navigate", url: "http://localhost" },
  { op: "click", name: "Save" },
  { op: "site_tools" },
  { op: "screenshot" },
  { op: "newtab" },
  { op: "close" },
  { op: "navigate", url: "https://other.com" },
])("rejects the entire workflow if any step violates policy %j", (step) =>
  expect(() => workflow({ steps: [first, step] }, hosts)).toThrow(),
);
it("accepts only bounded plans with a navigation first", () => {
  expect(workflow({ steps: [first, { op: "extract" }] }, hosts)).toHaveLength(
    2,
  );
  for (const steps of [[], Array(13).fill(first), [{ op: "snapshot" }]])
    expect(() => workflow({ steps }, hosts)).toThrow();
});
it.each([0, NaN, 33, Infinity, 1.2, -1])("checks capacity %s", (capacity) =>
  expect(() => new BrowserPool({ capacity })).toThrow(),
);
it("rejects duplicated, empty or weak secrets", async () => {
  const tenant = { token: "a".repeat(32), hosts: ["example.com"] };
  for (const tenants of [
    [],
    [tenant, tenant],
    [{ ...tenant, token: "weak" }],
    [{ ...tenant, hosts: [] }],
  ])
    await expect(serve({ tenants })).rejects.toThrow();
});
import { browserTool } from "../../src/tools";
it("only runs registered tasks, bounds results and masks failures", async () => {
  let runs = 0;
  const tool = browserTool({
    read: async () => {
      runs++;
      return "a".repeat(8001);
    },
    fail: async () => {
      throw Error("private");
    },
  });
  for (const input of [
    { page: "unknown" },
    { page: "constructor" },
    { page: "read", url: "https://example.com" },
    { page: "fail" },
  ]) {
    const result = await tool.anthropicResult({
      id: "a",
      name: "webpilot_read",
      input,
    });
    expect(result.is_error).toBe(true);
    expect(result.content).not.toContain("private");
  }
  for (const args of ["bad json", "null", '{"page":"__proto__"}']) {
    const r = await tool.openaiResult({
      name: "webpilot_read",
      call_id: "b",
      arguments: args,
    });
    expect(JSON.parse(r.output).ok).toBe(false);
  }
  expect(runs).toBe(0);
  const ok = await tool.openaiResult({
    name: "webpilot_read",
    call_id: "ok",
    arguments: '{"page":"read"}',
  });
  expect(JSON.parse(ok.output).truncated).toBe(true);
  expect(runs).toBe(1);
});
