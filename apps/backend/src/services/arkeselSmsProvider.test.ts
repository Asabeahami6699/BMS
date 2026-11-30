import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as envModule from "../config/env.js";
import * as supabaseClientModule from "../config/supabaseClient.js";
import {
  ArkeselSmsError,
  fetchArkeselDeliveryReports,
  resetArkeselCircuitBreakerForTests,
  sendArkeselSms
} from "./arkeselSmsProvider.js";
import { sendTestCustomerSms } from "./customerSmsService.js";
import { listMessageLog, retryMessageLogItem } from "./messageLogService.js";
import * as tenantSmsSettingsService from "./tenantSmsSettingsService.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("Arkesel v1 fallback, circuit breaker, delivery verification & sendTestCustomerSms", () => {
  beforeEach(() => {
    resetArkeselCircuitBreakerForTests();
    vi.spyOn(envModule, "hasArkeselSmsConfig").mockReturnValue(true);
    vi.spyOn(envModule, "getArkeselSmsConfig").mockReturnValue({
      apiKey: "test-arkesel-key",
      senderId: "Evans Susu",
      baseUrl: "https://sms.arkesel.com",
      apiMode: "auto"
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetArkeselCircuitBreakerForTests();
  });

  it("falls back to Arkesel v1 when v2 silently drops a message (404 No record found) and activates circuit breaker", async () => {
    const calls: string[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);

      if (url.endsWith("/api/v2/sms/send")) {
        return jsonResponse({
          status: "success",
          data: [{ recipient: "233545276368", id: "dropped-uuid-1" }]
        });
      }
      if (url.includes("/api/v2/sms/dropped-uuid-1")) {
        return jsonResponse({ status: "error", message: "No record found." }, 404);
      }
      if (url.includes("/sms/api?")) {
        expect(url).toContain("action=send-sms");
        expect(url).toContain("to=233545276368");
        expect(url).toContain("from=Evans+Susu");
        return jsonResponse({ code: "ok", message: "Successfully Sent" });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const first = await sendArkeselSms({
      to: "+233545276368",
      content: "Test alert",
      from: "Evans Susu",
      verifyDelayMs: 0
    });

    expect(first.transport).toBe("v1");
    expect(first.messageId?.startsWith("v1:")).toBe(true);
    expect(first.fallbackReason).toContain("dropped-uuid-1");
    expect(calls).toHaveLength(3);

    // Next call within 10 min must bypass v2 completely and go straight to v1
    const second = await sendArkeselSms({
      to: "0545276368",
      content: "Second alert",
      from: "Evans Susu",
      verifyDelayMs: 0
    });
    expect(second.transport).toBe("v1");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(calls[3]).toContain("/sms/api?");
  });

  it("stays on v2 when Arkesel v2 confirms message existence", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v2/sms/send")) {
        return jsonResponse({
          status: "success",
          data: [{ recipient: "233545276368", id: "good-uuid-1" }]
        });
      }
      if (url.includes("/api/v2/sms/good-uuid-1")) {
        return jsonResponse({
          status: "success",
          data: { ID: "good-uuid-1", status: "DELIVERED" }
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const result = await sendArkeselSms({
      to: "+233545276368",
      content: "Delivered via v2",
      from: "Evans Susu",
      verifyDelayMs: 0
    });

    expect(result.transport).toBe("v2");
    expect(result.verified).toBe(true);
    expect(result.messageId).toBe("good-uuid-1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not fall back to v1 on permanent sender/balance errors", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse({ status: "error", message: "You are not allowed to use this sender ID" }, 403)
    );

    await expect(
      sendArkeselSms({
        to: "+233545276368",
        content: "Bad sender",
        from: "BadSender",
        verifyDelayMs: 0
      })
    ).rejects.toThrow(ArkeselSmsError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("classifies delivered, failed, submitted, and dropped (missing) SMS via fetchArkeselDeliveryReports", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { msg_ids?: string[] };
      // Ensure synthetic v1 IDs are never sent to v2 message-reports
      expect(body.msg_ids).not.toContain("v1:synthetic-1");
      return jsonResponse({
        status: "success",
        data: {
          "id-delivered": { status: "success", message_status: "DELIVERED" },
          "id-failed": { status: "success", message_status: "NOT_DELIVERED" },
          "id-submitted": { status: "success", message_status: "SUBMITTED" },
          "id-dropped": { status: "error", response: "message does not exist" }
        }
      });
    });

    const reports = await fetchArkeselDeliveryReports([
      "id-delivered",
      "id-failed",
      "id-submitted",
      "id-dropped",
      "v1:synthetic-1"
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reports.get("id-delivered")?.state).toBe("delivered");
    expect(reports.get("id-failed")?.state).toBe("failed");
    expect(reports.get("id-failed")?.detail).toContain("NOT_DELIVERED");
    expect(reports.get("id-submitted")?.state).toBe("submitted");
    expect(reports.get("id-dropped")?.state).toBe("missing");
    expect(reports.get("id-dropped")?.detail).toContain("Dropped by Arkesel");
  });

  it("sendTestCustomerSms throws instead of returning sent: true when Arkesel fails", async () => {
    vi.spyOn(tenantSmsSettingsService, "getTenantSmsSettings").mockResolvedValue({
      tenantId: "tenant-test-1",
      enabled: true,
      notifyDeposit: true,
      notifyWithdrawal: true,
      notifyDailySusu: true,
      smsChargesEnabled: false,
      smsChargeAmountGhs: 0,
      senderId: "Evans Susu"
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse({ status: "error", message: "Insufficient SMS balance" }, 402)
    );

    await expect(
      sendTestCustomerSms({
        tenantId: "tenant-test-1",
        phone: "0545276368",
        subscribedAddons: ["sms_notifications"]
      })
    ).rejects.toThrow(/Insufficient SMS balance/i);
  });

  it("retryMessageLogItem resends a failed SMS and updates sms_outbox to sent", async () => {
    vi.spyOn(tenantSmsSettingsService, "getTenantSmsSettings").mockResolvedValue({
      tenantId: "tenant-test-1",
      enabled: true,
      notifyDeposit: true,
      notifyWithdrawal: true,
      notifyDailySusu: true,
      smsChargesEnabled: false,
      smsChargeAmountGhs: 0,
      senderId: "Evans Susu"
    });

    const updates: Array<Record<string, unknown>> = [];
    const mockSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "row-failed-1",
                  phone: "233248031924",
                  message_body: "EVANS SUSU ENT: Patricia Taabodong, your account has been created.",
                  status: "failed"
                },
                error: null
              })
            })
          })
        }),
        update: (payload: Record<string, unknown>) => {
          updates.push(payload);
          return {
            eq: () => ({
              eq: async () => ({ error: null })
            })
          };
        }
      })
    };
    vi.spyOn(supabaseClientModule, "getSupabaseAdminClient").mockReturnValue(
      mockSupabase as unknown as ReturnType<typeof supabaseClientModule.getSupabaseAdminClient>
    );

    vi.spyOn(envModule, "getArkeselSmsConfig").mockReturnValue({
      apiKey: "test-arkesel-key",
      senderId: "Evans Susu",
      baseUrl: "https://sms.arkesel.com",
      apiMode: "v1"
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toContain("/sms/api?");
      expect(url).toContain("to=233248031924");
      return jsonResponse({ code: "ok", message: "Successfully Sent" });
    });

    const res = await retryMessageLogItem("tenant-test-1", "sms:row-failed-1", [
      "sms_notifications"
    ]);

    expect(res.status).toBe("sent");
    expect(res.transport).toBe("v1");
    expect(res.recipient).toBe("233248031924");
    expect(updates).toHaveLength(1);
    expect(updates[0].status).toBe("sent");
    expect(updates[0].error_message).toBeNull();
    expect(typeof updates[0].sent_at).toBe("string");
  });

  it("retryMessageLogItem rejects retrying a message that is already sent", async () => {
    const mockSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: "row-sent-1",
                  phone: "233248031924",
                  message_body: "Already sent",
                  status: "sent"
                },
                error: null
              })
            })
          })
        })
      })
    };
    vi.spyOn(supabaseClientModule, "getSupabaseAdminClient").mockReturnValue(
      mockSupabase as unknown as ReturnType<typeof supabaseClientModule.getSupabaseAdminClient>
    );

    await expect(
      retryMessageLogItem("tenant-test-1", "sms:row-sent-1", ["sms_notifications"])
    ).rejects.toThrow(/Only failed messages can be retried/i);
  });

  it("listMessageLog supports cursor pagination (hasMore / nextBefore) and date/status filters", async () => {
    const appliedFilters: Array<{ op: string; col: string; val: unknown }> = [];
    const rows = Array.from({ length: 11 }, (_, idx) => ({
      id: `sms-${idx + 1}`,
      customer_id: null,
      event_type: "deposit",
      phone: `2332400000${String(idx).padStart(2, "0")}`,
      message_body: `Message #${idx + 1}`,
      status: "failed",
      error_message: "Carrier delivery failed",
      provider_message_id: null,
      created_at: new Date(Date.UTC(2026, 10, 29 - idx, 10, 0, 0)).toISOString(),
      sent_at: null
    }));

    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        appliedFilters.push({ op: "eq", col, val });
        return builder;
      },
      lt: (col: string, val: unknown) => {
        appliedFilters.push({ op: "lt", col, val });
        return builder;
      },
      gte: (col: string, val: unknown) => {
        appliedFilters.push({ op: "gte", col, val });
        return builder;
      },
      lte: (col: string, val: unknown) => {
        appliedFilters.push({ op: "lte", col, val });
        return builder;
      },
      order: () => builder,
      limit: async (n: number) => ({ data: rows.slice(0, n), error: null })
    };

    vi.spyOn(supabaseClientModule, "getSupabaseAdminClient").mockReturnValue({
      from: () => builder
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseAdminClient>);

    const page = await listMessageLog("tenant-test-1", ["sms_notifications"], {
      limit: 10,
      from: "2026-11-01",
      to: "2026-11-29",
      status: "failed",
      before: "2026-11-30T00:00:00.000Z"
    });

    expect(page.items).toHaveLength(10);
    expect(page.hasMore).toBe(true);
    expect(page.nextBefore).toBe(page.items[9].createdAt);
    expect(appliedFilters).toContainEqual({ op: "eq", col: "status", val: "failed" });
    expect(appliedFilters).toContainEqual({ op: "gte", col: "created_at", val: "2026-11-01T00:00:00.000Z" });
    expect(appliedFilters).toContainEqual({ op: "lte", col: "created_at", val: "2026-11-29T23:59:59.999Z" });
    expect(appliedFilters).toContainEqual({ op: "lt", col: "created_at", val: "2026-11-30T00:00:00.000Z" });
  });
});
