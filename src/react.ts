"use client";
import { useCallback, useEffect, useRef, useState } from "react";
// The application endpoint authorizes a named task. Browser callers never receive a service token.
export function useWebpilot<T>(
  endpoint: string,
  decode: (value: unknown) => T,
) {
  const current = useRef<AbortController | null>(null);
  const [state, set] = useState<{ pending: boolean; data?: T; error?: string }>(
    { pending: false },
  );
  const cancel = useCallback(() => {
    if (current.current) {
      current.current.abort();
      current.current = null;
      set({
        pending: false,
        error: "Cancelled. Check the result before retrying.",
      });
    }
  }, []);
  useEffect(() => {
    set({ pending: false });
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [endpoint]);
  const run = useCallback(
    async (input: unknown = {}) => {
      if (current.current) return;
      const ctl = new AbortController();
      current.current = ctl;
      set({ pending: true });
      try {
        const url = new URL(endpoint, window.location.origin);
        if (url.origin !== window.location.origin) throw Error();
        const res = await fetch(url, {
          method: "POST",
          signal: ctl.signal,
          redirect: "error",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        });
        if (!res.ok) throw Error();
        const value = decode(await res.json());
        if (current.current === ctl) set({ pending: false, data: value });
      } catch {
        if (current.current === ctl)
          set({
            pending: false,
            error: "Could not confirm the workflow result.",
          });
      } finally {
        if (current.current === ctl) current.current = null;
      }
    },
    [endpoint, decode],
  );
  return { ...state, run, cancel };
}
