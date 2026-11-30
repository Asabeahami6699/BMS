import { beforeEach, describe, expect, it } from "vitest";
import {
  buildOwnerCapitalVoidAlertMessage,
  buildOwnerCommissionTransferAlertMessage,
  buildOwnerCommissionTransferReversedAlertMessage,
  buildOwnerDrawingAlertMessage,
  buildOwnerEodVaultSavedAlertMessage,
  filterSiteManualArticles,
  parseApprovalWorkflow
} from "@bms/shared";
import { saveAuthUser, upsertTenantInStore } from "./authStore.js";
import { normalizeIpAddress } from "../middleware/auditLog.js";
import { updateApprovalWorkflow } from "./approvalWorkflowService.js";
import {
  clearMemoryMobilizerAudits,
  getMobilizerFieldAuditSummary,
  recordMobilizerFieldAudit
} from "./mobilizerFieldAuditService.js";
import {
  cacheOwnerAlertPhone,
  getCompanyProfile,
  getTenantOwnerAlertTarget,
  updateCompanyProfile
} from "./tenantProfileService.js";

describe("Owner security SMS alerts & Super-Admin-only ownerAlertPhone", () => {
  it("formats clear SMS alerts for owner drawings, capital voids, EOD vault saves, and commission transfers", () => {
    const drawing = buildOwnerDrawingAlertMessage({
      brand: "Evans Susu",
      branchName: "Main Branch",
      businessDate: "2026-11-29",
      amount: 2500,
      actorName: "Evans Botwe",
      source: "Owner drawing",
      reference: "DRAW-01"
    });
    expect(drawing).toContain("OWNER DRAWING ALERT");
    expect(drawing).toContain("GHS 2,500.00");
    expect(drawing).toContain("Main Branch");
    expect(drawing).toContain("DRAW-01");

    const voidMsg = buildOwnerCapitalVoidAlertMessage({
      brand: "Evans Susu",
      branchName: "Main Branch",
      businessDate: "2026-11-29",
      entryType: "injection",
      amount: 1000,
      actorName: "Evans Botwe",
      reason: "Duplicate entry"
    });
    expect(voidMsg).toContain("CAPITAL VOID ALERT");
    expect(voidMsg).toContain("GHS 1,000.00");
    expect(voidMsg).toContain("Duplicate entry");

    const eodShortage = buildOwnerEodVaultSavedAlertMessage({
      brand: "Evans Susu",
      branchName: "Main Branch",
      businessDate: "2026-11-29",
      expectedClosingVault: 18450,
      closingVaultCounted: 18000,
      vaultCountVariance: -450,
      actorName: "Evans Botwe"
    });
    expect(eodShortage).toContain("EOD VAULT SAVED");
    expect(eodShortage).toContain("Expected GHS 18,450.00");
    expect(eodShortage).toContain("Counted GHS 18,000.00");
    expect(eodShortage).toContain("SHORTAGE -GHS 450.00");

    const transfer = buildOwnerCommissionTransferAlertMessage({
      brand: "Evans Susu",
      branchName: "Main Branch",
      businessDate: "2026-11-29",
      amount: 1200,
      remainingIncomeBalance: 350,
      actorName: "Evans Botwe",
      reference: "INC-CAP-1"
    });
    expect(transfer).toContain("COMMISSION TRANSFER");
    expect(transfer).toContain("GHS 1,200.00");
    expect(transfer).toContain("Remaining income: GHS 350.00");

    const reversed = buildOwnerCommissionTransferReversedAlertMessage({
      brand: "Evans Susu",
      branchName: "Main Branch",
      businessDate: "2026-11-29",
      amount: 1200,
      actorName: "Evans Botwe",
      reason: "Wrong branch"
    });
    expect(reversed).toContain("COMMISSION TRANSFER REVERSED");
    expect(reversed).toContain("Wrong branch");
  });

  it("locks ownerAlertPhone to Super Admin so tenant admins cannot modify or clear it", async () => {
    const tenantId = "tenant-owner-phone-lock";
    upsertTenantInStore({
      id: tenantId,
      name: "Locked Owner Co",
      subscriptionStatus: "active",
      subscribedModules: ["susu_management"],
      subscribedAddons: [],
      createdAt: new Date().toISOString()
    });
    cacheOwnerAlertPhone(tenantId, "Locked Owner Co", "0241112222");

    // Tenant admin tries to overwrite or clear ownerAlertPhone without allowOwnerAlertPhone
    await updateCompanyProfile(tenantId, {
      name: "Locked Owner Co",
      phone: "0559998888",
      ownerAlertPhone: "0559998888"
    });
    const afterTenantEdit = await getCompanyProfile(tenantId);
    expect(afterTenantEdit.phone).toBe("0559998888");
    expect(afterTenantEdit.ownerAlertPhone).toBe("0241112222");

    const target = await getTenantOwnerAlertTarget(tenantId);
    expect(target.phone).toBe("0241112222");
    expect(target.source).toBe("owner_alert_phone");

    // Super Admin CAN update ownerAlertPhone
    await updateCompanyProfile(
      tenantId,
      {
        name: "Locked Owner Co",
        ownerAlertPhone: "0203334444"
      },
      { allowOwnerAlertPhone: true }
    );
    const afterSuperAdminEdit = await getCompanyProfile(tenantId);
    expect(afterSuperAdminEdit.ownerAlertPhone).toBe("0203334444");
  });
});

