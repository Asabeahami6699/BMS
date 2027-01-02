import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import {
  personalizeSmsBroadcastBody,
  resolveSmsBroadcastBody,
  smsBroadcastFirstName
} from "@bms/shared";
import { createApp } from "../app.js";
import { saveTenantAddons } from "./tenantAddonService.js";
import { upsertTenantInStore } from "./authStore.js";
import { resolveTestBranchId } from "../testHelpers.js";

const app = createApp();

function headers(role: "admin" | "coordinator", branchId: string) {
  return {
    "x-user-id": role === "admin" ? "test-admin" : "test-coordinator",
    "x-tenant-id": "tenant-broadcast",
    "x-role": role,
    "x-scope-type": "head_office",
    "x-branch-id": branchId
  };
}

describe("tenant SMS broadcast", () => {
  let branchId = "branch-a";
  const phone = `0244${String(Date.now()).slice(-6)}`;

  beforeAll(async () => {
    upsertTenantInStore({
      id: "tenant-broadcast",
      name: "Broadcast Tenant",
      subscriptionStatus: "active",
      accountNumberPrefix: "233111",
      subscribedModules: ["susu_management"],
      subscribedAddons: ["sms_notifications"],
      createdAt: new Date().toISOString()
    });
    await saveTenantAddons("tenant-broadcast", ["sms_notifications"]);
    branchId = await resolveTestBranchId(app, headers("admin", "branch-a"));
    const created = await request(app)
      .post("/api/v1/customers")
      .set(headers("admin", branchId))
      .send({
        fullName: "Broadcast Customer",
        phone,
        homeBranchId: branchId,
        assignedFieldAgentId: "test-field_agent",
        dailyContributionAmount: 20
      });
    expect(created.status, created.body.error).toBe(201);
  });

  it("lets only the admin load, edit, and send a topic template", async () => {
    const blocked = await request(app).get("/api/v1/tenant/sms-settings/broadcast").set(headers("coordinator", branchId));
    expect(blocked.status).toBe(403);

    const desk = await request(app).get("/api/v1/tenant/sms-settings/broadcast").set(headers("admin", branchId));
    expect(desk.status, desk.body.error).toBe(200);
    expect(desk.body.templates).toHaveLength(5);
    expect(desk.body.recipientCount).toBeGreaterThan(0);
    expect(desk.body.templates[0].topic).toBe("emergency");
    const newYear = desk.body.templates.find((row: { topic: string }) => row.topic === "new_year");
    expect(newYear?.body).toContain("{name}");
    expect(newYear?.body).toContain("Thank you for saving with us and for your trust this year");

    const saved = await request(app)
      .put("/api/v1/tenant/sms-settings/broadcast/template")
      .set(headers("admin", branchId))
      .send({
        topic: "christmas",
        body: "Broadcast Tenant: Merry Christmas from the office."
      });
    expect(saved.status, saved.body.error).toBe(200);
    expect(saved.body.body).toContain("Merry Christmas");

    const sent = await request(app)
      .post("/api/v1/tenant/sms-settings/broadcast/send")
      .set(headers("admin", branchId))
      .send({
        topic: "christmas",
        body: "Broadcast Tenant: Merry Christmas from the office."
      });
    expect(sent.status, sent.body.error).toBe(200);
    expect(sent.body.sentCount).toBeGreaterThan(0);

    const coordinatorSend = await request(app)
      .post("/api/v1/tenant/sms-settings/broadcast/send")
      .set(headers("coordinator", branchId))
      .send({
        topic: "christmas",
        body: "Broadcast Tenant: Merry Christmas from the office."
      });
    expect(coordinatorSend.status).toBe(403);
  });

  it("fills each customer first name into the broadcast template", () => {
    expect(smsBroadcastFirstName("Broadcast Customer")).toBe("Broadcast");
    expect(smsBroadcastFirstName("")).toBe("Customer");
    expect(
      personalizeSmsBroadcastBody(
        "Broadcast Tenant: Happy New Year, {name}. We remain ready to serve you.",
        "Broadcast Customer"
      )
    ).toBe("Broadcast Tenant: Happy New Year, Broadcast. We remain ready to serve you.");
    expect(
      resolveSmsBroadcastBody(
        "new_year",
        "Broadcast Tenant",
        "Broadcast Tenant: Happy New Year. Thank you for your trust. We wish you a prosperous year ahead."
      )
    ).toContain("{name}");
  });
});
