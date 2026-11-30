import { describe, expect, it, vi } from "vitest";
import {
  deleteCachedAuthContext,
  getCachedAuthContext,
  invalidateAuthContextCache,
  resolveWithInFlightDedupe,
  setCachedAuthContext,
  type ResolvedUserContext
} from "./authContextCache.js";
import { getLoanInstallmentReservesByCustomer } from "./loanReserveService.js";

function makeContext(overrides: Partial<ResolvedUserContext> = {}): ResolvedUserContext {
  return {
    userId: "user-1",
    tenantId: "tenant-a",
    role: "company_admin",
    scopeType: "head_office",
    permissions: [],
    email: "admin@example.com",
    ...overrides
  };
}

describe("authContextCache", () => {
  it("caches resolved context, deduplicates concurrent lookups, and invalidates by user or tenant", async () => {
    invalidateAuthContextCache();
    const ctxA = makeContext({ userId: "u-a", tenantId: "t-1" });
    const ctxB = makeContext({ userId: "u-b", tenantId: "t-1" });
    const ctxC = makeContext({ userId: "u-c", tenantId: "t-2" });

    setCachedAuthContext("tok-a", ctxA);
    setCachedAuthContext("tok-b", ctxB);
    setCachedAuthContext("tok-c", ctxC);

    expect(getCachedAuthContext("tok-a")?.userId).toBe("u-a");
    expect(getCachedAuthContext("tok-b")?.userId).toBe("u-b");
    expect(getCachedAuthContext("tok-c")?.userId).toBe("u-c");

    // Per-user invalidation removes only that user
    invalidateAuthContextCache({ tenantId: "t-1", userId: "u-a" });
    expect(getCachedAuthContext("tok-a")).toBeUndefined();
    expect(getCachedAuthContext("tok-b")?.userId).toBe("u-b");
    expect(getCachedAuthContext("tok-c")?.userId).toBe("u-c");

    // Per-tenant invalidation removes remaining entries for that tenant only
    invalidateAuthContextCache({ tenantId: "t-1" });
    expect(getCachedAuthContext("tok-b")).toBeUndefined();
    expect(getCachedAuthContext("tok-c")?.userId).toBe("u-c");

    // Direct token deletion
    deleteCachedAuthContext("tok-c");
    expect(getCachedAuthContext("tok-c")).toBeUndefined();

    // Respects already-expired tokenExpMs
    setCachedAuthContext("tok-expired", ctxA, Date.now() - 1000);
    expect(getCachedAuthContext("tok-expired")).toBeUndefined();

    // In-flight deduplication collapses concurrent calls into 1 execution
    const loader = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return ctxA;
    });
    const [r1, r2, r3] = await Promise.all([
      resolveWithInFlightDedupe("tok-concurrent", loader),
      resolveWithInFlightDedupe("tok-concurrent", loader),
      resolveWithInFlightDedupe("tok-concurrent", loader)
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(r1?.userId).toBe("u-a");
    expect(r2?.userId).toBe("u-a");
    expect(r3?.userId).toBe("u-a");
  });
});

describe("getLoanInstallmentReservesByCustomer", () => {
  it("returns empty map when customer list is empty or bridge is inactive", async () => {
    const empty = await getLoanInstallmentReservesByCustomer("tenant-no-bridge", []);
    expect(empty.size).toBe(0);

    const inactive = await getLoanInstallmentReservesByCustomer("tenant-no-bridge", ["cust-1", "cust-2"]);
    expect(inactive.size).toBe(0);
  });
});
