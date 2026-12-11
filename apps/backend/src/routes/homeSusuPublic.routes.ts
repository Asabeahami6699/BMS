import { Router } from "express";
import { getHomeSusuPublicView } from "../services/homeSusuService.js";

export const homeSusuPublicRouter = Router();

homeSusuPublicRouter.get("/:token", async (req, res) => {
  try {
    const token = String(req.params.token ?? "").trim();
    if (token.length < 12) {
      res.status(404).json({ error: "Link is invalid or expired" });
      return;
    }
    res.json(await getHomeSusuPublicView(token));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Not found";
    res.status(404).json({ error: message });
  }
});
