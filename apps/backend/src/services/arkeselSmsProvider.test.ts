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
import { listMessageLog, retryAllUnsentMessages, retryMessageLogItem } from "./messageLogService.js";
import * as tenantSmsSettingsService from "./tenantSmsSettingsService.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("Arkesel v2 transport, transient retry, delivery verification & sendTestCustomerSms", () => {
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

  it("retries Arkesel v2 once on a transient 5xx error and never silently falls back to v1", async () => {
    const calls: string[] = [];
    let attempt = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      attempt += 1;

      if (url.endsWith("/api/v2/sms/send")) {
        if (attempt === 1) {
          return jsonResponse({ status: "error", message: "Upstream gateway timeout" }, 503);
        }
        return jsonResponse({
          status: "success",
          data: [{ recipient: "233545276368", id: "retried-v2-uuid-1" }]
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const first = await sendArkeselSms({
      to: "+233545276368",
      content: "Test alert",
      from: "Evans Susu",
      verifyDelayMs: 0
    });

    expect(first.transport).toBe("v2");
    expect(first.messageId).toBe("retried-v2-uuid-1");
    expect(calls).toHaveLength(2);
    expect(calls.every((u) => u.endsWith("/api/v2/sms/send"))).toBe(true);

    // Subsequent calls stay on v2 (no 10-minute v1 circuit breaker)
    const second = await sendArkeselSms({
      to: "0545276368",
      content: "Second alert",
      from: "Evans Susu",
      verifyDelayMs: 0
    });
    expect(second.transport).toBe("v2");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns Arkesel v2 message ID directly without premature 1.2s read-lag polling", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v2/sms/send")) {
        return jsonResponse({
          status: "success",
          data: [{ recipient: "233545276368", id: "good-uuid-1" }]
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
    expect(result.messageId).toBe("good-uuid-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

  it("classifies delivered, failed, submitted, and queued (not-yet-indexed) SMS via fetchArkeselDeliveryReports", async () => {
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
          "id-queued": { status: "error", response: "message does not exist" }
        }
      });
    });

    const reports = await fetchArkeselDeliveryReports([
      "id-delivered",
      "id-failed",
      "id-submitted",
      "id-queued",
      "v1:synthetic-1"
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reports.get("id-delivered")?.state).toBe("delivered");
    expect(reports.get("id-failed")?.state).toBe("failed");
    expect(reports.get("id-failed")?.detail).toContain("NOT_DELIVERED");
    expect(reports.get("id-submitted")?.state).toBe("submitted");
    // Arkesel returns "message does not exist" while an accepted v2 SMS is still in the carrier queue;
    // it must stay "submitted" (QUEUED), NEVER falsely failed.
    expect(reports.get("id-queued")?.state).toBe("submitted");
    expect(reports.get("id-queued")?.providerStatus).toBe("QUEUED");
  });

  it("sendTestCustomerSms throws instead of returning sent: true when Arkesel fails", async () => {
    vi.spyOn(tenantSmsSettingsService, "getTenantSmsSettings").mockResolvedValue({
      tenantId: "tenant-test-1",
      enabled: true,
      notifyDeposit: true,
      notifyWithdrawal: true,
      notifyDailySusu: true,
      notifyHomeSusu: true,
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
      notifyHomeSusu: true,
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

  it("retryMessageLogItem rejects retrying a message that is already sent (both v2 and legacy v1)", async () => {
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
                  status: "sent",
                  provider_message_id: "v1:afcfb024-3231-42c5-8173-bd5077adb670"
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
    ).rejects.toThrow(/Only failed or pending SMS messages can be retried/i);
  });

  it("listMessageLog self-heals rows previously falsely marked 'Dropped by Arkesel gateway (message does not exist)' once Arkesel confirms DELIVERED", async () => {
    const healedUpdates: Array<{ id: string; payload: Record<string, unknown> }> = [];
    const rows = [
      {
        id: "row-healed-1",
        customer_id: null,
        event_type: "daily_susu",
        phone: "233545276368",
        message_body: "A sum of GHS 300.00 has been credited",
        status: "failed",
        error_message: "Dropped by Arkesel gateway (message does not exist)",
        provider_message_id: "a7724ed0-90e6-457b-a638-fcb5057abfbf",
        created_at: "2026-12-01T22:35:00.000Z",
        sent_at: "2026-12-01T22:35:01.000Z"
      }
    ];

    const makeCountBuilder = () => {
      const b: Record<string, unknown> = {
        eq: () => b,
        like: () => b,
        gte: () => b,
        lte: () => b,
        then: (resolve: (val: unknown) => unknown) =>
          Promise.resolve({ count: 0, error: null }).then(resolve)
      };
      return b;
    };

    const builder: Record<string, unknown> = {
      select: (_cols?: string, opts?: { head?: boolean }) =>
        opts?.head ? makeCountBuilder() : builder,
      eq: () => builder,
      like: () => builder,
      lt: () => builder,
      gte: () => builder,
      lte: () => builder,
      order: () => builder,
      limit: async () => ({ data: rows, error: null }),
      update: (payload: Record<string, unknown>) => ({
        eq: () => ({
          eq: async (_col: string, id: string) => {
            healedUpdates.push({ id, payload });
            return { error: null };
          }
        })
      })
    };

    vi.spyOn(supabaseClientModule, "getSupabaseAdminClient").mockReturnValue({
      from: () => builder
    } as unknown as ReturnType<typeof supabaseClientModule.getSupabaseAdminClient>);

    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      jsonResponse({
        status: "success",
        data: {
          "a7724ed0-90e6-457b-a638-fcb5057abfbf": {
            status: "success",
            message_status: "DELIVERED"
          }
        }
      })
    );

    const page = await listMessageLog("tenant-test-1", ["sms_notifications"], { limit: 10 });
    expect(page.items).toHaveLength(1);
    expect(page.items[0].status).toBe("sent");
    expect(page.items[0].deliveryStatus).toBe("delivered");
    expect(page.items[0].errorMessage).toBeUndefined();
    expect(healedUpdates).toEqual([
      {
        id: "row-healed-1",
        payload: { status: "sent", error_message: null }
      }
    ]);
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

    const makeCountBuilder = () => {
      const b: Record<string, unknown> = {
        eq: () => b,
        like: () => b,
        gte: () => b,
        lte: () => b,
        then: (resolve: (val: unknown) => unknown) =>
          Promise.resolve({ count: 2, error: null }).then(resolve)
      };
      return b;
    };

    const builder: Record<string, unknown> = {
      select: (_cols?: string, opts?: { head?: boolean }) =>
        opts?.head ? makeCountBuilder() : builder,
      eq: (col: string, val: unknown) => {
        appliedFilters.push({ op: "eq", col, val });
        return builder;
      },
      like: (col: string, val: unknown) => {
        appliedFilters.push({ op: "like", col, val });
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
    // totalUnsent = failed (2) + pending (2) + logged (0) = 4 (legacy v1 SMS are excluded)
    expect(page.counts?.totalUnsent).toBe(4);
  });

  it("retryAllUnsentMessages resends only failed and pending SMS via Arkesel v2 (never duplicates legacy v1 SMS)", async () => {
    vi.spyOn(tenantSmsSettingsService, "getTenantSmsSettings").mockResolvedValue({
      tenantId: "tenant-test-1",
      enabled: true,
      notifyDeposit: true,
      notifyWithdrawal: true,
      notifyDailySusu: true,
      notifyHomeSusu: true,
      smsChargesEnabled: false,
      smsChargeAmountGhs: 0,
      senderId: "Evans Susu"
    });

    const rowMap: Record<string, Record<string, unknown>> = {
      "row-fail-1": {
        id: "row-fail-1",
        phone: "233240000101",
        message_body: "Failed SMS body",
        status: "failed",
        provider_message_id: null,
        created_at: "2026-12-01T16:00:00.000Z"
      },
      "row-pend-2": {
        id: "row-pend-2",
        phone: "233240000102",
        message_body: "Pending SMS body",
        status: "pending",
        provider_message_id: null,
        created_at: "2026-12-01T16:05:00.000Z"
      }
    };

    const updatedIds: string[] = [];
    const mockSupabase = {
      from: () => ({
        select: () => {
          let targetId: string | null = null;
          const q: Record<string, unknown> = {
            eq: (col: string, val: unknown) => {
              if (col === "id") targetId = String(val);
              return q;
            },
            in: () => q,
            gte: () => q,
            lte: () => q,
            order: () => q,
            limit: async () => ({
              data: [rowMap["row-fail-1"], rowMap["row-pend-2"]],
              error: null
            }),
            maybeSingle: async () => ({
              data: targetId ? rowMap[targetId] ?? null : null,
              error: null
            })
          };
          return q;
        },
        update: () => ({
          eq: () => ({
            eq: async (_col: string, id: string) => {
              updatedIds.push(id);
              return { error: null };
            }
          })
        })
      })
    };

    vi.spyOn(supabaseClientModule, "getSupabaseAdminClient").mockReturnValue(
      mockSupabase as unknown as ReturnType<typeof supabaseClientModule.getSupabaseAdminClient>
    );

    let sendCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      sendCount += 1;
      return jsonResponse({
        status: "success",
        data: [{ recipient: `23324000010${sendCount}`, id: `v2-resent-${sendCount}` }]
      });
    });

    const summary = await retryAllUnsentMessages("tenant-test-1", ["sms_notifications"]);
    expect(summary.attempted).toBe(2);
    expect(summary.succeeded).toBe(2);
    expect(summary.failed).toBe(0);
    expect(summary.remaining).toBe(0);
    expect(updatedIds.sort()).toEqual(["row-fail-1", "row-pend-2"]);
  });
});
