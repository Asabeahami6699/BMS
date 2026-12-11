import {
  buildHomeSusuContributionMessage,
  buildHomeSusuCycleStartMessage,
  buildHomeSusuInviteMessage,
  buildHomeSusuPayoutMessage,
  hasTenantAddon,
  normalizeGhanaPhone,
  type HomeSusuFrequency,
  type SmsEventType
} from "@bms/shared";
import { randomUUID } from "node:crypto";
import { env, hasArkeselSmsConfig } from "../config/env.js";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { sendArkeselSms } from "./arkeselSmsProvider.js";
import { getTenantFromStore } from "./authStore.js";
import { loadTenantAddons } from "./tenantAddonService.js";
import { getTenantSmsSettings } from "./tenantSmsSettingsService.js";

async function resolveTenantName(tenantId: string): Promise<string> {
  const stored = getTenantFromStore(tenantId);
  if (stored?.name) {
    return stored.name;
  }
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data } = await supabase.from("tenants").select("name").eq("id", tenantId).maybeSingle();
    if (data?.name) {
      return String(data.name);
    }
  }
  return "Home Susu";
}

async function resolvePublicBaseUrl(tenantId: string): Promise<string> {
  const stored = getTenantFromStore(tenantId);
  const subdomain = stored?.subdomain?.trim();
  if (subdomain) {
    return `https://${subdomain}.aabanker.com`;
  }
  if (env.FRONTEND_URL) {
    return env.FRONTEND_URL.replace(/\/$/, "");
  }
  return "https://aabanker.com";
}

export async function homeSusuMemberTrackUrl(tenantId: string, accessToken: string): Promise<string> {
  const base = await resolvePublicBaseUrl(tenantId);
  return `${base}/m/hs/${accessToken}`;
}

async function outboxExists(tenantId: string, idempotencyKey: string): Promise<boolean> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return false;
  }
  const { data } = await supabase
    .from("sms_outbox")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  return Boolean(data?.id);
}

async function recordOutbox(input: {
  tenantId: string;
  eventType: SmsEventType;
  phone: string;
  message: string;
  idempotencyKey: string;
  status: "pending" | "sent" | "failed";
  providerMessageId?: string;
  errorMessage?: string;
}): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return;
  }
  await supabase.from("sms_outbox").insert({
    id: randomUUID(),
    tenant_id: input.tenantId,
    customer_id: null,
    event_type: input.eventType,
    phone: input.phone,
    message_body: input.message,
    status: input.status,
    provider_message_id: input.providerMessageId ?? null,
    idempotency_key: input.idempotencyKey,
    error_message: input.errorMessage ?? null,
    sent_at: input.status === "sent" ? new Date().toISOString() : null
  });
}

export async function canSendHomeSusuSms(tenantId: string, groupSmsEnabled: boolean): Promise<boolean> {
  if (!groupSmsEnabled) {
    return false;
  }
  const addons = (await loadTenantAddons(tenantId)) ?? [];
  if (!hasTenantAddon(addons, "sms_notifications")) {
    return false;
  }
  const settings = await getTenantSmsSettings(tenantId);
  return settings.enabled;
}

async function sendOne(input: {
  tenantId: string;
  eventType: SmsEventType;
  phone: string;
  message: string;
  idempotencyKey: string;
}): Promise<void> {
  const phone = normalizeGhanaPhone(input.phone);
  if (!phone) {
    return;
  }
  if (await outboxExists(input.tenantId, input.idempotencyKey)) {
    return;
  }
  if (!hasArkeselSmsConfig()) {
    await recordOutbox({ ...input, phone, status: "failed", errorMessage: "Arkesel SMS not configured" });
    return;
  }
  const settings = await getTenantSmsSettings(input.tenantId);
  try {
    const result = await sendArkeselSms({
      to: phone,
      content: input.message,
      from: settings.senderId
    });
    await recordOutbox({
      ...input,
      phone,
      status: "sent",
      providerMessageId: result.messageId
    });
  } catch (error) {
    await recordOutbox({
      ...input,
      phone,
      status: "failed",
      errorMessage: error instanceof Error ? error.message : "SMS send failed"
    });
  }
}

