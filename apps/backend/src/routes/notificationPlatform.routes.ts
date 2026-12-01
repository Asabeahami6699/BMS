import { Router } from "express";
import { requirePermission } from "../middleware/requirePermission.js";
import { getNotificationPlatformStatus } from "../services/customerNotificationService.js";
import {
  listMessageLog,
  retryAllFailedMessages,
  retryAllUnsentMessages,
  retryMessageLogItem,
  type MessageLogQuery
} from "../services/messageLogService.js";

function queryString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    return value.trim();
  }
  return undefined;
}

export const notificationPlatformRouter = Router();

notificationPlatformRouter.get(
  "/status",
  requirePermission("workspace.notifications"),
  async (_req, res) => {
    const status = await getNotificationPlatformStatus();
    res.json(status);
  }
);

notificationPlatformRouter.get(
  "/log",
  requirePermission("workspace.notifications"),
  async (req, res) => {
    const context = req.userContext;
    if (!context?.tenantId || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const rawLimit = queryString(req.query.limit);
    const rawStatus = queryString(req.query.status);
    const rawChannel = queryString(req.query.channel);
    const query: MessageLogQuery = {
      limit: rawLimit ? Number(rawLimit) : undefined,
      before: queryString(req.query.before),
      from: queryString(req.query.from),
      to: queryString(req.query.to),
      status:
        rawStatus === "failed" ||
        rawStatus === "sent" ||
        rawStatus === "pending" ||
        rawStatus === "logged" ||
        rawStatus === "unsent" ||
        rawStatus === "unverified_v1"
          ? rawStatus
          : "all",
      channel: rawChannel === "sms" || rawChannel === "email" ? rawChannel : "all",
      q: queryString(req.query.q)
    };
    try {
      const log = await listMessageLog(context.tenantId, context.subscribedAddons, query);
      res.json(log);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to load message log"
      });
    }
  }
);

notificationPlatformRouter.post(
  "/log/retry-failed",
  requirePermission("workspace.notifications"),
  async (req, res) => {
    const context = req.userContext;
    if (!context?.tenantId || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    try {
      const summary = await retryAllFailedMessages(context.tenantId, context.subscribedAddons);
      res.json(summary);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to retry messages"
      });
    }
  }
);

notificationPlatformRouter.post(
  "/log/retry-unsent",
  requirePermission("workspace.notifications"),
  async (req, res) => {
    const context = req.userContext;
    if (!context?.tenantId || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawChannel = typeof body.channel === "string" ? body.channel.trim() : undefined;
    try {
      const summary = await retryAllUnsentMessages(context.tenantId, context.subscribedAddons, {
        from: typeof body.from === "string" ? body.from : undefined,
        to: typeof body.to === "string" ? body.to : undefined,
        channel: rawChannel === "sms" || rawChannel === "email" ? rawChannel : "all",
        limit: typeof body.limit === "number" ? body.limit : undefined
      });
      res.json(summary);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to resend unsent messages"
      });
    }
  }
);

notificationPlatformRouter.post(
  "/log/:id/retry",
  requirePermission("workspace.notifications"),
  async (req, res) => {
    const context = req.userContext;
    if (!context?.tenantId || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const itemId = decodeURIComponent(rawId ?? "");
    try {
      const result = await retryMessageLogItem(
        context.tenantId,
        itemId,
        context.subscribedAddons
      );
      res.json(result);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to retry message"
      });
    }
  }
);
