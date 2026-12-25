import { lookup } from "./job.mjs";
export function mount(app, authorize) {
  app.post("/api/heading", { preHandler: authorize }, async (_req, reply) => {
    try {
      return await lookup();
    } catch {
      return reply.code(502).send({ error: "Could not confirm workflow" });
    }
  });
}
