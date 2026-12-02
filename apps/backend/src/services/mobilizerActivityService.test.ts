import { describe, expect, it, vi } from "vitest";

vi.mock("../config/supabaseClient.js", () => ({
  getSupabaseAdminClient: () => null
}));

import { saveAuthUser, upsertTenantInStore } from "./authStore.js";
import { createBranch } from "./branchService.js";
import {
  addCollectionBatchLine,
  submitCollectionBatchForApproval
} from "./collectionBatchService.js";
import { approveCustomerRegistration, submitCustomerRegistration } from "./customerService.js";
import {
  getMobilizerActivityReport,
  hasRapidBurstOnDay,
  resolveActivityPeriod
} from "./mobilizerActivityService.js";
import { upsertMemoryTransaction } from "./transactionService.js";

describe("mobilizerActivityService", () => {
  it("resolves day, week (Mon-Sun), month, year, and custom date periods accurately", () => {
    const day = resolveActivityPeriod({ period: "day", date: "2026-12-02" });
    expect(day.mode).toBe("day");
    expect(day.from).toBe("2026-12-02");
    expect(day.to).toBe("2026-12-02");

    // 2026-12-02 is Wednesday -> Mon 2026-11-30 to Sun 2026-12-06
    const week = resolveActivityPeriod({ period: "week", date: "2026-12-02" });
    expect(week.mode).toBe("week");
    expect(week.from).toBe("2026-11-30");
    expect(week.to).toBe("2026-12-06");

    const month = resolveActivityPeriod({ period: "month", date: "2026-02-15" });
    expect(month.mode).toBe("month");
    expect(month.from).toBe("2026-02-01");
    expect(month.to).toBe("2026-02-28");

    const year = resolveActivityPeriod({ period: "year", date: "2026-08-10" });
    expect(year.mode).toBe("year");
    expect(year.from).toBe("2026-01-01");
    expect(year.to).toBe("2026-12-31");

    const custom = resolveActivityPeriod({
      period: "custom",
      from: "2026-11-15",
      to: "2026-11-01"
    });
    expect(custom.from).toBe("2026-11-01");
    expect(custom.to).toBe("2026-11-15");
  });

  it("flags rapid end-of-day burst logging (notebook-dump warning) when >=5 collections cluster within 15 minutes", () => {
    const base = Date.parse("2026-12-02T16:40:00.000Z");
    const burstTimestamps = [
      base,
      base + 60_000,
      base + 120_000,
      base + 180_000,
      base + 240_000,
      base + 300_000
    ];
    expect(hasRapidBurstOnDay(burstTimestamps)).toBe(true);

    // Spread across the day (normal field collections) -> should not flag
    const spreadTimestamps = [
      Date.parse("2026-12-02T08:15:00.000Z"),
      Date.parse("2026-12-02T09:40:00.000Z"),
      Date.parse("2026-12-02T11:05:00.000Z"),
      Date.parse("2026-12-02T13:20:00.000Z"),
      Date.parse("2026-12-02T15:10:00.000Z"),
      Date.parse("2026-12-02T16:30:00.000Z")
    ];
    expect(hasRapidBurstOnDay(spreadTimestamps)).toBe(false);
  });

  it("tracks collections, new accounts, withdrawals on created accounts, net mobilization, and branch scoping", async () => {
    const tenantId = `tenant-mob-act-${Date.now()}`;
    upsertTenantInStore({
      id: tenantId,
      name: "Activity Test Susu",
      subscriptionStatus: "active",
      createdAt: new Date().toISOString()
    });

    const branchA = await createBranch(tenantId, {
      name: "Central Branch",
      code: "CEN"
    });
    const branchB = await createBranch(tenantId, {
      name: "Market Branch",
      code: "MKT"
    });

    const agentA = {
      id: `agent-a-${Date.now()}`,
      tenantId,
      email: "kofi@test.gh",
      fullName: "Kofi Mobilizer",
      passwordHash: "hash",
      role: "field_agent" as const,
      status: "active" as const,
      scopeType: "branch" as const,
      branchId: branchA.id
    };
    const agentB = {
      id: `agent-b-${Date.now()}`,
      tenantId,
      email: "ama@test.gh",
      fullName: "Ama Mobilizer",
      passwordHash: "hash",
      role: "field_agent" as const,
      status: "active" as const,
      scopeType: "branch" as const,
      branchId: branchB.id
    };
    saveAuthUser(agentA);
    saveAuthUser(agentB);

    const today = new Date().toISOString().slice(0, 10);

    // Agent A submits a new Susu customer registration with GHS 100 initial deposit and admin approves it
    const fakePhoto = "data:image/png;base64,iVBORw0KGgo=";
    const custA = await submitCustomerRegistration(tenantId, agentA.id, branchA.id, {
      homeBranchId: branchA.id,
      fullName: "Kwame Mensah",
      phone: "0244000111",
      dateOfBirth: "1990-05-15",
      gender: "male",
      location: "Accra Central Market",
      houseNumber: "GA-123-4567",
      occupation: "Trader",
      nationality: "Ghanaian",
      dailyContributionAmount: 50,
      initialDepositAmount: 100,
      accountType: "susu",
      idCardType: "ghana_card",
      idCardNumber: "GHA-123456789-0",
      photoUrl: fakePhoto,
      idCardPhotoUrl: fakePhoto,
      nextOfKin: {
        fullName: "Abena Mensah",
        phone: "0244999111",
        location: "Accra Central",
        houseNumber: "GA-123-4567"
      },
      assignedFieldAgentId: agentA.id
    });
    await approveCustomerRegistration(tenantId, custA.id, "admin-1", {
      assignedFieldAgentId: agentA.id
    });

    // Agent B submits a pending customer in Branch B
    await submitCustomerRegistration(tenantId, agentB.id, branchB.id, {
      homeBranchId: branchB.id,
      fullName: "Akua Boateng",
      phone: "0244000222",
      dateOfBirth: "1992-08-20",
      gender: "female",
      location: "Makola Market",
      houseNumber: "GA-765-4321",
      occupation: "Shopkeeper",
      nationality: "Ghanaian",
      dailyContributionAmount: 30,
      accountType: "susu",
      idCardType: "ghana_card",
      idCardNumber: "GHA-987654321-0",
      photoUrl: fakePhoto,
      idCardPhotoUrl: fakePhoto,
      nextOfKin: {
        fullName: "Kwadwo Boateng",
        phone: "0244888222",
        location: "Makola",
        houseNumber: "GA-765-4321"
      },
      assignedFieldAgentId: agentB.id
    });

    // Agent A records a field collection and submits batch
    const agentACtx = {
      tenantId,
      userId: agentA.id,
      role: "field_agent" as const,
      scopeType: "branch" as const,
      branchId: branchA.id
    };
    await addCollectionBatchLine(agentACtx, {
      customerId: custA.id,
      transactionBranchId: branchA.id,
      amount: 250,
      notes: "Morning market visit"
    });
    await submitCollectionBatchForApproval(agentACtx, { businessDate: today });

    // Record a withdrawal on Agent A's created customer
    upsertMemoryTransaction(tenantId, {
      id: `tx-wd-${Date.now()}`,
      tenantId,
      transactionBranchId: branchA.id,
      homeBranchId: branchA.id,
      customerId: custA.id,
      recordedByUserId: "admin-1",
      fieldAgentId: agentA.id,
      executionStatus: "completed",
      type: "withdrawal",
      amount: 80,
      notes: "Customer requested cash withdrawal",
      createdAt: new Date().toISOString()
    });

    // Head-office admin report for today
    const hqReport = await getMobilizerActivityReport(
      tenantId,
      { userId: "admin-1", role: "admin", scopeType: "head_office" },
      { period: "day", date: today }
    );

    expect(hqReport.mobilizers).toHaveLength(2);
    expect(hqReport.kpis.totalCollected).toBe(250);
    expect(hqReport.kpis.collectionCount).toBe(1);
    expect(hqReport.kpis.newAccountsCreated).toBe(2);
    expect(hqReport.kpis.newAccountsActive).toBe(1);
    expect(hqReport.kpis.newAccountsPending).toBe(1);
    expect(hqReport.kpis.withdrawalsOnCreatedAccountsTotal).toBe(80);
    expect(hqReport.kpis.withdrawalsOnCreatedAccountsCount).toBe(1);
    // Net mobilization = 250 collected + 0 initial deposit (susu) - 80 withdrawal = 170
    expect(hqReport.kpis.netMobilization).toBe(170);

    const rowA = hqReport.mobilizers.find((m) => m.agentId === agentA.id)!;
    expect(rowA.totalCollected).toBe(250);
    expect(rowA.newAccountsCreated).toBe(1);
    expect(rowA.approvalRatePct).toBe(100);
    expect(rowA.withdrawalsOnCreatedAccountsTotal).toBe(80);
    expect(rowA.collectionCoveragePct).toBe(100);
    expect(rowA.netMobilization).toBe(170);

    // Timeline should contain collection, batch_submitted, account_created, and created_account_withdrawal
    const types = new Set(hqReport.activities.map((a) => a.type));
    expect(types.has("collection")).toBe(true);
    expect(types.has("batch_submitted")).toBe(true);
    expect(types.has("account_created")).toBe(true);
    expect(types.has("created_account_withdrawal")).toBe(true);

    // Branch-scoped coordinator in Branch A only sees Agent A (even if trying to query Branch B)
    const branchReport = await getMobilizerActivityReport(
      tenantId,
      {
        userId: "coord-a",
        role: "coordinator",
        scopeType: "branch",
        branchId: branchA.id
      },
      { period: "day", date: today, branchId: branchB.id }
    );
    expect(branchReport.mobilizers).toHaveLength(1);
    expect(branchReport.mobilizers[0].agentId).toBe(agentA.id);
  });
});
