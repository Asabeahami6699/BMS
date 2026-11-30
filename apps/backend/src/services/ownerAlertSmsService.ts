import {
  buildOwnerCapitalVoidAlertMessage,
  buildOwnerCommissionTransferAlertMessage,
  buildOwnerCommissionTransferReversedAlertMessage,
  buildOwnerDrawingAlertMessage,
  buildOwnerEodVaultSavedAlertMessage,
  normalizeGhanaPhone
} from "@bms/shared";
import { randomUUID } from "node:crypto";
import { hasArkeselSmsConfig } from "../config/env.js";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { sendArkeselSms } from "./arkeselSmsProvider.js";
import { getTenantOwnerAlertTarget } from "./tenantProfileService.js";
import { getTenantSmsSettings } from "./tenantSmsSettingsService.js";

async function outboxExists(tenantId: string, idempotencyKey: string): Promise<boolean> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return false;
  }
  const { data, error } = await supabase
    .from("sms_outbox")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (error && !/sms_outbox|does not exist/i.test(error.message)) {
    console.warn("[owner-alert-sms] outbox lookup failed:", error.message);
    return false;
  }
  return Boolean(data?.id);
}

async function recordOwnerAlertOutbox(input: {
  tenantId: string;
  phone: string;
  message: string;
  idempotencyKey: string;
  status: "sent" | "failed";
  providerMessageId?: string;
  errorMessage?: string;
}): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return;
  }
  const { error } = await supabase.from("sms_outbox").insert({
    id: randomUUID(),
    tenant_id: input.tenantId,
    customer_id: null,
    event_type: "owner_alert",
    phone: input.phone,
    message_body: input.message,
    status: input.status,
    provider_message_id: input.providerMessageId ?? null,
    idempotency_key: input.idempotencyKey,
    transaction_id: null,
    error_message: input.errorMessage ?? null,
    sent_at: input.status === "sent" ? new Date().toISOString() : null
  });
  if (error && !/duplicate|sms_outbox|does not exist|sms_outbox_event_type_check/i.test(error.message)) {
    console.warn("[owner-alert-sms] outbox insert failed:", error.message);
  }
}

/**
 * Dispatches an instant security SMS to the Super-Admin-set `owner_alert_phone`.
 * Intentionally ignores tenant-level customer SMS mute switches so a tenant Admin
 * or Coordinator cannot silence owner financial alerts.
 */
async function dispatchOwnerAlertSms(input: {
  tenantId: string;
  idempotencyKey: string;
  buildMessage: (brand: string) => string;
}): Promise<boolean> {
  try {
    if (!hasArkeselSmsConfig()) {
      return false;
    }
    const target = await getTenantOwnerAlertTarget(input.tenantId);
    if (!target.phone) {
      return false;
    }
    const phone = normalizeGhanaPhone(target.phone);
    if (!phone) {
      console.warn(
        `[owner-alert-sms] skipping invalid owner phone (${target.source}) for tenant ${input.tenantId}`
      );
      return false;
    }
    if (await outboxExists(input.tenantId, input.idempotencyKey)) {
      return false;
    }

    const smsSettings = await getTenantSmsSettings(input.tenantId).catch(() => null);
    const message = input.buildMessage(target.tenantName || input.tenantId);

    try {
      const sent = await sendArkeselSms({
        to: phone,
        content: message,
        from: smsSettings?.senderId
      });
      await recordOwnerAlertOutbox({
        tenantId: input.tenantId,
        phone,
        message,
        idempotencyKey: input.idempotencyKey,
        status: "sent",
        providerMessageId: sent.messageId
      });
      return true;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Arkesel SMS failed";
      console.warn("[owner-alert-sms] send failed:", errorMessage);
      await recordOwnerAlertOutbox({
        tenantId: input.tenantId,
        phone,
        message,
        idempotencyKey: input.idempotencyKey,
        status: "failed",
        errorMessage
      });
      return false;
    }
  } catch (err) {
    console.warn(
      "[owner-alert-sms] unexpected error:",
      err instanceof Error ? err.message : String(err)
    );
    return false;
  }
}

