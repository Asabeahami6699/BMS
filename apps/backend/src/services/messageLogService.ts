import { hasTenantAddon, type TenantAddon } from "@bms/shared";
import { hasArkeselSmsConfig } from "../config/env.js";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import {
  fetchArkeselDeliveryReports,
  sendArkeselSms,
  type ArkeselDeliveryReportEntry,
  type ArkeselTransport
} from "./arkeselSmsProvider.js";
import { sendPlatformEmail } from "./emailProvider.js";
import { getTenantEmailSettings } from "./tenantEmailSettingsService.js";
import { getTenantSmsSettings } from "./tenantSmsSettingsService.js";

export type MessageLogItem = {
  id: string;
  channel: "sms" | "email";
  eventType: string;
  recipient: string;
  customerName?: string;
  status: "pending" | "sent" | "failed" | "logged";
  deliveryStatus?: "delivered" | "submitted" | "sent_v1";
  errorMessage?: string;
  preview: string;
  createdAt: string;
};

export type RetryMessageResult = {
  id: string;
  channel: "sms" | "email";
  recipient: string;
  status: "sent" | "logged";
  transport?: ArkeselTransport;
  messageId?: string;
};

export type RetryAllFailedResult = {
  attempted: number;
  succeeded: number;
  failed: number;
  errors: Array<{ id: string; recipient: string; error: string }>;
};

const LIMIT = 40;
const BULK_RETRY_LIMIT = 20;
/** Only mark a missing v2 message as dropped once it is at least 45s old (avoid in-flight races). */
const MIN_AGE_FOR_MISSING_MS = 45_000;

function isMissingRelation(message: string): boolean {
  return /does not exist|schema cache|could not find the table/i.test(message);
}

function previewText(value: unknown): string {
  const flat = String(value ?? "").replace(/\s+/g, " ").trim();
  if (flat.length <= 140) {
    return flat;
  }
  return `${flat.slice(0, 137)}…`;
}

function asStatus(value: unknown): MessageLogItem["status"] {
  if (value === "sent" || value === "failed" || value === "pending" || value === "logged") {
    return value;
  }
  return "pending";
}

function parseCompositeId(itemId: string): { channel: "sms" | "email"; rowId: string } | null {
  const trimmed = itemId.trim();
  if (trimmed.startsWith("sms:")) {
    const rowId = trimmed.slice(4).trim();
    return rowId ? { channel: "sms", rowId } : null;
  }
  if (trimmed.startsWith("email:")) {
    const rowId = trimmed.slice(6).trim();
    return rowId ? { channel: "email", rowId } : null;
  }
  return null;
}

type RawRow = Record<string, unknown>;

async function readOutbox(
  channel: "sms" | "email",
  tenantId: string
): Promise<{ data: unknown[] | null; error: { message: string } | null }> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return { data: null, error: { message: "database client is not configured" } };
  }
  if (channel === "sms") {
    const result = await supabase
      .from("sms_outbox")
      .select(
        "id, customer_id, event_type, phone, message_body, status, error_message, provider_message_id, created_at, sent_at"
      )
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .limit(LIMIT);
    return { data: result.data, error: result.error };
  }
  const result = await supabase
    .from("email_outbox")
    .select(
      "id, customer_id, event_type, to_email, subject, message_body, status, error_message, created_at, sent_at"
    )
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(LIMIT);
  return { data: result.data, error: result.error };
}

async function loadChannel(
  tenantId: string,
  channel: "sms" | "email"
): Promise<{ rows: RawRow[]; ready: boolean }> {
  if (!getSupabaseAdminClient()) {
    return { rows: [], ready: false };
  }
  const { data, error } = await readOutbox(channel, tenantId);
  if (error) {
    if (isMissingRelation(error.message) || /not configured/i.test(error.message)) {
      return { rows: [], ready: false };
    }
    throw new Error(`Failed to load ${channel} message log: ${error.message}`);
  }
  return { rows: (data ?? []) as RawRow[], ready: true };
}

async function customerNames(tenantId: string, ids: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const supabase = getSupabaseAdminClient();
  if (!supabase || ids.length === 0) {
    return names;
  }
  const { data, error } = await supabase
    .from("customers")
    .select("id, full_name")
    .eq("tenant_id", tenantId)
    .in("id", ids);
  if (error || !data) {
    return names;
  }
  for (const row of data as RawRow[]) {
    const id = typeof row.id === "string" ? row.id : "";
    const name = typeof row.full_name === "string" ? row.full_name.trim() : "";
    if (id && name) {
      names.set(id, name);
    }
  }
  return names;
}

