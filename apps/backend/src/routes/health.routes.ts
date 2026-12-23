import { Router } from "express";

export const healthRouter = Router();

function liveRevision(): string | undefined {
  const raw = process.env.RENDER_GIT_COMMIT ?? process.env.GIT_COMMIT ?? "";
  const revision = raw.trim().slice(0, 7);
  return revision || undefined;
}

healthRouter.get("/", (_req, res) => {
  const revision = liveRevision();
  res.json(revision ? { status: "ok", revision } : { status: "ok" });
});
