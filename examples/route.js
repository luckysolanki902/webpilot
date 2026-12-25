// Next.js App Router. Copy job.mjs alongside this file.
// Replace the example gate with your own session and permissions check.
import { lookup } from "./job.mjs";
export const runtime = "nodejs";
export async function POST(request) {
  if (
    !process.env.APP_TOKEN ||
    request.headers.get("authorization") !== "Bearer " + process.env.APP_TOKEN
  )
    return new Response(null, { status: 401 });
  try {
    return Response.json(await lookup(request.signal));
  } catch {
    return new Response(null, { status: 502 });
  }
}