/**
 * Verifies recently-sent Arkesel v2 SMS rows against Arkesel's live delivery-report API.
 * If Arkesel dropped a message (`message does not exist`) or carrier delivery failed
 * (`NOT_DELIVERED` / `FAILED`), flips `sms_outbox.status` to `failed` with the real reason
 * so Message Logs never falsely show dropped messages as "Sent".
 */
async function reconcileSmsDeliveryStatus(
  tenantId: string,
  smsRows: RawRow[]
): Promise<Map<string, ArkeselDeliveryReportEntry>> {
  const idsToCheck: string[] = [];
  for (const row of smsRows) {
    if (row.status !== "sent") continue;
    const providerId =
      typeof row.provider_message_id === "string" ? row.provider_message_id.trim() : "";
    if (!providerId || providerId.startsWith("v1:")) continue;
    idsToCheck.push(providerId);
  }
  if (idsToCheck.length === 0) {
    return new Map();
  }

  const reports = await fetchArkeselDeliveryReports(idsToCheck);
  if (reports.size === 0) {
    return reports;
  }

  const supabase = getSupabaseAdminClient();
  const now = Date.now();
  const updates: PromiseLike<unknown>[] = [];

  for (const row of smsRows) {
    if (row.status !== "sent") continue;
    const rowId = typeof row.id === "string" ? row.id : "";
    const providerId =
      typeof row.provider_message_id === "string" ? row.provider_message_id.trim() : "";
    if (!rowId || !providerId) continue;
    const report = reports.get(providerId);
    if (!report) continue;

    // Prefer sent_at (which updates on retry) over created_at so freshly retried messages aren't prematurely marked missing.
    const refIso =
      typeof row.sent_at === "string" && row.sent_at
        ? row.sent_at
        : typeof row.created_at === "string"
          ? row.created_at
          : "";
    const sentMs = refIso ? Date.parse(refIso) : NaN;
    const ageMs = Number.isFinite(sentMs) ? now - sentMs : MIN_AGE_FOR_MISSING_MS;

    const shouldMarkFailed =
      report.state === "failed" ||
      (report.state === "missing" && ageMs >= MIN_AGE_FOR_MISSING_MS);

    if (shouldMarkFailed) {
      const errorMessage =
        report.detail ||
        (report.state === "missing"
          ? "Dropped by Arkesel gateway (message does not exist)"
          : "SMS delivery failed");
      row.status = "failed";
      row.error_message = errorMessage;

      if (supabase) {
        updates.push(
          supabase
            .from("sms_outbox")
            .update({ status: "failed", error_message: errorMessage })
            .eq("tenant_id", tenantId)
            .eq("id", rowId)
            .then(
              () => undefined,
              () => undefined
            )
        );
      }
    }
  }

  if (updates.length > 0) {
    await Promise.allSettled(updates);
  }

  return reports;
}

function toItem(
  channel: "sms" | "email",
  row: RawRow,
  names: Map<string, string>,
  smsReports: Map<string, ArkeselDeliveryReportEntry>
): MessageLogItem | null {
  const id = typeof row.id === "string" ? row.id : "";
  const createdAt = typeof row.created_at === "string" ? row.created_at : "";
  if (!id || !createdAt) {
    return null;
  }
  const customerId = typeof row.customer_id === "string" ? row.customer_id : "";
  const recipient =
    channel === "sms" ? String(row.phone ?? "").trim() : String(row.to_email ?? "").trim();
  const body = previewText(row.message_body);
  const subject = channel === "email" ? previewText(row.subject) : "";
  const errorMessage = typeof row.error_message === "string" ? row.error_message.trim() : "";
  const status = asStatus(row.status);

  let deliveryStatus: MessageLogItem["deliveryStatus"];
  if (channel === "sms" && status === "sent") {
    const providerId =
      typeof row.provider_message_id === "string" ? row.provider_message_id.trim() : "";
    if (providerId.startsWith("v1:")) {
      deliveryStatus = "sent_v1";
    } else if (providerId) {
      const rep = smsReports.get(providerId);
      if (rep?.state === "delivered") {
        deliveryStatus = "delivered";
      } else if (rep?.state === "submitted") {
        deliveryStatus = "submitted";
      }
    }
  }

  return {
    id: `${channel}:${id}`,
    channel,
    eventType: typeof row.event_type === "string" ? row.event_type : "test",
    recipient: recipient || "—",
    customerName: customerId ? names.get(customerId) : undefined,
    status,
    deliveryStatus,
    errorMessage: errorMessage || undefined,
    preview: subject && body ? `${subject} — ${body}` : body || subject,
    createdAt
  };
}

