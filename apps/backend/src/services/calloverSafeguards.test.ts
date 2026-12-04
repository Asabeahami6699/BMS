import request from "supertest";
import { describe, expect, it, vi } from "vitest";

vi.mock("../config/supabaseClient.js", () => ({
  getSupabaseAdminClient: () => null
}));

import { createApp } from "../app.js";
import {
  getCustomerById,
  normalizeGhanaCardForMatch,
  normalizePhoneForMatch
} from "./customerService.js";
import { computeCustomerBalance } from "./ledgerService.js";
import { listTransactions } from "./transactionService.js";
import { listAuditLogs } from "./auditService.js";

const app = createApp();
const BRANCH_ID = "branch-a";
const FAKE_ID_PHOTO = "data:image/png;base64,iVBORw0KGgo=";

function agentHeaders(tenantId: string, agentId = "agent-sg-1") {
  return {
    "x-user-id": agentId,
    "x-tenant-id": tenantId,
    "x-role": "field_agent",
    "x-scope-type": "branch",
    "x-branch-id": BRANCH_ID
  };
}

function coordinatorHeaders(tenantId: string) {
  return {
    "x-user-id": "coord-sg-1",
    "x-tenant-id": tenantId,
    "x-role": "coordinator",
    "x-scope-type": "head_office"
  };
}

function adminHeaders(tenantId: string) {
  return {
    "x-user-id": "admin-sg-1",
    "x-tenant-id": tenantId,
    "x-role": "admin",
    "x-scope-type": "head_office"
  };
}

