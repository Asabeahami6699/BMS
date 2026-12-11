import { Router, type Request } from "express";
import {
  addHomeSusuMemberSchema,
  createHomeSusuGroupSchema,
  recordHomeSusuContributionSchema,
  recordHomeSusuPayoutSchema,
  updateHomeSusuGroupSchema
} from "@bms/shared";
import { requireIdempotencyKey } from "../middleware/idempotency.js";
import { requirePermission } from "../middleware/requirePermission.js";
import { resolveRequestBranchFilter } from "../middleware/branchScope.js";
import {
  addHomeSusuMember,
  createHomeSusuGroup,
  getHomeSusuGroupDetail,
  listHomeSusuGroups,
  recordHomeSusuContribution,
  recordHomeSusuPayout,
  removeHomeSusuMember,
  resendHomeSusuInvite,
  startHomeSusuCycle,
  updateHomeSusuGroup
} from "../services/homeSusuService.js";

export const homeSusuRouter = Router();

function actorFromReq(req: Request) {
  const ctx = req.userContext!;
  return {
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    role: ctx.role,
    permissions: ctx.permissions ?? [],
    scopeType: (ctx.scopeType === "branch" ? "branch" : "head_office") as "head_office" | "branch",
    branchId: ctx.branchId
  };
}

homeSusuRouter.get("/groups", requirePermission("home_susu.read"), async (req, res) => {
  try {
    res.json(await listHomeSusuGroups(actorFromReq(req), resolveRequestBranchFilter(req)));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Failed to list Home Susu groups" });
  }
});

homeSusuRouter.get("/groups/:groupId", requirePermission("home_susu.read"), async (req, res) => {
  try {
    res.json(await getHomeSusuGroupDetail(actorFromReq(req), String(req.params.groupId)));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load group";
    res.status(message.includes("not found") || message.includes("access") ? 404 : 400).json({ error: message });
  }
});

homeSusuRouter.post("/groups", requirePermission("home_susu.groups.manage"), async (req, res) => {
  const parsed = createHomeSusuGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid group", details: parsed.error.flatten() });
    return;
  }
  try {
    res.status(201).json(await createHomeSusuGroup(actorFromReq(req), parsed.data));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to create group" });
  }
});

homeSusuRouter.patch("/groups/:groupId", requirePermission("home_susu.groups.manage"), async (req, res) => {
  const parsed = updateHomeSusuGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid update", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json(await updateHomeSusuGroup(actorFromReq(req), String(req.params.groupId), parsed.data));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to update group" });
  }
});

homeSusuRouter.post(
  "/groups/:groupId/members",
  requirePermission("home_susu.members.manage"),
  async (req, res) => {
    const parsed = addHomeSusuMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid member", details: parsed.error.flatten() });
      return;
    }
    try {
      res.status(201).json(await addHomeSusuMember(actorFromReq(req), String(req.params.groupId), parsed.data));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Failed to add member" });
    }
  }
);

homeSusuRouter.delete(
  "/groups/:groupId/members/:memberId",
  requirePermission("home_susu.members.manage"),
  async (req, res) => {
    try {
      res.json(
        await removeHomeSusuMember(actorFromReq(req), String(req.params.groupId), String(req.params.memberId))
      );
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Failed to remove member" });
    }
  }
);

homeSusuRouter.post(
  "/groups/:groupId/members/:memberId/invite",
  requirePermission("home_susu.sms.send"),
  async (req, res) => {
    try {
      res.json(
        await resendHomeSusuInvite(actorFromReq(req), String(req.params.groupId), String(req.params.memberId))
      );
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Failed to send invite" });
    }
  }
);

homeSusuRouter.post(
  "/groups/:groupId/cycles/start",
  requirePermission("home_susu.groups.manage"),
  async (req, res) => {
    try {
      res.json(await startHomeSusuCycle(actorFromReq(req), String(req.params.groupId)));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Failed to start cycle" });
    }
  }
);

homeSusuRouter.post(
  "/groups/:groupId/contributions",
  requirePermission("home_susu.collect"),
  requireIdempotencyKey,
  async (req, res) => {
    const parsed = recordHomeSusuContributionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid contribution", details: parsed.error.flatten() });
      return;
    }
    try {
      res.status(201).json(
        await recordHomeSusuContribution(actorFromReq(req), String(req.params.groupId), parsed.data)
      );
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Failed to record contribution" });
    }
  }
);

homeSusuRouter.post(
  "/groups/:groupId/payout",
  requirePermission("home_susu.payout"),
  requireIdempotencyKey,
  async (req, res) => {
    const parsed = recordHomeSusuPayoutSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid payout", details: parsed.error.flatten() });
      return;
    }
    try {
      res.json(await recordHomeSusuPayout(actorFromReq(req), String(req.params.groupId), parsed.data));
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Failed to record payout" });
    }
  }
);
