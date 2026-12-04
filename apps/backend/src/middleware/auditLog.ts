import type { NextFunction, Request, Response } from "express";
import { shouldWriteAuditLog, writeAuditLog } from "../services/auditService.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function normalizeIpAddress(raw: string | undefined | null): string | undefined {
  if (!raw) {
    return undefined;
  }
  let cleaned = raw.trim();
  if (!cleaned) {
    return undefined;
  }
  // If multiple proxy hops appear, pick the left-most (originating client) IP.
  if (cleaned.includes(",")) {
    cleaned = cleaned.split(",")[0]?.trim() ?? cleaned;
  }
  // Strip IPv6 brackets and optional port (e.g. "[::1]:12345" or "203.0.113.5:44321")
  if (cleaned.startsWith("[")) {
    const end = cleaned.indexOf("]");
    if (end > 1) {
      cleaned = cleaned.slice(1, end);
    }
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(cleaned)) {
    cleaned = cleaned.split(":")[0] ?? cleaned;
  }
  // Unwrap IPv4-mapped IPv6 addresses (e.g. "::ffff:102.176.44.12" -> "102.176.44.12")
  if (cleaned.toLowerCase().startsWith("::ffff:")) {
    cleaned = cleaned.slice(7);
  }
  // Normalize IPv6 loopback to IPv4 loopback for clarity
  if (cleaned === "::1" || cleaned === "0:0:0:0:0:0:0:1") {
    return "127.0.0.1";
  }
  return cleaned;
}

export function extractClientIp(req: Request): string | undefined {
  const headerCandidates = [
    req.headers["cf-connecting-ip"],
    req.headers["true-client-ip"],
    req.headers["x-real-ip"],
    req.headers["x-forwarded-for"]
  ];
  for (const candidate of headerCandidates) {
    const raw = Array.isArray(candidate) ? candidate[0] : candidate;
    const normalized = normalizeIpAddress(raw);
    if (normalized) {
      return normalized;
    }
  }
  return normalizeIpAddress(req.ip) ?? normalizeIpAddress(req.socket?.remoteAddress);
}

export function auditLog(req: Request, res: Response, next: NextFunction): void {
  const shouldTrack = MUTATING_METHODS.has(req.method.toUpperCase());
  if (!shouldTrack) {
    next();
    return;
  }

  let capturedError: string | undefined;
  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (
      res.statusCode >= 400 &&
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof (body as { error?: unknown }).error === "string"
    ) {
      capturedError = (body as { error: string }).error.slice(0, 500);
    }
    return origJson(body);
  }) as Response["json"];

  res.on("finish", () => {
    const tenantId = req.userContext?.tenantId;
    if (!tenantId) {
      return;
    }

    const ctx = req.auditContext;
    if (!ctx?.entityType && !ctx?.action && !shouldWriteAuditLog(req.method, req.originalUrl)) {
      return;
    }

    const metadata =
      capturedError !== undefined
        ? { ...(ctx?.metadata ?? {}), error: capturedError }
        : (ctx?.metadata ?? null);

    void writeAuditLog({
      tenantId,
      actorUserId: req.userContext?.userId,
      actorRole: req.userContext?.role,
      method: req.method,
      path: req.originalUrl,
      action: ctx?.action,
      statusCode: res.statusCode,
      branchId: req.effectiveBranchId ?? req.userContext?.branchId,
      ipAddress: extractClientIp(req),
      entityType: ctx?.entityType,
      entityId: ctx?.entityId,
      beforeSnapshot: ctx?.before ?? null,
      afterSnapshot: ctx?.after ?? null,
      metadata
    }).catch(() => {
      // Non-blocking logging by design.
    });
  });

  next();
}
