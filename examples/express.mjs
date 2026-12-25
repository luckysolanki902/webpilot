import { lookup } from "./job.mjs";
export function mount(app, authorize) {
  app.post("/api/heading", authorize, async (_req, res) => {
    try {
      res.json(await lookup());
    } catch {
      res.status(502).json({ error: "Could not confirm workflow" });
    }
  });
}