export async function notifyOwnerDrawingAlert(input: {
  tenantId: string;
  entryId: string;
  branchName: string;
  businessDate: string;
  amount: number;
  actorName: string;
  source?: string | null;
  reference?: string | null;
}): Promise<boolean> {
  return dispatchOwnerAlertSms({
    tenantId: input.tenantId,
    idempotencyKey: `owner_drawing:${input.entryId}`,
    buildMessage: (brand) =>
      buildOwnerDrawingAlertMessage({
        brand,
        branchName: input.branchName,
        businessDate: input.businessDate,
        amount: input.amount,
        actorName: input.actorName,
        source: input.source,
        reference: input.reference
      })
  });
}

export async function notifyOwnerCapitalVoidAlert(input: {
  tenantId: string;
  entryId: string;
  branchName: string;
  businessDate: string;
  entryType: "injection" | "drawing" | "income_allocation";
  amount: number;
  actorName: string;
  reason: string;
}): Promise<boolean> {
  return dispatchOwnerAlertSms({
    tenantId: input.tenantId,
    idempotencyKey: `owner_capital_void:${input.entryId}`,
    buildMessage: (brand) =>
      buildOwnerCapitalVoidAlertMessage({
        brand,
        branchName: input.branchName,
        businessDate: input.businessDate,
        entryType: input.entryType,
        amount: input.amount,
        actorName: input.actorName,
        reason: input.reason
      })
  });
}

export async function notifyOwnerEodVaultSavedAlert(input: {
  tenantId: string;
  branchId: string;
  branchName: string;
  businessDate: string;
  savedAt: string;
  expectedClosingVault: number;
  closingVaultCounted: number | null;
  vaultCountVariance: number | null;
  actorName: string;
}): Promise<boolean> {
  return dispatchOwnerAlertSms({
    tenantId: input.tenantId,
    idempotencyKey: `owner_eod_vault:${input.branchId}:${input.businessDate}:${input.savedAt}`,
    buildMessage: (brand) =>
      buildOwnerEodVaultSavedAlertMessage({
        brand,
        branchName: input.branchName,
        businessDate: input.businessDate,
        expectedClosingVault: input.expectedClosingVault,
        closingVaultCounted: input.closingVaultCounted,
        vaultCountVariance: input.vaultCountVariance,
        actorName: input.actorName
      })
  });
}

export async function notifyOwnerCommissionTransferAlert(input: {
  tenantId: string;
  transferId: string;
  branchName: string;
  businessDate: string;
  amount: number;
  remainingIncomeBalance: number;
  actorName: string;
  reference?: string | null;
}): Promise<boolean> {
  return dispatchOwnerAlertSms({
    tenantId: input.tenantId,
    idempotencyKey: `owner_comm_transfer:${input.transferId}`,
    buildMessage: (brand) =>
      buildOwnerCommissionTransferAlertMessage({
        brand,
        branchName: input.branchName,
        businessDate: input.businessDate,
        amount: input.amount,
        remainingIncomeBalance: input.remainingIncomeBalance,
        actorName: input.actorName,
        reference: input.reference
      })
  });
}

export async function notifyOwnerCommissionTransferReversedAlert(input: {
  tenantId: string;
  transferId: string;
  branchName: string;
  businessDate: string;
  amount: number;
  actorName: string;
  reason: string;
}): Promise<boolean> {
  return dispatchOwnerAlertSms({
    tenantId: input.tenantId,
    idempotencyKey: `owner_comm_transfer_rev:${input.transferId}`,
    buildMessage: (brand) =>
      buildOwnerCommissionTransferReversedAlertMessage({
        brand,
        branchName: input.branchName,
        businessDate: input.businessDate,
        amount: input.amount,
        actorName: input.actorName,
        reason: input.reason
      })
  });
}
