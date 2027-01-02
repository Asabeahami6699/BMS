import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { upsertTenantInStore } from "./authStore.js";
import {
  setCustomerAccountEnabledForTests,
  setCustomerWithdrawalEnabledForTests
} from "./customerAccountService.js";
import { resolveTestBranchId } from "../testHelpers.js";

const app = createApp();

function adminHeaders(branchId: string) {
  return {
    "x-user-id": "test-admin",
    "x-tenant-id": "tenant-demo",
    "x-role": "admin",
    "x-scope-type": "head_office",
    "x-branch-id": branchId
  };
}

describe("customer account portal", () => {
  let branchId = "branch-a";
  const phone = `0244${String(Date.now()).slice(-6)}`;

  beforeAll(async () => {
    upsertTenantInStore({
      id: "tenant-demo",
      name: "Test Tenant",
      subscriptionStatus: "active",
      accountNumberPrefix: "233000",
      subscribedModules: ["banking", "susu_management"],
      createdAt: new Date().toISOString()
    });
    branchId = await resolveTestBranchId(app, adminHeaders("branch-a"));
    setCustomerAccountEnabledForTests("tenant-demo", true);
  });

  it("keeps the customer page closed until the company enables it", async () => {
    setCustomerAccountEnabledForTests("tenant-demo", false);
    const status = await request(app).get("/api/v1/public/customer-account/status?subdomain=tenant-demo");
    expect(status.status).toBe(200);
    expect(status.body.enabled).toBe(false);

    const otp = await request(app).post("/api/v1/public/customer-account/otp/request").send({
      subdomain: "tenant-demo",
      phone
    });
    expect(otp.status).toBe(400);
    setCustomerAccountEnabledForTests("tenant-demo", true);
  });

  it("rejects a customer-app phone that is not 10 digits or +233 plus 9 digits", async () => {
    const shortLocal = await request(app).post("/api/v1/public/customer-account/login/start").send({
      subdomain: "tenant-demo",
      phone: "024412345"
    });
    expect(shortLocal.status).toBe(400);
    expect(shortLocal.body.error).toMatch(/10-digit|\+233/i);

    const nineWithoutZero = await request(app).post("/api/v1/public/customer-account/login/start").send({
      subdomain: "tenant-demo",
      phone: "244123456"
    });
    expect(nineWithoutZero.status).toBe(400);

    const plusWithoutNine = await request(app).post("/api/v1/public/customer-account/login/start").send({
      subdomain: "tenant-demo",
      phone: "+23324412345"
    });
    expect(plusWithoutNine.status).toBe(400);

    const international = await request(app).post("/api/v1/public/customer-account/login/start").send({
      subdomain: "tenant-demo",
      phone: "+233244123456"
    });
    expect(String(international.body.error ?? "")).not.toMatch(/10-digit|\+233/i);

    const localTen = await request(app).post("/api/v1/public/customer-account/login/start").send({
      subdomain: "tenant-demo",
      phone: "0244123456"
    });
    expect(String(localTen.body.error ?? "")).not.toMatch(/10-digit|\+233/i);
  });

  it("lets a registered customer sign in with a phone code and read only their account", async () => {
    const created = await request(app)
      .post("/api/v1/customers")
      .set(adminHeaders(branchId))
      .send({
        fullName: "Portal Customer",
        phone,
        homeBranchId: branchId,
        assignedFieldAgentId: "test-field_agent",
        dailyContributionAmount: 20
      });
    expect(created.status).toBe(201);

    const requested = await request(app).post("/api/v1/public/customer-account/otp/request").send({
      subdomain: "tenant-demo",
      phone
    });
    expect(requested.status, requested.body.error).toBe(200);
    expect(requested.body.devCode).toMatch(/^\d{6}$/);

    const verified = await request(app).post("/api/v1/public/customer-account/otp/verify").send({
      subdomain: "tenant-demo",
      phone,
      code: requested.body.devCode
    });
    expect(verified.status).toBe(200);
    expect(verified.body.token).toBeTruthy();
    expect(verified.body.customer.fullName).toBe("Portal Customer");
    expect(verified.body.customer.pinSet).toBe(false);
    expect(verified.body.customer.balanceVisible).toBe(false);
    expect(verified.body.customer.accountBalance).toBeNull();

    const me = await request(app)
      .get("/api/v1/public/customer-account/me")
      .set("Authorization", `Bearer ${verified.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.id).toBe(created.body.id);
    expect(me.body.accountBalance).toBeNull();

    const setup = await request(app)
      .post("/api/v1/public/customer-account/pin/setup")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({
        pin: "258014",
        confirmPin: "258014",
        securityQuestion: "birth_town",
        securityAnswer: "Accra"
      });
    expect(setup.status, setup.body.error).toBe(200);
    expect(setup.body.pinSet).toBe(true);
    expect(setup.body.balanceVisible).toBe(true);
    expect(typeof setup.body.accountBalance).toBe("number");

    const locked = await request(app)
      .post("/api/v1/public/customer-account/pin/lock-balance")
      .set("Authorization", `Bearer ${verified.body.token}`);
    expect(locked.status).toBe(200);
    expect(locked.body.balanceVisible).toBe(false);
    expect(locked.body.accountBalance).toBeNull();
    expect(locked.body.amountsVisible).toBe(true);

    const statement = await request(app)
      .get("/api/v1/public/customer-account/statement")
      .set("Authorization", `Bearer ${verified.body.token}`);
    expect(statement.status).toBe(200);
    expect(Array.isArray(statement.body)).toBe(true);

    const staffLedger = await request(app).get(`/api/v1/ledger/customers/${created.body.id}`);
    expect(staffLedger.status).toBe(401);
  });

  it("uses one PIN for every account on the phone and hides batch ids from the customer statement", async () => {
    const sharedPhone = `0245${String(Date.now()).slice(-6)}`;
    const first = await request(app)
      .post("/api/v1/customers")
      .set(adminHeaders(branchId))
      .send({
        fullName: "Portal First",
        phone: sharedPhone,
        homeBranchId: branchId,
        assignedFieldAgentId: "test-field_agent",
        dailyContributionAmount: 20
      });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post("/api/v1/customers")
      .set(adminHeaders(branchId))
      .send({
        fullName: "Portal Second",
        phone: sharedPhone,
        homeBranchId: branchId,
        assignedFieldAgentId: "test-field_agent",
        dailyContributionAmount: 20,
        allowDuplicateConfirm: true
      });
    expect(second.status, second.body.error).toBe(201);

    const deposit = await request(app)
      .post("/api/v1/transactions")
      .set(adminHeaders(branchId))
      .set("Idempotency-Key", `portal-batch-${Date.now()}`)
      .send({
        customerId: first.body.id,
        type: "daily_susu",
        amount: 20,
        transactionBranchId: branchId,
        notes: "Batch ab12cd34"
      });
    expect(deposit.status, deposit.body.error).toBe(201);

    const requested = await request(app).post("/api/v1/public/customer-account/otp/request").send({
      subdomain: "tenant-demo",
      phone: sharedPhone
    });
    expect(requested.status, requested.body.error).toBe(200);

    const verified = await request(app).post("/api/v1/public/customer-account/otp/verify").send({
      subdomain: "tenant-demo",
      phone: sharedPhone,
      code: requested.body.devCode
    });
    expect(verified.status, verified.body.error).toBe(200);
    expect(verified.body.needsAccountChoice).toBe(true);
    expect(verified.body.accounts.length).toBeGreaterThan(1);

    const selected = await request(app).post("/api/v1/public/customer-account/select").send({
      choiceToken: verified.body.choiceToken,
      customerId: first.body.id
    });
    expect(selected.status, selected.body.error).toBe(200);
    const token = selected.body.token as string;

    const setupFirst = await request(app)
      .post("/api/v1/public/customer-account/pin/setup")
      .set("Authorization", `Bearer ${token}`)
      .send({
        pin: "258014",
        confirmPin: "258014",
        securityQuestion: "birth_town",
        securityAnswer: "Accra"
      });
    expect(setupFirst.status, setupFirst.body.error).toBe(200);

    const statement = await request(app)
      .get("/api/v1/public/customer-account/statement")
      .set("Authorization", `Bearer ${token}`);
    expect(statement.status).toBe(200);
    expect(JSON.stringify(statement.body)).not.toMatch(/batch/i);
    expect(statement.body.some((line: { reason?: string }) => line.reason === "Deposit")).toBe(true);

    const switched = await request(app)
      .post("/api/v1/public/customer-account/switch")
      .set("Authorization", `Bearer ${token}`)
      .send({ customerId: second.body.id });
    expect(switched.status, switched.body.error).toBe(200);
    expect(switched.body.id).toBe(second.body.id);
    expect(switched.body.pinSet).toBe(true);
    expect(switched.body.balanceVisible).toBe(false);
    expect(switched.body.linkedAccounts.length).toBeGreaterThan(1);

    const setupAgain = await request(app)
      .post("/api/v1/public/customer-account/pin/setup")
      .set("Authorization", `Bearer ${token}`)
      .send({
        pin: "369025",
        confirmPin: "369025",
        securityQuestion: "mother_first",
        securityAnswer: "Ama"
      });
    expect(setupAgain.status).toBe(400);

    const unlockSecond = await request(app)
      .post("/api/v1/public/customer-account/pin/unlock")
      .set("Authorization", `Bearer ${token}`)
      .send({ pin: "258014", scope: "balance" });
    expect(unlockSecond.status, unlockSecond.body.error).toBe(200);
    expect(unlockSecond.body.pinSet).toBe(true);
    expect(unlockSecond.body.id).toBe(second.body.id);

    const started = await request(app).post("/api/v1/public/customer-account/login/start").send({
      subdomain: "tenant-demo",
      phone: sharedPhone
    });
    expect(started.status, started.body.error).toBe(200);
    expect(started.body.method).toBe("pin");
    expect(started.body.smsAvailable).toBe(false);

    const pinLogin = await request(app).post("/api/v1/public/customer-account/login/pin").send({
      subdomain: "tenant-demo",
      phone: sharedPhone,
      pin: "258014"
    });
    expect(pinLogin.status, pinLogin.body.error).toBe(200);
    expect(pinLogin.body.customer.id).toBe(first.body.id);

    const staffPinSecond = await request(app)
      .get(`/api/v1/customers/${second.body.id}/account-pin`)
      .set(adminHeaders(branchId));
    expect(staffPinSecond.status, staffPinSecond.body.error).toBe(200);
    expect(staffPinSecond.body.pinSet).toBe(true);

    const staffPinOpen = await request(app)
      .get(`/api/v1/customers/${first.body.id}/account-pin`)
      .set(adminHeaders(branchId));
    expect(staffPinOpen.status, staffPinOpen.body.error).toBe(200);
    expect(staffPinOpen.body.pinSet).toBe(true);
    expect(staffPinOpen.body.pinLocked).toBe(false);

    for (let i = 0; i < 3; i += 1) {
      const wrong = await request(app).post("/api/v1/public/customer-account/login/pin").send({
        subdomain: "tenant-demo",
        phone: sharedPhone,
        customerId: first.body.id,
        pin: "147258"
      });
      expect(wrong.status).toBe(400);
    }
    const locked = await request(app).post("/api/v1/public/customer-account/login/pin").send({
      subdomain: "tenant-demo",
      phone: sharedPhone,
      customerId: first.body.id,
      pin: "258014"
    });
    expect(locked.status).toBe(400);
    expect(String(locked.body.error)).toMatch(/locked/i);

    const staffPinLocked = await request(app)
      .get(`/api/v1/customers/${first.body.id}/account-pin`)
      .set(adminHeaders(branchId));
    expect(staffPinLocked.status, staffPinLocked.body.error).toBe(200);
    expect(staffPinLocked.body.pinSet).toBe(true);
    expect(staffPinLocked.body.pinLocked).toBe(true);
    expect(staffPinLocked.body.failedAttempts).toBe(3);

    const coordinatorPinDenied = await request(app)
      .get(`/api/v1/customers/${first.body.id}/account-pin`)
      .set({
        "x-user-id": "test-coordinator",
        "x-tenant-id": "tenant-demo",
        "x-role": "coordinator",
        "x-scope-type": "branch",
        "x-branch-id": branchId
      });
    expect(coordinatorPinDenied.status).toBe(403);

    const reusedOldPin = await request(app).post("/api/v1/public/customer-account/login/recover").send({
      subdomain: "tenant-demo",
      phone: sharedPhone,
      customerId: first.body.id,
      securityAnswer: "Accra",
      pin: "258014",
      confirmPin: "258014"
    });
    expect(reusedOldPin.status).toBe(400);
    expect(String(reusedOldPin.body.error)).toMatch(/old PIN cannot be used/i);

    const recovered = await request(app).post("/api/v1/public/customer-account/login/recover").send({
      subdomain: "tenant-demo",
      phone: sharedPhone,
      customerId: first.body.id,
      securityAnswer: "Accra",
      pin: "741852",
      confirmPin: "741852"
    });
    expect(recovered.status, recovered.body.error).toBe(200);

    const changeSamePin = await request(app)
      .post("/api/v1/public/customer-account/pin/change")
      .set("Authorization", `Bearer ${recovered.body.token}`)
      .send({ currentPin: "741852", pin: "741852", confirmPin: "741852" });
    expect(changeSamePin.status).toBe(400);
    expect(String(changeSamePin.body.error)).toMatch(/old PIN cannot be used/i);

    const coordinatorDenied = await request(app)
      .post(`/api/v1/customers/${first.body.id}/account-pin/reset`)
      .set({
        "x-user-id": "test-coordinator",
        "x-tenant-id": "tenant-demo",
        "x-role": "coordinator",
        "x-scope-type": "branch",
        "x-branch-id": branchId
      });
    expect(coordinatorDenied.status).toBe(403);

    const staffReset = await request(app)
      .post(`/api/v1/customers/${first.body.id}/account-pin/reset`)
      .set(adminHeaders(branchId));
    expect(staffReset.status, staffReset.body.error).toBe(200);

    const staffPinCleared = await request(app)
      .get(`/api/v1/customers/${first.body.id}/account-pin`)
      .set(adminHeaders(branchId));
    expect(staffPinCleared.status, staffPinCleared.body.error).toBe(200);
    expect(staffPinCleared.body.pinSet).toBe(false);
    expect(staffPinCleared.body.pinLocked).toBe(false);

    const staffPinSecondCleared = await request(app)
      .get(`/api/v1/customers/${second.body.id}/account-pin`)
      .set(adminHeaders(branchId));
    expect(staffPinSecondCleared.status, staffPinSecondCleared.body.error).toBe(200);
    expect(staffPinSecondCleared.body.pinSet).toBe(false);
  });

  it("lets a customer request a withdrawal with PIN only, MoMo provider lookup, and notifications", async () => {
    setCustomerWithdrawalEnabledForTests("tenant-demo", true);
    const withdrawPhone = `0246${String(Date.now()).slice(-6)}`;
    const created = await request(app)
      .post("/api/v1/customers")
      .set(adminHeaders(branchId))
      .send({
        fullName: "Withdraw Customer",
        phone: withdrawPhone,
        homeBranchId: branchId,
        assignedFieldAgentId: "test-field_agent",
        dailyContributionAmount: 20
      });
    expect(created.status, created.body.error).toBe(201);

    const deposit = await request(app)
      .post("/api/v1/transactions")
      .set(adminHeaders(branchId))
      .set("Idempotency-Key", `portal-withdraw-${Date.now()}`)
      .send({
        customerId: created.body.id,
        type: "daily_susu",
        amount: 200,
        transactionBranchId: branchId
      });
    expect(deposit.status, deposit.body.error).toBe(201);

    const requested = await request(app).post("/api/v1/public/customer-account/otp/request").send({
      subdomain: "tenant-demo",
      phone: withdrawPhone
    });
    expect(requested.status, requested.body.error).toBe(200);

    const verified = await request(app).post("/api/v1/public/customer-account/otp/verify").send({
      subdomain: "tenant-demo",
      phone: withdrawPhone,
      code: requested.body.devCode
    });
    expect(verified.status, verified.body.error).toBe(200);

    const setup = await request(app)
      .post("/api/v1/public/customer-account/pin/setup")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({
        pin: "258014",
        confirmPin: "258014",
        securityQuestion: "birth_town",
        securityAnswer: "Accra"
      });
    expect(setup.status, setup.body.error).toBe(200);
    expect(setup.body.withdrawalEnabled).toBe(true);

    const lookup = await request(app)
      .post("/api/v1/public/customer-account/momo-lookup")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({ phone: "0244123456", network: "MTN" });
    expect(lookup.status, lookup.body.error).toBe(200);
    expect(lookup.body.network).toBe("MTN");
    expect(lookup.body.phone).toBe("0244123456");

    const missingPin = await request(app)
      .post("/api/v1/public/customer-account/withdrawals")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({
        amount: 50,
        fulfillmentMode: "momo",
        momoNumber: "0244123456",
        momoNetwork: "MTN"
      });
    expect(missingPin.status).toBe(400);

    const submitted = await request(app)
      .post("/api/v1/public/customer-account/withdrawals")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({
        pin: "258014",
        amount: 50,
        fulfillmentMode: "momo",
        momoNumber: "0244123456",
        momoNetwork: "MTN"
      });
    expect(submitted.status, submitted.body.error).toBe(200);
    expect(submitted.body.status).toBe("pending");
    expect(submitted.body.momoNetwork).toBe("MTN");
    expect(submitted.body.amount).toBe(50);

    const duplicate = await request(app)
      .post("/api/v1/public/customer-account/withdrawals")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({
        pin: "258014",
        amount: 20,
        fulfillmentMode: "next_day_cash"
      });
    expect(duplicate.status).toBe(400);

    const listed = await request(app)
      .get("/api/v1/public/customer-account/withdrawals")
      .set("Authorization", `Bearer ${verified.body.token}`);
    expect(listed.status, listed.body.error).toBe(200);
    expect(listed.body).toHaveLength(1);

    const cancelled = await request(app)
      .post(`/api/v1/public/customer-account/withdrawals/${submitted.body.id}/cancel`)
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({ pin: "258014" });
    expect(cancelled.status, cancelled.body.error).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");

    const resubmitted = await request(app)
      .post("/api/v1/public/customer-account/withdrawals")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({
        pin: "258014",
        amount: 50,
        fulfillmentMode: "momo",
        momoNumber: "0244123456",
        momoNetwork: "MTN"
      });
    expect(resubmitted.status, resubmitted.body.error).toBe(200);

    const notifications = await request(app)
      .get("/api/v1/public/customer-account/notifications")
      .set("Authorization", `Bearer ${verified.body.token}`);
    expect(notifications.status, notifications.body.error).toBe(200);
    expect(notifications.body[0]?.title).toMatch(/Withdrawal submitted/i);

    const pending = await request(app)
      .get("/api/v1/customers/balance-disclosures/pending")
      .set(adminHeaders(branchId));
    expect(pending.status, pending.body.error).toBe(200);
    const match = (pending.body as Array<{ id: string; requestSource?: string; fieldAgentId?: string }>).find(
      (row) => row.id === resubmitted.body.id
    );
    expect(match?.fieldAgentId).toBe("customer-app");
    expect(match?.requestSource).toBe("customer_app");

    const approved = await request(app)
      .patch(`/api/v1/customers/balance-disclosures/${resubmitted.body.id}/approve`)
      .set(adminHeaders(branchId))
      .send({});
    expect(approved.status, approved.body.error).toBe(200);

    const afterApprove = await request(app)
      .get("/api/v1/public/customer-account/notifications")
      .set("Authorization", `Bearer ${verified.body.token}`);
    expect(afterApprove.status, afterApprove.body.error).toBe(200);
    expect(
      (afterApprove.body as Array<{ title: string }>).some((item) => /approved/i.test(item.title))
    ).toBe(true);

    setCustomerWithdrawalEnabledForTests("tenant-demo", false);
    const blocked = await request(app)
      .post("/api/v1/public/customer-account/withdrawals")
      .set("Authorization", `Bearer ${verified.body.token}`)
      .send({
        pin: "258014",
        amount: 10,
        fulfillmentMode: "next_day_cash"
      });
    expect(blocked.status).toBe(400);
  });
});
