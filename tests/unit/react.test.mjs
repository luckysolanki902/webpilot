import { createElement } from "react";
import { create, act } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { useWebpilot } from "../../src/react.ts";
it("sends one same-origin request, decodes replies, handles cancellation and ignores stale work", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", { location: { origin: "https://my.example" } });
  const mock = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ value: 1 }) });
  vi.stubGlobal("fetch", mock);
  let app, api;
  function Probe({ endpoint }) {
    api = useWebpilot(endpoint, (d) => d.value);
    return null;
  }
  const tree = (endpoint = "/lookup") => createElement(Probe, { endpoint });
  try {
    await act(async () => {
      app = create(tree());
    });
    await act(async () => {
      await Promise.all([api.run(), api.run()]);
    });
    expect(mock).toHaveBeenCalledTimes(1);
    expect(api.data).toBe(1);
    let finish, promise;
    mock.mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    await act(async () => {
      promise = api.run();
    });
    expect(api.pending).toBe(true);
    await act(async () => {
      api.cancel();
      finish({ ok: true, json: async () => ({ value: 2 }) });
      await promise;
    });
    expect(api.error).toContain("Cancelled");
    expect(api.data).toBeUndefined();
    await act(async () => app.update(tree("https://other.example")));
    await act(async () => {
      await api.run();
    });
    expect(mock).toHaveBeenCalledTimes(2);
    expect(api.error).toBeTruthy();
  } finally {
    await act(async () => app?.unmount());
    vi.unstubAllGlobals();
  }
});
