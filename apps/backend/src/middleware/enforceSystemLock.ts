import type { NextFunction, Request, Response } from "express";
import { getSystemLockStatusForContext } from "../services/systemLockService.js";

const EXEMPT_PREFIXES = [
  "/health",
  "/api/v1/auth",
  "/api/v1/system-lock/status"
];

/**
 * Enforces active system maintenance locks at the API layer so locked users
 * cannot bypass the fullscreen lock screen via direct API calls.
 */
export async function enforceSystemLock(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (EXEMPT_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
    next();
    return;
  }

  const ctx = req.userContext;
  if (!ctx || ctx.role === "super_admin") {
    next();
    return;
  }

  try {
    const status = await getSystemLockStatusForContext({
      role: ctx.role,
      tenantId: ctx.tenantId
    });

    if (status.locked && status.activeLock) {
      res.status(503).json({
        error: status.activeLock.message || "The system is currently locked for maintenance.",
        code: "SYSTEM_LOCKED",
        lock: status.activeLock
      });
      return;
    }

    next();
  } catch {
    // Fail open on transient lookup errors so legitimate traffic isn't stranded
    next();
  }
}
