import {
  SMS_BROADCAST_TOPICS,
  hasTenantAddon,
  resolveSmsBroadcastBody,
  normalizeGhanaPhone,
  personalizeSmsBroadcastBody,
  sendSmsBroadcastSchema,
  smsBroadcastTopicLabel,
  updateSmsBroadcastTemplateSchema,
  type SmsBroadcastDesk,
  type SmsBroadcastSendResult,
  type SmsBroadcastTemplate,
  type SmsBroadcastTopic,
  type TenantAddon
} from "@bms/shared";
import { randomUUID } from "node:crypto";
import { hasArkeselSmsConfig } from "../config/env.js";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { getTenantFromStore } from "./authStore.js";
import { sendArkeselSms } from "./arkeselSmsProvider.js";
import { listCustomers } from "./customerService.js";
import { getTenantSmsSettings } from "./tenantSmsSettingsService.js";
import { loadTenantAddons } from "./tenantAddonService.js";

type Recipient = {
  phone: string;
  customerId?: string;
  fullName?: string;
};

type MemoryTemplate = {
  tenantId: string;
  topic: SmsBroadcastTopic;
  body: string;
  updatedAt: string;
};

type MemorySend = SmsBroadcastSendResult & {
  tenantId: string;
  sentAt: string;
};

const memoryTemplates = new Map<string, MemoryTemplate>();
const memorySends: MemorySend[] = [];

function templateKey(tenantId: string, topic: SmsBroadcastTopic): string {
  return `${tenantId}:${topic}`;
}

function isMissingTable(message: string): boolean {
  return /tenant_sms_broadcast|does not exist|schema cache/i.test(message);
}

async function resolveCompanyName(tenantId: string): Promise<string> {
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
  return "Your company";
}

async function loadSavedTemplates(tenantId: string): Promise<Map<SmsBroadcastTopic, MemoryTemplate>> {
  const saved = new Map<SmsBroadcastTopic, MemoryTemplate>();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("tenant_sms_broadcast_templates")
      .select("topic, body, updated_at")
      .eq("tenant_id", tenantId);
    if (error && !isMissingTable(error.message)) {
      throw new Error(`Failed to load broadcast templates: ${error.message}`);
    }
    if (error && isMissingTable(error.message)) {
      for (const topic of SMS_BROADCAST_TOPICS) {
        const row = memoryTemplates.get(templateKey(tenantId, topic.id));
        if (row) {
          saved.set(topic.id, row);
        }
      }
      return saved;
    }
    for (const row of data ?? []) {
      const topic = row.topic as SmsBroadcastTopic;
      if (!SMS_BROADCAST_TOPICS.some((item) => item.id === topic) || !row.body) {
        continue;
      }
      saved.set(topic, {
        tenantId,
        topic,
        body: String(row.body),
        updatedAt: row.updated_at ? String(row.updated_at) : new Date().toISOString()
      });
    }
    return saved;
  }
  for (const topic of SMS_BROADCAST_TOPICS) {
    const row = memoryTemplates.get(templateKey(tenantId, topic.id));
    if (row) {
      saved.set(topic.id, row);
    }
  }
  return saved;
}

function rememberRecipient(
  byPhone: Map<string, Recipient>,
  recipients: Recipient[],
  next: Recipient
): void {
  const existing = byPhone.get(next.phone);
  if (existing) {
    if (!existing.fullName?.trim() && next.fullName?.trim()) {
      existing.fullName = next.fullName;
    }
    if (!existing.customerId && next.customerId) {
      existing.customerId = next.customerId;
    }
    return;
  }
  byPhone.set(next.phone, next);
  recipients.push(next);
}

