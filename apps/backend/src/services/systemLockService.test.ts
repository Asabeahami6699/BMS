import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

vi.mock("../config/supabaseClient.js", () => ({
  getSupabaseAdminClient: () => null
}));

vi.mock("./authService.js", () => ({
  listPlatformTenants: async () => [
    { id: "tenant-a", name: "Alpha Susu Ltd" },
    { id: "tenant-b", name: "Beta Microfinance" }
  ]
}));

import { enforceSystemLock } from "../middleware/enforceSystemLock.js";
import {
  activateSystemLock,
  clearMemorySystemLocks,
  getSystemLockStatusForContext,
  getTenantSystemLockSchedule,
  listManagedSystemLocks,
  skipCurrentScheduledLockWindow,
  unlockSystemLock,
  updateSystemLock,
  updateTenantSystemLockSchedule
} from "./systemLockService.js";

function runMiddleware(
  req: Partial<Request>
): Promise<{ nextCalled: boolean; statusCode: number; body: unknown }> {
  return new Promise((resolve) => {
    let statusCode = 200;
    let body: unknown = null;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        body = payload;
        resolve({ nextCalled: false, statusCode, body });
        return this;
      }
    } as unknown as Response;

    const next: NextFunction = () => {
      resolve({ nextCalled: true, statusCode: 200, body: null });
    };

    void enforceSystemLock(req as Request, res, next);
  });
}