describe("Coordinator mobilizer field audit cadence & tracking", () => {
  const tenantId = "tenant-mobilizer-audit-test";
  const branchA = "00000000-0000-0000-0000-0000000000a1";

  beforeEach(async () => {
    clearMemoryMobilizerAudits(tenantId);
    upsertTenantInStore({
      id: tenantId,
      name: "Audit Prompt Co",
      subscriptionStatus: "active",
      subscribedModules: ["susu_management"],
      subscribedAddons: [],
      createdAt: new Date().toISOString()
    });
    saveAuthUser({
      id: "coord-1",
      tenantId,
      email: "coord@test.local",
      fullName: "Kofi Coordinator",
      role: "coordinator",
      scopeType: "branch",
      branchId: branchA,
      passwordHash: "hash",
      status: "active",
      createdBy: "admin"
    });
    saveAuthUser({
      id: "agent-1",
      tenantId,
      email: "ama@test.local",
      fullName: "Ama Mobilizer",
      role: "field_agent",
      scopeType: "branch",
      branchId: branchA,
      passwordHash: "hash",
      status: "active",
      createdBy: "admin"
    });
    saveAuthUser({
      id: "agent-2",
      tenantId,
      email: "yaw@test.local",
      fullName: "Yaw Mobilizer",
      role: "field_agent",
      scopeType: "branch",
      branchId: branchA,
      passwordHash: "hash",
      status: "active",
      createdBy: "admin"
    });
    await updateApprovalWorkflow(tenantId, {
      ...parseApprovalWorkflow(null),
      mobilizerAuditCadence: "weekly"
    });
  });

  it("flags unaudited mobilizers as overdue and keeps unaudited ones overdue after logging one", async () => {
    const ctx = {
      userId: "coord-1",
      role: "coordinator",
      scopeType: "branch" as const,
      branchId: branchA
    };

    const initial = await getMobilizerFieldAuditSummary(tenantId, ctx);
    expect(initial.cadence).toBe("weekly");
    expect(initial.cadenceDays).toBe(7);
    expect(initial.totalMobilizers).toBe(2);
    expect(initial.overdueCount).toBe(2);
    expect(initial.upToDateCount).toBe(0);

    const { record, summary } = await recordMobilizerFieldAudit(tenantId, ctx, {
      agentUserId: "agent-1",
      customersVerified: 14,
      passbooksChecked: 14,
      discrepancyFound: false,
      notes: "Verified all passbooks on Market route"
    });

    expect(record.agentUserId).toBe("agent-1");
    expect(summary.overdueCount).toBe(1);
    expect(summary.upToDateCount).toBe(1);
    expect(summary.mobilizers[0]?.agentUserId).toBe("agent-2");
    expect(summary.mobilizers[0]?.status).toBe("overdue");
    expect(summary.mobilizers[1]?.agentUserId).toBe("agent-1");
    expect(summary.mobilizers[1]?.status).toBe("up_to_date");

    // Switching to monthly cadence updates cadenceDays to 30
    await updateApprovalWorkflow(tenantId, {
      ...parseApprovalWorkflow(null),
      mobilizerAuditCadence: "monthly"
    });
    const monthly = await getMobilizerFieldAuditSummary(tenantId, ctx);
    expect(monthly.cadence).toBe("monthly");
    expect(monthly.cadenceDays).toBe(30);
  });
});