describe("call-over & duplicate safeguards (Option B custody, cross-account dupes, admin reversal)", () => {
  it("normalizes Ghana Card and phone formats accurately for cross-account matching", () => {
    expect(normalizeGhanaCardForMatch("GHA-720242421-0")).toBe("7202424210");
    expect(normalizeGhanaCardForMatch("720242421-0")).toBe("7202424210");
    expect(normalizeGhanaCardForMatch(" gha 720242421 0 ")).toBe("7202424210");
    expect(normalizePhoneForMatch("0593496855")).toBe("593496855");
    expect(normalizePhoneForMatch("+233 59-349-6855")).toBe("593496855");
  });

  it("Option B: adds mobilizer-held Savings initial deposit to expectedCashHandover and catches shortage", async () => {
    const tenantId = `tenant-optb-${Date.now()}`;

    // 1. Register Savings customer with GHS 100 initial deposit (like Regina Samba)
    const regSav = await request(app)
      .post("/api/v1/customers/registrations")
      .set(agentHeaders(tenantId))
      .send({
        fullName: "Regina Samba",
        phone: "0551112233",
        location: "Accra",
        houseNumber: "5",
        dateOfBirth: "1992-05-05",
        occupation: "Trader",
        accountType: "savings",
        idCardNumber: "GHA-111222333-4",
        idCardPhotoUrl: FAKE_ID_PHOTO,
        initialDepositAmount: 100,
        nextOfKin: { fullName: "Kin", phone: "0244000011", location: "Accra", houseNumber: "5" },
        dailyContributionAmount: 0
      });
    expect(regSav.status, JSON.stringify(regSav.body)).toBe(201);

    // Approve choosing cash still with mobilizer ("field_agent")
    const approveSav = await request(app)
      .patch(`/api/v1/customers/${regSav.body.id}/approve`)
      .set(coordinatorHeaders(tenantId))
      .send({ initialDepositCashHolder: "field_agent" });
    expect(approveSav.status, JSON.stringify(approveSav.body)).toBe(200);
    expect(approveSav.body.initialDepositCashHolder).toBe("field_agent");

    // 2. Register a Susu customer and collect GHS 200 in today's batch
    const regSusu = await request(app)
      .post("/api/v1/customers/registrations")
      .set(agentHeaders(tenantId))
      .send({
        fullName: "Kofi Mensah",
        phone: "0559998877",
        location: "Accra",
        houseNumber: "8",
        dateOfBirth: "1990-01-01",
        occupation: "Driver",
        accountType: "susu",
        idCardNumber: "GHA-999888777-1",
        idCardPhotoUrl: FAKE_ID_PHOTO,
        nextOfKin: { fullName: "Kin", phone: "0244000022", location: "Accra", houseNumber: "8" },
        dailyContributionAmount: 200
      });
    expect(regSusu.status).toBe(201);
    await request(app)
      .patch(`/api/v1/customers/${regSusu.body.id}/approve`)
      .set(coordinatorHeaders(tenantId));

    // Agent app should see Regina's GHS 100 initial deposit in sameDayCreditsByCustomer
    const todayBefore = await request(app)
      .get("/api/v1/field-agents/me/collections/today")
      .set(agentHeaders(tenantId));
    expect(todayBefore.status).toBe(200);
    expect(todayBefore.body.sameDayCreditsByCustomer?.[regSav.body.id]?.totalAmount).toBe(100);
    expect(todayBefore.body.sameDayCreditsByCustomer?.[regSav.body.id]?.entries?.[0]?.source).toBe(
      "initial_deposit"
    );

    // Agent collects GHS 200 from Kofi and submits batch
    const lineRes = await request(app)
      .post("/api/v1/field-agents/me/collection-batches/lines")
      .set(agentHeaders(tenantId))
      .send({ customerId: regSusu.body.id, amount: 200, transactionBranchId: BRANCH_ID });
    expect(lineRes.status).toBe(201);

    const submitRes = await request(app)
      .post("/api/v1/field-agents/me/collection-batches/submit-for-approval")
      .set(agentHeaders(tenantId))
      .send({
        lines: [
          {
            customerId: regSusu.body.id,
            customerName: "Kofi Mensah",
            documentAmount: 200,
            appAmount: 200,
            varianceType: "match"
          }
        ],
        summary: { totalDocument: 200, totalApp: 200, totalVariance: 0, unresolvedCount: 0 }
      });
    expect(submitRes.status, JSON.stringify(submitRes.body)).toBe(201);

    // Pending call-over batch must show Batch 200 + Initial Deposit 100 = 300 expected!
    const pendingRes = await request(app)
      .get("/api/v1/collection-batches/pending")
      .set(coordinatorHeaders(tenantId));
    expect(pendingRes.status).toBe(200);
    const pending = pendingRes.body[0];
    expect(pending.totalAmount).toBe(200);
    expect(pending.initialDepositHandover?.expectedTotal).toBe(100);
    expect(pending.expectedCashHandover).toBe(300);

    // If mobilizer only brings GHS 250 (looks like +50 overage against 200 batch, actually -50 shortage against 300 expected!)
    const postRes = await request(app)
      .post(`/api/v1/collection-batches/${pending.id}/post`)
      .set(coordinatorHeaders(tenantId))
      .send({ cashReceivedAmount: 250 });
    expect(postRes.status, JSON.stringify(postRes.body)).toBe(200);
    expect(postRes.body.cashVarianceStatus).toBe("shortage");
    expect(postRes.body.cashVariance).toBe(-50);

    // Regina's initial deposit should now be marked settled by this batch
    const updatedRegina = await getCustomerById(tenantId, regSav.body.id);
    expect(updatedRegina?.initialDepositSettledBatchId).toBe(pending.id);
  });

  it("warns on recent duplicate customer registration and catches cross-account phone duplicates (not Ghana Card) with mandatory written reason", async () => {
    const tenantId = `tenant-xdup-${Date.now()}`;

    // 1. Register David as Savings with GHS 4,000 initial deposit and ID "720242421-0"
    const reg1 = await request(app)
      .post("/api/v1/customers/registrations")
      .set(agentHeaders(tenantId))
      .send({
        fullName: "David Pelempelem",
        phone: "0593496855",
        location: "Accra",
        houseNumber: "1",
        dateOfBirth: "1988-03-03",
        occupation: "Merchant",
        accountType: "savings",
        idCardNumber: "720242421-0",
        idCardPhotoUrl: FAKE_ID_PHOTO,
        initialDepositAmount: 4000,
        nextOfKin: { fullName: "Kin", phone: "0244000033", location: "Accra", houseNumber: "1" },
        dailyContributionAmount: 0
      });
    expect(reg1.status).toBe(201);
    await request(app)
      .patch(`/api/v1/customers/${reg1.body.id}/approve`)
      .set(coordinatorHeaders(tenantId))
      .send({ initialDepositCashHolder: "office" });

    // 2. Attempting to register David again within 60 mins with GHA-720242421-0 returns 409 RECENT_DUPLICATE_CUSTOMER
    const dupAttempt = await request(app)
      .post("/api/v1/customers/registrations")
      .set(agentHeaders(tenantId))
      .send({
        fullName: "David Pelempelem",
        phone: "0593496855",
        location: "Accra",
        houseNumber: "1",
        dateOfBirth: "1988-03-03",
        occupation: "Merchant",
        accountType: "susu",
        idCardNumber: "GHA-720242421-0",
        idCardPhotoUrl: FAKE_ID_PHOTO,
        nextOfKin: { fullName: "Kin", phone: "0244000033", location: "Accra", houseNumber: "1" },
        dailyContributionAmount: 100
      });
    expect(dupAttempt.status).toBe(409);
    expect(dupAttempt.body.code).toBe("RECENT_DUPLICATE_CUSTOMER");
    expect(dupAttempt.body.matches).toHaveLength(1);

    // 3. Confirming allowDuplicateConfirm creates the 2nd account
    const reg2 = await request(app)
      .post("/api/v1/customers/registrations")
      .set(agentHeaders(tenantId))
      .send({
        fullName: "David Pelempelem",
        phone: "0593496855",
        location: "Accra",
        houseNumber: "1",
        dateOfBirth: "1988-03-03",
        occupation: "Merchant",
        accountType: "susu",
        idCardNumber: "GHA-720242421-0",
        idCardPhotoUrl: FAKE_ID_PHOTO,
        nextOfKin: { fullName: "Kin", phone: "0244000033", location: "Accra", houseNumber: "1" },
        dailyContributionAmount: 100,
        allowDuplicateConfirm: true
      });
    expect(reg2.status).toBe(201);
    await request(app)
      .patch(`/api/v1/customers/${reg2.body.id}/approve`)
      .set(coordinatorHeaders(tenantId));

    // Agent enters GHS 4,000 on David's Susu account (cross-account duplicate!)
    await request(app)
      .post("/api/v1/field-agents/me/collection-batches/lines")
      .set(agentHeaders(tenantId))
      .send({ customerId: reg2.body.id, amount: 4000, transactionBranchId: BRANCH_ID });
    const subDupRes = await request(app)
      .post("/api/v1/field-agents/me/collection-batches/submit-for-approval")
      .set(agentHeaders(tenantId))
      .send({
        lines: [
          {
            customerId: reg2.body.id,
            customerName: "David Pelempelem",
            documentAmount: 4000,
            appAmount: 4000,
            varianceType: "match"
          }
        ],
        summary: { totalDocument: 4000, totalApp: 4000, totalVariance: 0, unresolvedCount: 0 }
      });
    expect(subDupRes.status, JSON.stringify(subDupRes.body)).toBe(201);

    const pendingRes = await request(app)
      .get("/api/v1/collection-batches/pending")
      .set(coordinatorHeaders(tenantId));
    expect(pendingRes.status).toBe(200);
    const batch = pendingRes.body[0];
    expect(batch.hasSameDayDuplicates).toBe(true);
    expect(batch.sameDayDuplicates).toHaveLength(1);
    expect(batch.sameDayDuplicates[0].matchType).toBe("same_phone");
    expect(batch.sameDayDuplicates[0].exactAmountMatch).toBe(true);
    expect(batch.sameDayDuplicates[0].requiresWrittenReason).toBe(true);

    // Tick-box alone without written reason MUST be rejected!
    const failPost = await request(app)
      .post(`/api/v1/collection-batches/${batch.id}/post`)
      .set(coordinatorHeaders(tenantId))
      .send({ cashReceivedAmount: 4000, confirmDuplicatesReviewed: true });
    expect(failPost.status).toBe(400);
    expect(String(failPost.body.error)).toMatch(/written explanation/i);

    // Providing explicit written reason succeeds
    const okPost = await request(app)
      .post(`/api/v1/collection-batches/${batch.id}/post`)
      .set(coordinatorHeaders(tenantId))
      .send({
        cashReceivedAmount: 4000,
        confirmDuplicatesReviewed: true,
        duplicateReviewReason: "Verified customer paid a second GHS 4,000 cash for Susu"
      });
    expect(okPost.status, JSON.stringify(okPost.body)).toBe(200);
  });

  it("allows Admin (only) to reverse a same-day Savings initial deposit with mandatory audit reason", async () => {
    const tenantId = `tenant-rev-init-${Date.now()}`;

    const reg = await request(app)
      .post("/api/v1/customers/registrations")
      .set(agentHeaders(tenantId))
      .send({
        fullName: "Wrong Account Type Customer",
        phone: "0541234567",
        location: "Accra",
        houseNumber: "9",
        dateOfBirth: "1991-09-09",
        occupation: "Tailor",
        accountType: "savings",
        idCardNumber: "GHA-555444333-2",
        idCardPhotoUrl: FAKE_ID_PHOTO,
        initialDepositAmount: 150,
        nextOfKin: { fullName: "Kin", phone: "0244000044", location: "Accra", houseNumber: "9" },
        dailyContributionAmount: 0
      });
    expect(reg.status).toBe(201);
    await request(app)
      .patch(`/api/v1/customers/${reg.body.id}/approve`)
      .set(coordinatorHeaders(tenantId))
      .send({ initialDepositCashHolder: "field_agent" });

    expect(await computeCustomerBalance(tenantId, reg.body.id)).toBe(150);
    const txs = await listTransactions(tenantId, reg.body.id);
    const initialTx = txs.find(
      (t) => t.type === "deposit" && t.notes?.toLowerCase().startsWith("savings initial deposit")
    );
    expect(initialTx).toBeDefined();

    // Coordinator cannot reverse Savings initial deposit
    const coordRev = await request(app)
      .post(`/api/v1/transactions/${initialTx!.id}/reverse`)
      .set({ ...coordinatorHeaders(tenantId), "idempotency-key": `rev-coord-${Date.now()}` })
      .send({ reason: "Wrong account type registered" });
    expect(coordRev.status).toBe(403);

    // Admin can reverse same-day Savings initial deposit
    const adminRev = await request(app)
      .post(`/api/v1/transactions/${initialTx!.id}/reverse`)
      .set({ ...adminHeaders(tenantId), "idempotency-key": `rev-admin-${Date.now()}` })
      .send({ reason: "Mobilizer opened Savings instead of Susu account" });
    expect(adminRev.status, JSON.stringify(adminRev.body)).toBe(201);
    expect(adminRev.body.status).toBe("reversed");
    expect(await computeCustomerBalance(tenantId, reg.body.id)).toBe(0);

    const updatedCustomer = await getCustomerById(tenantId, reg.body.id);
    expect(updatedCustomer?.lockedBalance).toBe(0);
    expect(updatedCustomer?.initialDepositCreditedAt).toBeUndefined();
  });

  it("keeps lineCount accurate on removeCollectionBatchLine and records error reasons in audit logs on failed post", async () => {
    const tenantId = `tenant-sg-audit-${Date.now()}`;

    const mkCustomer = async (name: string, phone: string) => {
      const reg = await request(app)
        .post("/api/v1/customers/registrations")
        .set(agentHeaders(tenantId))
        .send({
          fullName: name,
          phone,
          location: "Accra",
          houseNumber: "1",
          dateOfBirth: "1990-01-01",
          occupation: "Trader",
          accountType: "susu",
          idCardNumber: `GHA-${phone.slice(-9)}-1`,
          idCardPhotoUrl: FAKE_ID_PHOTO,
          nextOfKin: { fullName: "Kin", phone: "0244000099", location: "Accra", houseNumber: "1" },
          dailyContributionAmount: 20
        });
      expect(reg.status).toBe(201);
      await request(app)
        .patch(`/api/v1/customers/${reg.body.id}/approve`)
        .set(coordinatorHeaders(tenantId));
      return reg.body.id as string;
    };

    const c1 = await mkCustomer("Akosua One", "0241111101");
    const c2 = await mkCustomer("Kwame Two", "0241111102");

    await request(app)
      .post("/api/v1/field-agents/me/collection-batches/lines")
      .set(agentHeaders(tenantId))
      .send({ customerId: c1, amount: 20, transactionBranchId: BRANCH_ID });
    await request(app)
      .post("/api/v1/field-agents/me/collection-batches/lines")
      .set(agentHeaders(tenantId))
      .send({ customerId: c2, amount: 30, transactionBranchId: BRANCH_ID });

    const sub = await request(app)
      .post("/api/v1/field-agents/me/collection-batches/submit-for-approval")
      .set(agentHeaders(tenantId))
      .send({
        lines: [
          { customerId: c1, customerName: "Akosua One", documentAmount: 20, appAmount: 20, varianceType: "match" },
          { customerId: c2, customerName: "Kwame Two", documentAmount: 30, appAmount: 30, varianceType: "match" }
        ],
        summary: { totalDocument: 50, totalApp: 50, totalVariance: 0, unresolvedCount: 0 }
      });
    expect(sub.status).toBe(201);

    const pendingBefore = await request(app)
      .get("/api/v1/collection-batches/pending")
      .set(coordinatorHeaders(tenantId));
    const batch = pendingBefore.body[0];
    expect(batch.lineCount).toBe(2);
    expect(batch.totalAmount).toBe(50);

    // Removing an unposted line keeps BOTH totalAmount and lineCount in sync
    const lineToRemove = batch.lines[1];
    const remRes = await request(app)
      .delete(`/api/v1/collection-batches/${batch.id}/lines/${lineToRemove.id}`)
      .set(coordinatorHeaders(tenantId))
      .send({ reason: "Customer did not hand cash" });
    expect(remRes.status).toBe(200);
    expect(remRes.body.batch.lineCount).toBe(1);
    expect(remRes.body.batch.totalAmount).toBe(20);

    // Posting without cashReceivedAmount fails with 400 and records metadata.error in audit_logs
    const badPost = await request(app)
      .post(`/api/v1/collection-batches/${batch.id}/post`)
      .set(coordinatorHeaders(tenantId))
      .send({});
    expect(badPost.status).toBe(400);
    expect(String(badPost.body.error)).toMatch(/cash amount/i);

    const logs = await listAuditLogs(tenantId, { limit: 20 });
    const failedPostLog = logs.find(
      (l) => l.statusCode === 400 && l.path.includes(`/collection-batches/${batch.id}/post`)
    );
    expect(failedPostLog).toBeDefined();
    expect(failedPostLog?.entityId).toBe(batch.id);
    expect(String(failedPostLog?.metadata?.error ?? "")).toMatch(/cash amount/i);
  });
});
