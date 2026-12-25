import { clip, count } from "../core/view.js";
import { WebpilotError, type Webpilot } from "../sdk.js";

/** Exact target, no accessibility-tree dump. Measure tokens lazily for short reads. */
export async function compactView(
  session: Webpilot,
  options: {
    selector: string;
    maxTokens?: number;
    required?: readonly string[];
  },
) {
  const max = options.maxTokens ?? 256;
  if (
    !Number.isInteger(max) ||
    max < 16 ||
    max > 32000 ||
    !options.selector?.trim() ||
    (options.required !== undefined &&
      (!Array.isArray(options.required) ||
        options.required.length > 64 ||
        options.required.some((s) => typeof s !== "string" || !s.length)))
  )
    throw new WebpilotError("INVALID", "Invalid view options");
  const result = await session.extract({
    selector: options.selector,
    full: true,
  });
  const text =
    Buffer.byteLength(result.text) <= max
      ? result.text
      : clip(result.text, max);
  if (!text || options.required?.some((s) => !text.includes(s)))
    throw new WebpilotError(
      "UNCONFIRMED",
      "Required content is missing from the view",
    );
  return {
    text,
    truncated: text !== result.text,
    get tokens() {
      return count(text);
    },
  };
}

/** Compress only successful named-fill receipts. Never hide partial outcomes. */
export function compactReceipt(
  reply: Pick<import("../sdk.js").Result, "status" | "text">,
): string {
  try {
    if (reply.status !== "verified" || reply.text.length > 65536) throw Error();
    const { total, completed, attempted, path, fields } = JSON.parse(
      reply.text,
    );
    if (
      !Number.isSafeInteger(total) ||
      total < 1 ||
      completed !== total ||
      attempted !== total ||
      !["cdp", "batch", "playwright"].includes(path) ||
      !Array.isArray(fields) ||
      fields.length !== total ||
      !fields.every((x) => x === "checked")
    )
      throw Error();
    return total + "/" + total + " checked (" + path + ")";
  } catch {
    throw new WebpilotError(
      "UNCONFIRMED",
      "Expected a complete verified fill receipt",
    );
  }
}