describe("Role-scoped Site Manual filtering", () => {
  const allModules = ["susu_management", "banking", "loans_credit"] as const;

  it("hides admin settings and finance setup guides from coordinators", () => {
    const coordArticles = filterSiteManualArticles({
      modules: [...allModules],
      bridgeActive: true,
      role: "coordinator"
    });
    const ids = new Set(coordArticles.map((a) => a.id));

    // Coordinators DO see operational & mobilizer audit guides
    expect(ids.has("gs-login")).toBe(true);
    expect(ids.has("susu-mobilizer-field-audits")).toBe(true);
    expect(ids.has("susu-callover-batches")).toBe(true);
    expect(ids.has("susu-routes-team")).toBe(true);

    // Coordinators CANNOT see admin-only settings or vault/capital/payroll guides
    expect(ids.has("settings-system-lock")).toBe(false);
    expect(ids.has("settings-approval-workflows")).toBe(false);
    expect(ids.has("settings-sms")).toBe(false);
    expect(ids.has("settings-form-setup")).toBe(false);
    expect(ids.has("settings-owner-security-alerts")).toBe(false);
    expect(ids.has("settings-audit-export")).toBe(false);
    expect(ids.has("susu-closing-balances")).toBe(false);
  });

  it("restricts field agents, tellers, accountants, and custom HR roles to their own guides", () => {
    const agentIds = new Set(
      filterSiteManualArticles({
        modules: [...allModules],
        bridgeActive: true,
        role: "field_agent"
      }).map((a) => a.id)
    );
    expect([...agentIds].sort()).toEqual(["agent-collect", "gs-login"]);

    const tellerIds = new Set(
      filterSiteManualArticles({
        modules: [...allModules],
        bridgeActive: true,
        role: "teller"
      }).map((a) => a.id)
    );
    expect(tellerIds.has("banking-teller")).toBe(true);
    expect(tellerIds.has("susu-collect")).toBe(true);
    expect(tellerIds.has("susu-withdraw")).toBe(true);
    expect(tellerIds.has("agent-collect")).toBe(false);
    expect(tellerIds.has("settings-system-lock")).toBe(false);
    expect(tellerIds.has("susu-closing-balances")).toBe(false);

    const accountantIds = new Set(
      filterSiteManualArticles({
        modules: [...allModules],
        bridgeActive: true,
        role: "accountant"
      }).map((a) => a.id)
    );
    expect(accountantIds.has("susu-closing-balances")).toBe(true);
    expect(accountantIds.has("susu-income")).toBe(true);
    expect(accountantIds.has("settings-audit-export")).toBe(true);
    expect(accountantIds.has("settings-system-lock")).toBe(false);
    expect(accountantIds.has("settings-approval-workflows")).toBe(false);

    const hrIds = new Set(
      filterSiteManualArticles({
        modules: [...allModules],
        bridgeActive: true,
        role: "hr_manager",
        permissions: ["payroll.read", "payroll.run", "users.read", "users.update"]
      }).map((a) => a.id)
    );
    expect(hrIds.has("gs-login")).toBe(true);
    expect(hrIds.has("hr-staff-payroll")).toBe(true);
    expect(hrIds.has("susu-agent-commissions-payroll")).toBe(true);
    expect(hrIds.has("settings-system-lock")).toBe(false);
    expect(hrIds.has("banking-teller")).toBe(false);
    expect(hrIds.has("susu-closing-balances")).toBe(false);

    const adminIds = new Set(
      filterSiteManualArticles({
        modules: [...allModules],
        bridgeActive: true,
        role: "admin"
      }).map((a) => a.id)
    );
    expect(adminIds.has("settings-system-lock")).toBe(true);
    expect(adminIds.has("settings-owner-security-alerts")).toBe(true);
    expect(adminIds.has("susu-mobilizer-field-audits")).toBe(true);
  });

  it("normalizes forwarded and IPv4-mapped IPv6 client IP addresses cleanly", () => {
    expect(normalizeIpAddress("::1")).toBe("127.0.0.1");
    expect(normalizeIpAddress("::ffff:102.176.44.12")).toBe("102.176.44.12");
    expect(normalizeIpAddress("154.160.21.99, 10.0.0.1")).toBe("154.160.21.99");
    expect(normalizeIpAddress("203.0.113.5:51234")).toBe("203.0.113.5");
  });
});