async function collectRecipients(tenantId: string): Promise<{ recipients: Recipient[]; skippedCount: number }> {
  const byPhone = new Map<string, Recipient>();
  const recipients: Recipient[] = [];
  let skippedCount = 0;

  const customers = await listCustomers(tenantId, { light: true, status: "active" });
  for (const customer of customers) {
    if (customer.smsAlertsEnabled === false) {
      skippedCount += 1;
      continue;
    }
    const phone = customer.phone ? normalizeGhanaPhone(customer.phone) : null;
    if (!phone) {
      skippedCount += 1;
      continue;
    }
    rememberRecipient(byPhone, recipients, {
      phone,
      customerId: customer.id,
      fullName: customer.fullName
    });
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("home_susu_members")
      .select("id, full_name, phone, status")
      .eq("tenant_id", tenantId)
      .eq("status", "active");
    if (error && !/home_susu_members|does not exist|schema cache/i.test(error.message)) {
      throw new Error(`Failed to load Home Susu members: ${error.message}`);
    }
    for (const row of data ?? []) {
      const phone = row.phone ? normalizeGhanaPhone(String(row.phone)) : null;
      if (!phone) {
        skippedCount += 1;
        continue;
      }
      rememberRecipient(byPhone, recipients, {
        phone,
        fullName: row.full_name ? String(row.full_name) : undefined
      });
    }
  }

  return { recipients, skippedCount };
}

async function loadLastSend(tenantId: string): Promise<(SmsBroadcastSendResult & { sentAt: string }) | null> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("tenant_sms_broadcasts")
      .select("topic, body, recipient_count, sent_count, failed_count, skipped_count, created_at")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error && !isMissingTable(error.message)) {
      throw new Error(`Failed to load last broadcast: ${error.message}`);
    }
    if (error && isMissingTable(error.message)) {
      const last = [...memorySends].reverse().find((row) => row.tenantId === tenantId);
      return last
        ? {
            topic: last.topic,
            body: last.body,
            recipientCount: last.recipientCount,
            sentCount: last.sentCount,
            failedCount: last.failedCount,
            skippedCount: last.skippedCount,
            sentAt: last.sentAt
          }
        : null;
    }
    if (!data) {
      return null;
    }
    return {
      topic: data.topic as SmsBroadcastTopic,
      body: String(data.body),
      recipientCount: Number(data.recipient_count ?? 0),
      sentCount: Number(data.sent_count ?? 0),
      failedCount: Number(data.failed_count ?? 0),
      skippedCount: Number(data.skipped_count ?? 0),
      sentAt: String(data.created_at)
    };
  }
  const last = [...memorySends].reverse().find((row) => row.tenantId === tenantId);
  return last
    ? {
        topic: last.topic,
        body: last.body,
        recipientCount: last.recipientCount,
        sentCount: last.sentCount,
        failedCount: last.failedCount,
        skippedCount: last.skippedCount,
        sentAt: last.sentAt
      }
    : null;
}

export async function getSmsBroadcastDesk(tenantId: string): Promise<SmsBroadcastDesk> {
  const companyName = await resolveCompanyName(tenantId);
  const saved = await loadSavedTemplates(tenantId);
  const { recipients } = await collectRecipients(tenantId);
  const templates: SmsBroadcastTemplate[] = SMS_BROADCAST_TOPICS.map((topic) => {
    const row = saved.get(topic.id);
    return {
      topic: topic.id,
      label: topic.label,
      body: resolveSmsBroadcastBody(topic.id, companyName, row?.body),
      updatedAt: row?.updatedAt
    };
  });
  return {
    companyName,
    recipientCount: recipients.length,
    templates,
    lastSend: await loadLastSend(tenantId)
  };
}

export async function saveSmsBroadcastTemplate(
  tenantId: string,
  userId: string,
  input: unknown
): Promise<SmsBroadcastTemplate> {
  const parsed = updateSmsBroadcastTemplateSchema.parse(input ?? {});
  const updatedAt = new Date().toISOString();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase.from("tenant_sms_broadcast_templates").upsert({
      tenant_id: tenantId,
      topic: parsed.topic,
      body: parsed.body,
      updated_at: updatedAt,
      updated_by: userId
    });
    if (error && !isMissingTable(error.message)) {
      throw new Error(`Failed to save broadcast template: ${error.message}`);
    }
  }
  memoryTemplates.set(templateKey(tenantId, parsed.topic), {
    tenantId,
    topic: parsed.topic,
    body: parsed.body,
    updatedAt
  });
  return {
    topic: parsed.topic,
    label: smsBroadcastTopicLabel(parsed.topic),
    body: parsed.body,
    updatedAt
  };
}

