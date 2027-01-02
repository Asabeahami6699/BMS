import {
  sendSmsBroadcastSchema,
  sendTestSmsSchema,
  updateSmsBroadcastTemplateSchema,
  updateTenantSmsSettingsSchema,
  hasTenantAddon
} from "@bms/shared";
import { Router } from "express";
import { requirePermission } from "../middleware/requirePermission.js";
import {
  getSmsPlatformStatus,
  sendTestCustomerSms
} from "../services/customerSmsService.js";
import {
  getSmsBroadcastDesk,
  saveSmsBroadcastTemplate,
  sendSmsBroadcast
} from "../services/smsBroadcastService.js";
import {
  getTenantSmsSettings,
  upsertTenantSmsSettings
} from "../services/tenantSmsSettingsService.js";
import { getTenantSmsUsage } from "../services/smsUsageService.js";

export const smsSettingsRouter = Router();

function requireSmsAddon(req: import("express").Request, res: import("express").Response): boolean {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  if (!hasTenantAddon(context.subscribedAddons, "sms_notifications")) {
    res.status(403).json({ error: "SMS notifications add-on is not active on this subscription" });
    return false;
  }
  return true;
}

smsSettingsRouter.get("/status", requirePermission("workspace.notifications"), async (req, res) => {
  if (!requireSmsAddon(req, res)) {
    return;
  }
  const platform = await getSmsPlatformStatus();
  res.json(platform);
});

smsSettingsRouter.get("/usage", requirePermission("workspace.notifications"), async (req, res) => {
  const tenantId = req.userContext?.tenantId;
  if (!tenantId || tenantId === "platform") {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    res.json(await getTenantSmsUsage(tenantId));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load SMS usage"
    });
  }
});

smsSettingsRouter.get("/", requirePermission("workspace.notifications"), async (req, res) => {
  const tenantId = req.userContext?.tenantId;
  if (!tenantId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!requireSmsAddon(req, res)) {
    return;
  }

  try {
    const settings = await getTenantSmsSettings(tenantId);
    res.json(settings);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load SMS settings"
    });
  }
});

smsSettingsRouter.put("/", requirePermission("workspace.notifications"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!requireSmsAddon(req, res)) {
    return;
  }

  const parsed = updateTenantSmsSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid SMS settings", details: parsed.error.flatten() });
    return;
  }

  try {
    const updated = await upsertTenantSmsSettings(context.tenantId, context.userId, parsed.data);
    res.json(updated);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to save SMS settings"
    });
  }
});

function requireTenantAdmin(req: import("express").Request, res: import("express").Response): boolean {
  const role = req.userContext?.role;
  if (role === "admin") {
    return true;
  }
  res.status(403).json({ error: "Only the company admin can send a message to all customers." });
  return false;
}

smsSettingsRouter.get("/broadcast", requirePermission("workspace.notifications"), async (req, res) => {
  const tenantId = req.userContext?.tenantId;
  if (!tenantId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!requireTenantAdmin(req, res)) {
    return;
  }
  if (!requireSmsAddon(req, res)) {
    return;
  }
  try {
    res.json(await getSmsBroadcastDesk(tenantId));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load broadcast templates"
    });
  }
});

smsSettingsRouter.put("/broadcast/template", requirePermission("workspace.notifications"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!requireTenantAdmin(req, res)) {
    return;
  }
  if (!requireSmsAddon(req, res)) {
    return;
  }
  const parsed = updateSmsBroadcastTemplateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid template" });
    return;
  }
  try {
    res.json(await saveSmsBroadcastTemplate(context.tenantId, context.userId, parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to save broadcast template"
    });
  }
});

smsSettingsRouter.post("/broadcast/send", requirePermission("workspace.notifications"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!requireTenantAdmin(req, res)) {
    return;
  }
  if (!requireSmsAddon(req, res)) {
    return;
  }
  const parsed = sendSmsBroadcastSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid broadcast" });
    return;
  }
  try {
    res.json(
      await sendSmsBroadcast({
        tenantId: context.tenantId,
        userId: context.userId,
        subscribedAddons: context.subscribedAddons,
        payload: parsed.data
      })
    );
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to send broadcast"
    });
  }
});

smsSettingsRouter.post("/test", requirePermission("workspace.notifications"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!requireSmsAddon(req, res)) {
    return;
  }

  const parsed = sendTestSmsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid test SMS payload", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await sendTestCustomerSms({
      tenantId: context.tenantId,
      phone: parsed.data.phone,
      message: parsed.data.message,
      subscribedAddons: context.subscribedAddons
    });
    res.json(result);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to send test SMS"
    });
  }
});