export async function listMessageLog(
  tenantId: string,
  addons: TenantAddon[] | undefined
): Promise<{ items: MessageLogItem[]; storageReady: boolean }> {
  const wantSms = hasTenantAddon(addons, "sms_notifications");
  const wantEmail = hasTenantAddon(addons, "email_notifications");
  if (!wantSms && !wantEmail) {
    return { items: [], storageReady: true };
  }

  const loaded = await Promise.all([
    wantSms ? loadChannel(tenantId, "sms") : Promise.resolve({ rows: [], ready: true }),
    wantEmail ? loadChannel(tenantId, "email") : Promise.resolve({ rows: [], ready: true })
  ]);
  const sms = loaded[0];
  const email = loaded[1];

  const [smsReports, names] = await Promise.all([
    wantSms && sms.rows.length > 0
      ? reconcileSmsDeliveryStatus(tenantId, sms.rows)
      : Promise.resolve(new Map<string, ArkeselDeliveryReportEntry>()),
    customerNames(
      tenantId,
      [
        ...new Set(
          [...sms.rows, ...email.rows]
            .map((row) => (typeof row.customer_id === "string" ? row.customer_id : ""))
            .filter(Boolean)
        )
      ]
    )
  ]);

  const items = [
    ...sms.rows.map((row) => toItem("sms", row, names, smsReports)),
    ...email.rows.map((row) => toItem("email", row, names, smsReports))
  ]
    .filter((item): item is MessageLogItem => item !== null)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, LIMIT);

  return {
    items,
    storageReady: (wantSms ? sms.ready : true) && (wantEmail ? email.ready : true)
  };
}

/**
 * Resends a single failed SMS or email outbox record and updates the outbox row in place.
 */
