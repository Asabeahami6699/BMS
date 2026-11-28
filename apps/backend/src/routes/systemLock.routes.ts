import {
  createSystemLockSchema,
  updateSystemLockSchema,
  updateTenantSystemLockScheduleSchema
} from "@bms/shared";
import { Router, type Request, type Response } from "express";
import { setRequestAuditContext } from "../services/auditService.js";
import { validateBody } from "../middleware/validateBody.js";
import {
  activateSystemLock,
  deleteSystemLock,
  getSystemLockStatusForContext,
  getTenantSystemLockSchedule,
  listManagedSystemLocks,
  skipCurrentScheduledLockWindow,
  unlockSystemLock,
  updateSystemLock,
  updateTenantSystemLockSchedule
} from "../services/systemLockService.js";

export const systemLockRouter = Router();

function requireLockManager(
  req: Request,
  res: Response
): { userId: string; email?: string; role: string; tenantId?: string } | null {
  const ctx = req.userContext;
  if (!ctx) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  if (ctx.role !== "super_admin" && ctx.role !== "admin") {
    res.status(403).json({ error: "Only Super Admin or Company Admin can manage system locks" });
    return null;
  }
  return {
    userId: ctx.userId,
    email: ctx.email,
    role: ctx.role,
    tenantId: ctx.tenantId
  };
}

function requireTenantAdmin(
  req: Request,
  res: Response
): { userId: string; email?: string; role: "admin"; tenantId: string } | null {
  const ctx = req.userContext;
  if (!ctx) {
    res.status(401).json({ error: "Unauthorized" });
    return null;
  }
  if (ctx.role !== "admin" || !ctx.tenantId) {
    res.status(403).json({
      error: "Only Company Admin can configure a daily automatic system lock schedule"
    });
    return null;
  }
  return {
    userId: ctx.userId,
    email: ctx.email,
    role: "admin",
    tenantId: ctx.tenantId
  };
}

/** Live system lock status for any authenticated user (used by UI overlay & polling). */
systemLockRouter.get("/status", async (req, res) => {
  const ctx = req.userContext;
  if (!ctx) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const status = await getSystemLockStatusForContext({
      role: ctx.role,
      tenantId: ctx.tenantId
    });
    res.json(status);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to check system lock status"
    });
  }
});

/** Management list (active locks + history + daily schedule for Company Admin). */
systemLockRouter.get("/manage", async (req, res) => {
  const actor = requireLockManager(req, res);
  if (!actor) return;
  try {
    const [managed, status, scheduleInfo] = await Promise.all([
      listManagedSystemLocks(actor),
      getSystemLockStatusForContext(actor),
      actor.role === "admin" && actor.tenantId
        ? getTenantSystemLockSchedule(actor.tenantId)
        : Promise.resolve(null)
    ]);
    res.json({
      scope: actor.role === "super_admin" ? "platform" : "tenant",
      locks: managed.locks,
      storageReady: managed.storageReady,
      status,
      schedule: scheduleInfo?.schedule ?? null,
      scheduleStorageReady: scheduleInfo ? scheduleInfo.storageReady : true
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load system locks"
    });
  }
});

/** Read daily automatic lock schedule (Company Admin only). */
systemLockRouter.get("/schedule", async (req, res) => {
  const actor = requireTenantAdmin(req, res);
  if (!actor) return;
  try {
    const result = await getTenantSystemLockSchedule(actor.tenantId);
    res.json(result);
  } catch (error) {
    res.status(500).json({
      error:
        error instanceof Error
          ? error.message
          : "Failed to load daily automatic lock schedule"
    });
  }
});

/** Create or update daily automatic lock schedule (Company Admin only). */
systemLockRouter.put(
  "/schedule",
  validateBody(updateTenantSystemLockScheduleSchema),
  async (req, res) => {
    const actor = requireTenantAdmin(req, res);
    if (!actor) return;
    try {
      const updated = await updateTenantSystemLockSchedule(actor, req.body);
      setRequestAuditContext(req, {
        entityType: "tenant_system_lock_schedule",
        entityId: actor.tenantId,
        after: updated as unknown as Record<string, unknown>,
        metadata: {
          enabled: updated.enabled,
          lockTime: updated.lockTime,
          unlockTime: updated.unlockTime,
          timezone: updated.timezone
        }
      });
      res.json(updated);
    } catch (error) {
      res.status(400).json({
        error:
          error instanceof Error
            ? error.message
            : "Failed to save daily automatic lock schedule"
      });
    }
  }
);

/** Temporarily unlock the currently active scheduled lock window without disabling tomorrow's lock. */
systemLockRouter.post("/schedule/skip-current", async (req, res) => {
  const actor = requireTenantAdmin(req, res);
  if (!actor) return;
  try {
    const result = await skipCurrentScheduledLockWindow(actor);
    setRequestAuditContext(req, {
      entityType: "tenant_system_lock_schedule",
      entityId: actor.tenantId,
      after: result.schedule as unknown as Record<string, unknown>,
      metadata: {
        unlockedUntil: result.unlockedUntil,
        wasActive: result.wasActive
      }
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({
      error:
        error instanceof Error
          ? error.message
          : "Failed to unlock current scheduled lock window"
    });
  }
});

/** Activate a new system maintenance lock. */
systemLockRouter.post("/", validateBody(createSystemLockSchema), async (req, res) => {
  const actor = requireLockManager(req, res);
  if (!actor) return;
  try {
    const created = await activateSystemLock(actor, req.body);
    setRequestAuditContext(req, {
      entityType: "system_lock",
      entityId: created.id,
      after: created as unknown as Record<string, unknown>,
      metadata: {
        scope: created.scope,
        targetTenantId: created.tenantId
      }
    });
    res.status(201).json(created);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to activate system lock"
    });
  }
});

/** Convenience endpoint to unlock a system lock immediately. */
systemLockRouter.post("/:id/unlock", async (req, res) => {
  const actor = requireLockManager(req, res);
  if (!actor) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const updated = await unlockSystemLock(actor, id);
    setRequestAuditContext(req, {
      entityType: "system_lock",
      entityId: updated.id,
      after: updated as unknown as Record<string, unknown>
    });
    res.json(updated);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to unlock system";
    res.status(/not found/i.test(message) ? 404 : /permission/i.test(message) ? 403 : 400).json({
      error: message
    });
  }
});

/** Update title/message, extend timer, or toggle active state. */
systemLockRouter.patch("/:id", validateBody(updateSystemLockSchema), async (req, res) => {
  const actor = requireLockManager(req, res);
  if (!actor) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    const updated = await updateSystemLock(actor, id, req.body);
    setRequestAuditContext(req, {
      entityType: "system_lock",
      entityId: updated.id,
      after: updated as unknown as Record<string, unknown>
    });
    res.json(updated);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to update system lock";
    res.status(/not found/i.test(message) ? 404 : /permission/i.test(message) ? 403 : 400).json({
      error: message
    });
  }
});

/** Delete a lock history record. */
systemLockRouter.delete("/:id", async (req, res) => {
  const actor = requireLockManager(req, res);
  if (!actor) return;
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  try {
    await deleteSystemLock(actor, id);
    setRequestAuditContext(req, {
      entityType: "system_lock",
      entityId: id
    });
    res.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to delete system lock";
    res.status(/not found/i.test(message) ? 404 : /permission/i.test(message) ? 403 : 400).json({
      error: message
    });
  }
});