export async function notifyHomeSusuInvite(input: {
  tenantId: string;
  groupSmsEnabled: boolean;
  groupName: string;
  amount: number;
  frequency: HomeSusuFrequency;
  phone: string;
  accessToken: string;
  memberId: string;
  idempotencySuffix?: string;
}): Promise<void> {
  if (!(await canSendHomeSusuSms(input.tenantId, input.groupSmsEnabled))) {
    return;
  }
  const brand = await resolveTenantName(input.tenantId);
  const trackUrl = await homeSusuMemberTrackUrl(input.tenantId, input.accessToken);
  await sendOne({
    tenantId: input.tenantId,
    eventType: "home_susu_invite",
    phone: input.phone,
    message: buildHomeSusuInviteMessage({
      brand,
      groupName: input.groupName,
      amount: input.amount,
      frequency: input.frequency,
      trackUrl
    }),
    idempotencyKey: `home-susu-invite:${input.memberId}:${input.idempotencySuffix ?? "first"}`
  });
}

export async function notifyHomeSusuContribution(input: {
  tenantId: string;
  groupSmsEnabled: boolean;
  groupName: string;
  amount: number;
  paidCount: number;
  memberCount: number;
  expectedPot: number;
  phones: string[];
  contributionId: string;
}): Promise<void> {
  if (!(await canSendHomeSusuSms(input.tenantId, input.groupSmsEnabled))) {
    return;
  }
  const brand = await resolveTenantName(input.tenantId);
  const message = buildHomeSusuContributionMessage({
    brand,
    groupName: input.groupName,
    amount: input.amount,
    paidCount: input.paidCount,
    memberCount: input.memberCount,
    expectedPot: input.expectedPot
  });
  await Promise.all(
    input.phones.map((phone, index) =>
      sendOne({
        tenantId: input.tenantId,
        eventType: "home_susu_contribution",
        phone,
        message,
        idempotencyKey: `home-susu-contrib:${input.contributionId}:${index}`
      })
    )
  );
}

export async function notifyHomeSusuPayout(input: {
  tenantId: string;
  groupSmsEnabled: boolean;
  groupName: string;
  recipientName: string;
  amount: number;
  cycleNumber: number;
  phones: string[];
  cycleId: string;
}): Promise<void> {
  if (!(await canSendHomeSusuSms(input.tenantId, input.groupSmsEnabled))) {
    return;
  }
  const brand = await resolveTenantName(input.tenantId);
  const message = buildHomeSusuPayoutMessage({
    brand,
    groupName: input.groupName,
    recipientName: input.recipientName,
    amount: input.amount,
    cycleNumber: input.cycleNumber
  });
  await Promise.all(
    input.phones.map((phone, index) =>
      sendOne({
        tenantId: input.tenantId,
        eventType: "home_susu_payout",
        phone,
        message,
        idempotencyKey: `home-susu-payout:${input.cycleId}:${index}`
      })
    )
  );
}

export async function notifyHomeSusuCycleStart(input: {
  tenantId: string;
  groupSmsEnabled: boolean;
  groupName: string;
  cycleNumber: number;
  recipientName: string;
  amount: number;
  memberCount: number;
  phones: string[];
  cycleId: string;
}): Promise<void> {
  if (!(await canSendHomeSusuSms(input.tenantId, input.groupSmsEnabled))) {
    return;
  }
  const brand = await resolveTenantName(input.tenantId);
  const message = buildHomeSusuCycleStartMessage({
    brand,
    groupName: input.groupName,
    cycleNumber: input.cycleNumber,
    recipientName: input.recipientName,
    amount: input.amount,
    memberCount: input.memberCount
  });
  await Promise.all(
    input.phones.map((phone, index) =>
      sendOne({
        tenantId: input.tenantId,
        eventType: "home_susu_cycle",
        phone,
        message,
        idempotencyKey: `home-susu-cycle:${input.cycleId}:${index}`
      })
    )
  );
}