export async function retryMessageLogItem(
  tenantId: string,
  itemId: string,
  addons: TenantAddon[] | undefined
): Promise<RetryMessageResult> {
  const parsed = parseCompositeId(itemId);
  if (!parsed) {
    throw new Error("Invalid message ID");
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Message storage is not configured on this server");
  }

  if (parsed.channel === "sms") {
    if (!hasTenantAddon(addons, "sms_notifications")) {
      throw new Error("SMS notifications add-on is not active on this subscription");
    }
    if (!hasArkeselSmsConfig()) {
      throw new Error("Arkesel SMS is not configured on the server");
    }

    const { data, error } = await supabase
      .from("sms_outbox")
      .select("id, phone, message_body, status")
      .eq("tenant_id", tenantId)
      .eq("id", parsed.rowId)
      .maybeSingle();

    if (error) {
      throw new Error(`Could not load SMS record: ${error.message}`);
    }
    if (!data) {
      throw new Error("Message not found");
    }
    if (data.status !== "failed") {
      throw new Error("Only failed messages can be retried");
    }

    const phone = String(data.phone ?? "").trim();
    const body = String(data.message_body ?? "").trim();
    if (!phone || !body) {
      throw new Error("SMS record is missing recipient phone or message body");
    }

    const settings = await getTenantSmsSettings(tenantId);
    try {
      const result = await sendArkeselSms({
        to: phone,
        content: body,
        from: settings.senderId
      });

      const { error: updateError } = await supabase
        .from("sms_outbox")
        .update({
          status: "sent",
          provider_message_id: result.messageId ?? null,
          error_message: null,
          sent_at: new Date().toISOString()
        })
        .eq("tenant_id", tenantId)
        .eq("id", parsed.rowId);

      if (updateError) {
        console.warn("[sms] retry succeeded but outbox update failed:", updateError.message);
      }

      return {
        id: `sms:${parsed.rowId}`,
        channel: "sms",
        recipient: phone,
        status: "sent",
        transport: result.transport,
        messageId: result.messageId
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : "SMS retry failed";
      await supabase
        .from("sms_outbox")
        .update({
          status: "failed",
          error_message: message
        })
        .eq("tenant_id", tenantId)
        .eq("id", parsed.rowId);
      throw new Error(message);
    }
  }

  // Email retry
  if (!hasTenantAddon(addons, "email_notifications")) {
    throw new Error("Email notifications add-on is not active on this subscription");
  }

  const { data, error } = await supabase
    .from("email_outbox")
    .select("id, to_email, subject, message_body, status")
    .eq("tenant_id", tenantId)
    .eq("id", parsed.rowId)
    .maybeSingle();

  if (error) {
    throw new Error(`Could not load email record: ${error.message}`);
  }
  if (!data) {
    throw new Error("Message not found");
  }
  if (data.status !== "failed" && data.status !== "logged") {
    throw new Error("Only failed or undelivered messages can be retried");
  }

  const toEmail = String(data.to_email ?? "").trim();
  const subject = String(data.subject ?? "").trim();
  const body = String(data.message_body ?? "").trim();
  if (!toEmail || !body) {
    throw new Error("Email record is missing recipient address or message body");
  }

  const settings = await getTenantEmailSettings(tenantId);
  try {
    const result = await sendPlatformEmail({
      to: toEmail,
      subject: subject || "Account Notification",
      text: body,
      fromName: settings.fromName,
      replyTo: settings.replyToEmail
    });

    const nextStatus: "sent" | "logged" = result.mode === "console" ? "logged" : "sent";
    const { error: updateError } = await supabase
      .from("email_outbox")
      .update({
        status: nextStatus,
        error_message: null,
        sent_at: new Date().toISOString()
      })
      .eq("tenant_id", tenantId)
      .eq("id", parsed.rowId);

    if (updateError) {
      console.warn("[email] retry succeeded but outbox update failed:", updateError.message);
    }

    return {
      id: `email:${parsed.rowId}`,
      channel: "email",
      recipient: toEmail,
      status: nextStatus
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Email retry failed";
    await supabase
      .from("email_outbox")
      .update({
        status: "failed",
        error_message: message
      })
      .eq("tenant_id", tenantId)
      .eq("id", parsed.rowId);
    throw new Error(message);
  }
}

/**
 * Retries up to 20 most recent failed messages for the tenant across enabled channels.
 */
export async function retryAllFailedMessages(
  tenantId: string,
  addons: TenantAddon[] | undefined
): Promise<RetryAllFailedResult> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Message storage is not configured on this server");
  }

  const wantSms = hasTenantAddon(addons, "sms_notifications");
  const wantEmail = hasTenantAddon(addons, "email_notifications");
  const targets: Array<{ id: string; recipient: string; createdAt: string }> = [];

  if (wantSms) {
    const { data } = await supabase
      .from("sms_outbox")
      .select("id, phone, created_at")
      .eq("tenant_id", tenantId)
      .eq("status", "failed")
      .order("created_at", { ascending: false })
      .limit(BULK_RETRY_LIMIT);
    for (const row of (data ?? []) as RawRow[]) {
      if (typeof row.id === "string") {
        targets.push({
          id: `sms:${row.id}`,
          recipient: String(row.phone ?? "").trim() || "—",
          createdAt: String(row.created_at ?? "")
        });
      }
    }
  }

  if (wantEmail) {
    const { data } = await supabase
      .from("email_outbox")
      .select("id, to_email, created_at")
      .eq("tenant_id", tenantId)
      .eq("status", "failed")
      .order("created_at", { ascending: false })
      .limit(BULK_RETRY_LIMIT);
    for (const row of (data ?? []) as RawRow[]) {
      if (typeof row.id === "string") {
        targets.push({
          id: `email:${row.id}`,
          recipient: String(row.to_email ?? "").trim() || "—",
          createdAt: String(row.created_at ?? "")
        });
      }
    }
  }

  const batch = targets
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, BULK_RETRY_LIMIT);

  let succeeded = 0;
  let failed = 0;
  const errors: Array<{ id: string; recipient: string; error: string }> = [];

  for (const target of batch) {
    try {
      await retryMessageLogItem(tenantId, target.id, addons);
      succeeded += 1;
    } catch (err) {
      failed += 1;
      errors.push({
        id: target.id,
        recipient: target.recipient,
        error: err instanceof Error ? err.message : "Retry failed"
      });
    }
  }

  return {
    attempted: batch.length,
    succeeded,
    failed,
    errors
  };
}