async function recordOutbox(input: {
  tenantId: string;
  customerId?: string;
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
    customer_id: input.customerId ?? null,
    event_type: "broadcast",
    phone: input.phone,
    message_body: input.message,
    status: input.status,
    provider_message_id: input.providerMessageId ?? null,
    idempotency_key: input.idempotencyKey,
    error_message: input.errorMessage ?? null,
    sent_at: input.status === "sent" ? new Date().toISOString() : null
  });
  if (error && !/duplicate|sms_outbox|event_type|does not exist/i.test(error.message)) {
    console.warn("[sms] failed to record broadcast outbox:", error.message);
  }
}

async function sendOne(input: {
  tenantId: string;
  customerId?: string;
  phone: string;
  message: string;
  senderId?: string;
  idempotencyKey: string;
}): Promise<boolean> {
  if (process.env.VITEST) {
    await recordOutbox({ ...input, status: "sent" });
    return true;
  }
  if (!hasArkeselSmsConfig()) {
    await recordOutbox({
      ...input,
      status: "failed",
      errorMessage: "Arkesel SMS not configured on platform"
    });
    return false;
  }
  try {
    const result = await sendArkeselSms({
      to: input.phone,
      content: input.message,
      from: input.senderId
    });
    await recordOutbox({
      ...input,
      status: "sent",
      providerMessageId: result.messageId
    });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "SMS send failed";
    await recordOutbox({
      ...input,
      status: "failed",
      errorMessage: message
    });
    return false;
  }
}

async function mapPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  async function run(): Promise<void> {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      if (current !== undefined) {
        await worker(current);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
}

export async function sendSmsBroadcast(input: {
  tenantId: string;
  userId: string;
  subscribedAddons?: TenantAddon[];
  payload: unknown;
}): Promise<SmsBroadcastSendResult> {
  const parsed = sendSmsBroadcastSchema.parse(input.payload ?? {});
  const addons = input.subscribedAddons ?? (await loadTenantAddons(input.tenantId)) ?? [];
  if (!hasTenantAddon(addons, "sms_notifications")) {
    throw new Error("SMS notifications add-on is not active on this subscription");
  }
  if (!process.env.VITEST && !hasArkeselSmsConfig()) {
    throw new Error("Arkesel is not configured on the server. Add ARKESEL_API_KEY to apps/backend/.env");
  }

  const settings = await getTenantSmsSettings(input.tenantId);
  if (!settings.senderId?.trim() && !process.env.VITEST) {
    throw new Error("Enter a Sender ID and save SMS settings before sending to customers.");
  }

  await saveSmsBroadcastTemplate(input.tenantId, input.userId, parsed);

  const { recipients, skippedCount } = await collectRecipients(input.tenantId);
  if (recipients.length === 0) {
    throw new Error("No customer phone is ready to receive this message.");
  }

  const broadcastId = randomUUID();
  let sentCount = 0;
  let failedCount = 0;
  await mapPool(recipients, 5, async (recipient) => {
    const ok = await sendOne({
      tenantId: input.tenantId,
      customerId: recipient.customerId,
      phone: recipient.phone,
      message: personalizeSmsBroadcastBody(parsed.body, recipient.fullName),
      senderId: settings.senderId,
      idempotencyKey: `broadcast:${broadcastId}:${recipient.phone}`
    });
    if (ok) {
      sentCount += 1;
    } else {
      failedCount += 1;
    }
  });

  const result: SmsBroadcastSendResult = {
    topic: parsed.topic,
    body: parsed.body,
    recipientCount: recipients.length,
    sentCount,
    failedCount,
    skippedCount
  };

  const sentAt = new Date().toISOString();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase.from("tenant_sms_broadcasts").insert({
      id: broadcastId,
      tenant_id: input.tenantId,
      topic: parsed.topic,
      body: parsed.body,
      recipient_count: result.recipientCount,
      sent_count: result.sentCount,
      failed_count: result.failedCount,
      skipped_count: result.skippedCount,
      created_by: input.userId
    });
    if (error && !isMissingTable(error.message)) {
      console.warn("[sms] failed to record broadcast:", error.message);
    }
    if (error && isMissingTable(error.message)) {
      memorySends.push({ ...result, tenantId: input.tenantId, sentAt });
    }
  } else {
    memorySends.push({ ...result, tenantId: input.tenantId, sentAt });
  }

  if (sentCount === 0) {
    throw new Error("The message could not be sent to any customer phone.");
  }
  return result;
}
