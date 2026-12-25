"use client";
import { useWebpilot } from "webpilot-cli/react";
// Use a session-authenticated app endpoint. Keep service credentials on the server.
function heading(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("heading" in value) ||
    typeof value.heading !== "string"
  )
    throw new Error("Unexpected response");
  return value.heading;
}
export function Heading() {
  const { run, cancel, pending, data, error } = useWebpilot(
    "/api/heading",
    heading,
  );
  return (
    <div>
      <button type="button" onClick={() => (pending ? cancel() : void run())}>
        {pending ? "Cancel" : "Get heading"}
      </button>
      <output aria-live="polite">{error ?? data}</output>
    </div>
  );
}