describe("System Maintenance Lock (Tenant Admin & Super Admin)", () => {
  beforeEach(() => {
    clearMemorySystemLocks();
  });

  it("isolates a tenant-admin lock strictly to that tenant's non-admin staff while letting its admin bypass & unlock", async () => {
    const lock = await activateSystemLock(
      { userId: "admin-a", email: "admin@alpha.test", role: "admin", tenantId: "tenant-a" },
      {
        title: "EOD Maintenance",
        message: "Closing branch vault and balancing ledgers.",
        timerMode: "duration",
        durationMinutes: 30
      }
    );
    expect(lock.scope).toBe("tenant");
    expect(lock.tenantId).toBe("tenant-a");

    // Non-admin staff & field agents in Tenant A are locked
    const agentA = await getSystemLockStatusForContext({
      role: "field_agent",
      tenantId: "tenant-a"
    });
    expect(agentA.locked).toBe(true);
    expect(agentA.canBypass).toBe(false);
    expect(agentA.activeLock?.id).toBe(lock.id);

    const coordinatorA = await getSystemLockStatusForContext({
      role: "coordinator",
      tenantId: "tenant-a"
    });
    expect(coordinatorA.locked).toBe(true);

    // Tenant A's Company Admin is NOT locked out (can bypass & unlock)
    const adminA = await getSystemLockStatusForContext({
      role: "admin",
      tenantId: "tenant-a"
    });
    expect(adminA.locked).toBe(false);
    expect(adminA.canBypass).toBe(true);
    expect(adminA.canUnlock).toBe(true);
    expect(adminA.activeLock?.id).toBe(lock.id);

    // Tenant B users are completely unaffected!
    const agentB = await getSystemLockStatusForContext({
      role: "field_agent",
      tenantId: "tenant-b"
    });
    expect(agentB.locked).toBe(false);
    expect(agentB.activeLock).toBeNull();

    // Tenant B admin CANNOT unlock Tenant A's lock
    await expect(
      unlockSystemLock({ userId: "admin-b", role: "admin", tenantId: "tenant-b" }, lock.id)
    ).rejects.toThrow(/permission/i);

    // Tenant A admin unlocks cleanly -> staff immediately unlocked
    await unlockSystemLock({ userId: "admin-a", role: "admin", tenantId: "tenant-a" }, lock.id);
    const agentAAfter = await getSystemLockStatusForContext({
      role: "field_agent",
      tenantId: "tenant-a"
    });
    expect(agentAAfter.locked).toBe(false);
  });

  it("Super Admin tenant-specific lock locks even that tenant's Company Admin without affecting other tenants", async () => {
    const lock = await activateSystemLock(
      { userId: "super-1", email: "super@aabanker.com", role: "super_admin" },
      {
        scope: "platform_tenant",
        tenantId: "tenant-a",
        title: "Tenant Migration",
        message: "Upgrading Alpha Susu database.",
        timerMode: "none"
      }
    );
    expect(lock.scope).toBe("platform_tenant");
    expect(lock.tenantId).toBe("tenant-a");
    expect(lock.tenantName).toBe("Alpha Susu Ltd");

    // Tenant A's Company Admin IS locked and CANNOT bypass or unlock a Super Admin lock
    const adminA = await getSystemLockStatusForContext({
      role: "admin",
      tenantId: "tenant-a"
    });
    expect(adminA.locked).toBe(true);
    expect(adminA.canBypass).toBe(false);
    expect(adminA.canUnlock).toBe(false);

    await expect(
      unlockSystemLock({ userId: "admin-a", role: "admin", tenantId: "tenant-a" }, lock.id)
    ).rejects.toThrow(/permission/i);

    // Tenant B is unaffected
    const staffB = await getSystemLockStatusForContext({
      role: "teller",
      tenantId: "tenant-b"
    });
    expect(staffB.locked).toBe(false);

    // Super Admin can bypass & unlock
    const superStatus = await getSystemLockStatusForContext({ role: "super_admin" });
    expect(superStatus.locked).toBe(false);
    expect(superStatus.canBypass).toBe(true);
    expect(superStatus.activeLocksCount).toBe(1);

    await unlockSystemLock({ userId: "super-1", role: "super_admin" }, lock.id);
    expect((await getSystemLockStatusForContext({ role: "admin", tenantId: "tenant-a" })).locked).toBe(
      false
    );
  });

  it("Super Admin platform-wide lock locks ALL tenants and blocks API requests via enforceSystemLock middleware", async () => {
    const lock = await activateSystemLock(
      { userId: "super-1", email: "super@aabanker.com", role: "super_admin" },
      {
        scope: "platform_all",
        title: "Platform Upgrade",
        message: "All services are paused for 20 minutes during maintenance.",
        timerMode: "duration",
        durationMinutes: 20
      }
    );
    expect(lock.scope).toBe("platform_all");
    expect(lock.tenantId).toBeNull();

    // Both Tenant A admin and Tenant B teller are locked
    expect((await getSystemLockStatusForContext({ role: "admin", tenantId: "tenant-a" })).locked).toBe(
      true
    );
    expect((await getSystemLockStatusForContext({ role: "teller", tenantId: "tenant-b" })).locked).toBe(
      true
    );

    // API middleware blocks Tenant A requests with HTTP 503 SYSTEM_LOCKED
    const blockedRes = await runMiddleware({
      path: "/api/v1/customers",
      userContext: { userId: "u-1", role: "admin", tenantId: "tenant-a" } as Request["userContext"]
    });
    expect(blockedRes.nextCalled).toBe(false);
    expect(blockedRes.statusCode).toBe(503);
    expect((blockedRes.body as { code?: string }).code).toBe("SYSTEM_LOCKED");

    // Status & auth endpoints remain accessible so clients can detect unlock or sign out
    const statusRes = await runMiddleware({
      path: "/api/v1/system-lock/status",
      userContext: { userId: "u-1", role: "admin", tenantId: "tenant-a" } as Request["userContext"]
    });
    expect(statusRes.nextCalled).toBe(true);

    // Super Admin requests always pass through
    const superRes = await runMiddleware({
      path: "/api/v1/platform/tenants",
      userContext: { userId: "super-1", role: "super_admin", tenantId: "platform" } as Request["userContext"]
    });
    expect(superRes.nextCalled).toBe(true);

    // Extending & unlocking works cleanly
    const extended = await updateSystemLock(
      { userId: "super-1", role: "super_admin" },
      lock.id,
      { extendMinutes: 30 }
    );
    expect(extended.durationMinutes).toBe(50);

    await unlockSystemLock({ userId: "super-1", role: "super_admin" }, lock.id);
    const afterUnlock = await runMiddleware({
      path: "/api/v1/customers",
      userContext: { userId: "u-1", role: "admin", tenantId: "tenant-a" } as Request["userContext"]
    });
    expect(afterUnlock.nextCalled).toBe(true);

    const managed = await listManagedSystemLocks({ role: "super_admin" });
    expect(managed.locks.length).toBe(1);
    expect(managed.locks[0]!.isActive).toBe(false);
  });

  it("activates daily overnight auto-lock at lockTime and automatically reopens at unlockTime", async () => {
    const saved = await updateTenantSystemLockSchedule(
      { userId: "admin-a", email: "admin@alpha.test", role: "admin", tenantId: "tenant-a" },
      {
        enabled: true,
        lockTime: "18:00",
        unlockTime: "07:00",
        timezone: "Africa/Accra",
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
        title: "After-Hours Auto-Lock",
        message: "Closed at 6:00 PM. Reopens at 7:00 AM."
      }
    );
    expect(saved.enabled).toBe(true);
    expect(saved.lockTime).toBe("18:00");
    expect(saved.unlockTime).toBe("07:00");

    // 17:59 UTC (Africa/Accra is UTC+0): still open
    const beforeLock = Date.UTC(2026, 10, 28, 17, 59, 0);
    expect(
      (await getSystemLockStatusForContext({ role: "teller", tenantId: "tenant-a" }, beforeLock))
        .locked
    ).toBe(false);

    // 18:00 UTC: auto-lock activates for non-admin staff in Tenant A
    const atLock = Date.UTC(2026, 10, 28, 18, 0, 0);
    const tellerEvening = await getSystemLockStatusForContext(
      { role: "teller", tenantId: "tenant-a" },
      atLock
    );
    expect(tellerEvening.locked).toBe(true);
    expect(tellerEvening.activeLock?.isScheduled).toBe(true);
    expect(tellerEvening.activeLock?.id).toBe("schedule:tenant-a");
    expect(tellerEvening.activeLock?.expiresAt).toBe(
      new Date(Date.UTC(2026, 10, 29, 7, 0, 0)).toISOString()
    );

    // Company Admin bypasses & can unlock; Tenant B is unaffected
    const adminEvening = await getSystemLockStatusForContext(
      { role: "admin", tenantId: "tenant-a" },
      atLock
    );
    expect(adminEvening.locked).toBe(false);
    expect(adminEvening.canBypass).toBe(true);
    expect(adminEvening.canUnlock).toBe(true);
    expect(adminEvening.activeLock?.isScheduled).toBe(true);

    expect(
      (await getSystemLockStatusForContext({ role: "teller", tenantId: "tenant-b" }, atLock))
        .locked
    ).toBe(false);

    // Next morning 06:59 UTC: still locked (overnight spillover)
    const beforeReopen = Date.UTC(2026, 10, 29, 6, 59, 0);
    expect(
      (
        await getSystemLockStatusForContext(
          { role: "field_agent", tenantId: "tenant-a" },
          beforeReopen
        )
      ).locked
    ).toBe(true);

    // Next morning 07:00 UTC: automatically reopens!
    const atReopen = Date.UTC(2026, 10, 29, 7, 0, 0);
    expect(
      (await getSystemLockStatusForContext({ role: "field_agent", tenantId: "tenant-a" }, atReopen))
        .locked
    ).toBe(false);
  });

  it("supports same-day auto-lock windows, day-of-week filters, and early unlock without disabling next day", async () => {
    // 2026-11-28 is Saturday (day 6); 2026-11-29 is Sunday (day 0); 2026-11-30 is Monday (day 1)
    await updateTenantSystemLockSchedule(
      { userId: "admin-a", role: "admin", tenantId: "tenant-a" },
      {
        enabled: true,
        lockTime: "13:00",
        unlockTime: "14:30",
        timezone: "Africa/Accra",
        daysOfWeek: [1, 2, 3, 4, 5, 6], // Mon-Sat only (not Sunday)
        title: "Midday Audit Lock",
        message: "Daily midday reconciliation from 13:00 to 14:30."
      }
    );

    // Saturday 13:30 UTC -> LOCKED
    const satInside = Date.UTC(2026, 10, 28, 13, 30, 0);
    expect(
      (await getSystemLockStatusForContext({ role: "coordinator", tenantId: "tenant-a" }, satInside))
        .locked
    ).toBe(true);

    // Sunday 13:30 UTC -> OPEN (Sunday not in daysOfWeek)
    const sunInside = Date.UTC(2026, 10, 29, 13, 30, 0);
    expect(
      (await getSystemLockStatusForContext({ role: "coordinator", tenantId: "tenant-a" }, sunInside))
        .locked
    ).toBe(false);

    // Admin unlocks Saturday's active window early via unlockSystemLock("schedule:tenant-a")
    await unlockSystemLock(
      { userId: "admin-a", role: "admin", tenantId: "tenant-a" },
      "schedule:tenant-a",
      satInside
    );

    // Saturday 13:45 UTC -> now UNLOCKED because of the early-unlock override
    const satAfterOverride = Date.UTC(2026, 10, 28, 13, 45, 0);
    expect(
      (
        await getSystemLockStatusForContext(
          { role: "coordinator", tenantId: "tenant-a" },
          satAfterOverride
        )
      ).locked
    ).toBe(false);

    // Monday 13:30 UTC -> automatically locks again because the override expired at Saturday 14:30!
    const monInside = Date.UTC(2026, 10, 30, 13, 30, 0);
    expect(
      (await getSystemLockStatusForContext({ role: "coordinator", tenantId: "tenant-a" }, monInside))
        .locked
    ).toBe(true);

    // Non-admin cannot modify or skip the schedule
    await expect(
      skipCurrentScheduledLockWindow({ userId: "teller-1", role: "teller", tenantId: "tenant-a" })
    ).rejects.toThrow(/Company Admin/i);

    const fetched = await getTenantSystemLockSchedule("tenant-a");
    expect(fetched.schedule.enabled).toBe(true);
    expect(fetched.schedule.daysOfWeek).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
