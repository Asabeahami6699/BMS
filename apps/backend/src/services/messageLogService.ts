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
  remaining?: number;
  errors: Array<{ id: string; recipient: string; error: string }>;
};

export type MessageLogStatusFilter =
  | "all"
  | "unsent"
  | "unverified_v1"
  | "pending"
  | "sent"
  | "failed"
  | "logged";

export type MessageLogQuery = {
  limit?: number;
  before?: string;
  from?: string;
  to?: string;
  status?: MessageLogStatusFilter;
  channel?: "all" | "sms" | "email";
  q?: string;
};

export type MessageLogCounts = {
  failed: number;
  unverifiedV1: number;
  pending: number;
  logged: number;
  totalUnsent: number;
};

export type MessageLogResponse = {
  items: MessageLogItem[];
  storageReady: boolean;
  hasMore: boolean;
  nextBefore?: string;
  counts?: MessageLogCounts;
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const BULK_RETRY_LIMIT = 20;
const BULK_RESEND_UNSENT_LIMIT = 100;
const BULK_RETRY_CONCURRENCY = 4;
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

type NormalizedLogQuery = {
  limit: number;
  beforeIso?: string;
  fromIso?: string;
  toIso?: string;
  status?: Exclude<MessageLogStatusFilter, "all">;
  channel: "all" | "sms" | "email";
  q?: string;
};

function parseDateBound(raw: string | undefined, endOfDay: boolean): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T${endOfDay ? "23:59:59.999Z" : "00:00:00.000Z"}`;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function normalizeQuery(query?: MessageLogQuery): NormalizedLogQuery {
  const rawLimit = Number(query?.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(10, Math.min(MAX_LIMIT, Math.trunc(rawLimit)))
    : DEFAULT_LIMIT;
  const beforeMs = query?.before ? Date.parse(query.before) : NaN;
  const beforeIso = Number.isFinite(beforeMs) ? new Date(beforeMs).toISOString() : undefined;
  const fromIso = parseDateBound(query?.from, false);
  const toIso = parseDateBound(query?.to, true);
  const status =
    query?.status && query.status !== "all" ? query.status : undefined;
  const channel =
    query?.channel === "sms" || query?.channel === "email" ? query.channel : "all";
  const q = query?.q?.trim() ? query.q.trim().slice(0, 80) : undefined;
  return { limit, beforeIso, fromIso, toIso, status, channel, q };
}

function sanitizePostgrestPattern(q: string): string {
  // Escape characters that break PostgREST `.or(...)` syntax
  return q.replace(/[,()]/g, " ").replace(/[%*]/g, "").trim();
}

async function matchingCustomerIdsForSearch(
  tenantId: string,
  searchTerm: string
): Promise<string[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase || !searchTerm) return [];
  const { data, error } = await supabase
    .from("customers")
    .select("id")
    .eq("tenant_id", tenantId)
    .ilike("full_name", `%${searchTerm}%`)
    .limit(50);
  if (error || !data) return [];
  return (data as RawRow[])
    .map((row) => (typeof row.id === "string" ? row.id : ""))
    .filter(Boolean);
}

async function readOutbox(
  channel: "sms" | "email",
  tenantId: string,
  query: NormalizedLogQuery,
  matchedCustomerIds: string[]
): Promise<{ data: unknown[] | null; error: { message: string } | null }> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return { data: null, error: { message: "database client is not configured" } };
  }

  if (channel === "email" && query.status === "unverified_v1") {
    return { data: [], error: null };
  }

  const fetchLimit = query.limit + 1;
  const columns =
    channel === "sms"
      ? "id, customer_id, event_type, phone, message_body, status, error_message, provider_message_id, created_at, sent_at"
      : "id, customer_id, event_type, to_email, subject, message_body, status, error_message, created_at, sent_at";

  const buildBase = () => {
    let builder = supabase
      .from(channel === "sms" ? "sms_outbox" : "email_outbox")
      .select(columns)
      .eq("tenant_id", tenantId);

    if (query.beforeIso) {
      builder = builder.lt("created_at", query.beforeIso);
    }
    if (query.fromIso) {
      builder = builder.gte("created_at", query.fromIso);
    }
    if (query.toIso) {
      builder = builder.lte("created_at", query.toIso);
    }
    if (query.q) {
      const safe = sanitizePostgrestPattern(query.q);
      if (safe) {
        const clauses =
          channel === "sms"
            ? [`phone.ilike.%${safe}%`, `message_body.ilike.%${safe}%`]
            : [
                `to_email.ilike.%${safe}%`,
                `subject.ilike.%${safe}%`,
                `message_body.ilike.%${safe}%`
              ];
        if (matchedCustomerIds.length > 0) {
          clauses.push(`customer_id.in.(${matchedCustomerIds.join(",")})`);
        }
        builder = builder.or(clauses.join(","));
      }
    }
    return builder;
  };

  if (query.status === "unsent") {
    if (channel === "sms") {
      // Run two separate filtered queries so `.or(...)` search clauses never collide
      const [failedOrPending, unverifiedV1] = await Promise.all([
        buildBase()
          .in("status", ["failed", "pending"])
          .order("created_at", { ascending: false })
          .limit(fetchLimit),
        buildBase()
          .eq("status", "sent")
          .like("provider_message_id", "v1:%")
          .order("created_at", { ascending: false })
          .limit(fetchLimit)
      ]);
      if (failedOrPending.error) {
        return { data: null, error: failedOrPending.error };
      }
      if (unverifiedV1.error) {
        return { data: null, error: unverifiedV1.error };
      }
      const seen = new Set<string>();
      const merged: RawRow[] = [];
      for (const row of [...(failedOrPending.data ?? []), ...(unverifiedV1.data ?? [])] as RawRow[]) {
        const id = typeof row.id === "string" ? row.id : "";
        if (id && !seen.has(id)) {
          seen.add(id);
          merged.push(row);
        }
      }
      merged.sort(
        (a, b) => Date.parse(String(b.created_at ?? "")) - Date.parse(String(a.created_at ?? ""))
      );
      return { data: merged.slice(0, fetchLimit), error: null };
    }
    const result = await buildBase()
      .in("status", ["failed", "pending", "logged"])
      .order("created_at", { ascending: false })
      .limit(fetchLimit);
    return { data: result.data, error: result.error };
  }

  let builder = buildBase();
  if (query.status === "unverified_v1") {
    builder = builder.eq("status", "sent").like("provider_message_id", "v1:%");
  } else if (query.status) {
    builder = builder.eq("status", query.status);
  }

  const result = await builder.order("created_at", { ascending: false }).limit(fetchLimit);
  return { data: result.data, error: result.error };
}

async function loadMessageLogCounts(
  tenantId: string,
  wantSms: boolean,
  wantEmail: boolean,
  query: Pick<NormalizedLogQuery, "fromIso" | "toIso">
): Promise<MessageLogCounts> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return { failed: 0, unverifiedV1: 0, pending: 0, logged: 0, totalUnsent: 0 };
  }

  const countOutbox = async (
    table: "sms_outbox" | "email_outbox",
    status: "failed" | "pending" | "logged" | "sent",
    v1Only = false
  ): Promise<number> => {
    let builder = supabase
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("status", status);
    if (v1Only) {
      builder = builder.like("provider_message_id", "v1:%");
    }
    if (query.fromIso) {
      builder = builder.gte("created_at", query.fromIso);
    }
    if (query.toIso) {
      builder = builder.lte("created_at", query.toIso);
    }
    const { count, error } = await builder;
    if (error) {
      return 0;
    }
    return Number(count ?? 0);
  };

  const [smsFailed, smsPending, smsUnverifiedV1, emailFailed, emailPending, emailLogged] =
    await Promise.all([
      wantSms ? countOutbox("sms_outbox", "failed") : Promise.resolve(0),
      wantSms ? countOutbox("sms_outbox", "pending") : Promise.resolve(0),
      wantSms ? countOutbox("sms_outbox", "sent", true) : Promise.resolve(0),
      wantEmail ? countOutbox("email_outbox", "failed") : Promise.resolve(0),
      wantEmail ? countOutbox("email_outbox", "pending") : Promise.resolve(0),
      wantEmail ? countOutbox("email_outbox", "logged") : Promise.resolve(0)
    ]);

  const failed = smsFailed + emailFailed;
  const pending = smsPending + emailPending;
  const unverifiedV1 = smsUnverifiedV1;
  const logged = emailLogged;
  return {
    failed,
    unverifiedV1,
    pending,
    logged,
    totalUnsent: failed + unverifiedV1 + pending + logged
  };
}

async function loadChannel(
  tenantId: string,
  channel: "sms" | "email",
  query: NormalizedLogQuery,
  matchedCustomerIds: string[]
): Promise<{ rows: RawRow[]; ready: boolean }> {
  if (!getSupabaseAdminClient()) {
    return { rows: [], ready: false };
  }
  const { data, error } = await readOutbox(channel, tenantId, query, matchedCustomerIds);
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
  addons: TenantAddon[] | undefined,
  rawQuery?: MessageLogQuery
): Promise<MessageLogResponse> {
  const query = normalizeQuery(rawQuery);
  const wantSms =
    hasTenantAddon(addons, "sms_notifications") &&
    (query.channel === "all" || query.channel === "sms");
  const wantEmail =
    hasTenantAddon(addons, "email_notifications") &&
    (query.channel === "all" || query.channel === "email");
  if (!wantSms && !wantEmail) {
    return { items: [], storageReady: true, hasMore: false };
  }

  const matchedCustomerIds = query.q
    ? await matchingCustomerIdsForSearch(tenantId, sanitizePostgrestPattern(query.q))
    : [];

  const loaded = await Promise.all([
    wantSms
      ? loadChannel(tenantId, "sms", query, matchedCustomerIds)
      : Promise.resolve({ rows: [], ready: true }),
    wantEmail
      ? loadChannel(tenantId, "email", query, matchedCustomerIds)
      : Promise.resolve({ rows: [], ready: true })
  ]);
  const sms = loaded[0];
  const email = loaded[1];

  // Reconcile delivery status only on the rows we will actually return (avoid extra work on the +1 lookahead row)
  const combinedPreview = [
    ...sms.rows.map((row) => ({ channel: "sms" as const, row })),
    ...email.rows.map((row) => ({ channel: "email" as const, row }))
  ].sort(
    (a, b) =>
      Date.parse(String(b.row.created_at ?? "")) - Date.parse(String(a.row.created_at ?? ""))
  );

  const hasMore = combinedPreview.length > query.limit;
  const pageEntries = combinedPreview.slice(0, query.limit);
  const pageSmsRows = pageEntries.filter((e) => e.channel === "sms").map((e) => e.row);

  const [smsReports, names, counts] = await Promise.all([
    wantSms && pageSmsRows.length > 0
      ? reconcileSmsDeliveryStatus(tenantId, pageSmsRows)
      : Promise.resolve(new Map<string, ArkeselDeliveryReportEntry>()),
    customerNames(
      tenantId,
      [
        ...new Set(
          pageEntries
            .map((e) => (typeof e.row.customer_id === "string" ? e.row.customer_id : ""))
            .filter(Boolean)
        )
      ]
    ),
    loadMessageLogCounts(tenantId, wantSms, wantEmail, {
      fromIso: query.fromIso,
      toIso: query.toIso
    })
  ]);

  const items = pageEntries
    .map((entry) => toItem(entry.channel, entry.row, names, smsReports))
    .filter((item): item is MessageLogItem => item !== null);

  const nextBefore = hasMore && items.length > 0 ? items[items.length - 1].createdAt : undefined;

  return {
    items,
    storageReady: (wantSms ? sms.ready : true) && (wantEmail ? email.ready : true),
    hasMore,
    nextBefore,
    counts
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
      .select("id, phone, message_body, status, provider_message_id")
      .eq("tenant_id", tenantId)
      .eq("id", parsed.rowId)
      .maybeSingle();

    if (error) {
      throw new Error(`Could not load SMS record: ${error.message}`);
    }
    if (!data) {
      throw new Error("Message not found");
    }
    const providerId =
      typeof data.provider_message_id === "string" ? data.provider_message_id.trim() : "";
    const isUnverifiedV1 = data.status === "sent" && providerId.startsWith("v1:");
    if (data.status !== "failed" && data.status !== "pending" && !isUnverifiedV1) {
      throw new Error("Only failed, pending, or unverified v1 messages can be retried");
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
  if (data.status !== "failed" && data.status !== "logged" && data.status !== "pending") {
    throw new Error("Only failed, pending, or undelivered messages can be retried");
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

/**
 * Resends all unsent/undelivered messages for the tenant:
 * - Failed SMS / Email
 * - Pending SMS / Email
 * - Logged-only Email
 * - Unverified legacy Arkesel v1 SMS (`provider_message_id LIKE 'v1:%'`)
 */
export async function retryAllUnsentMessages(
  tenantId: string,
  addons: TenantAddon[] | undefined,
  options?: { from?: string; to?: string; channel?: "all" | "sms" | "email"; limit?: number }
): Promise<RetryAllFailedResult> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Message storage is not configured on this server");
  }

  const channel =
    options?.channel === "sms" || options?.channel === "email" ? options.channel : "all";
  const wantSms =
    hasTenantAddon(addons, "sms_notifications") && (channel === "all" || channel === "sms");
  const wantEmail =
    hasTenantAddon(addons, "email_notifications") && (channel === "all" || channel === "email");
  const fromIso = parseDateBound(options?.from, false);
  const toIso = parseDateBound(options?.to, true);
  const maxBatch = Math.max(
    1,
    Math.min(
      BULK_RESEND_UNSENT_LIMIT,
      Number.isFinite(Number(options?.limit))
        ? Math.trunc(Number(options?.limit))
        : BULK_RESEND_UNSENT_LIMIT
    )
  );
  const fetchCap = maxBatch + 1;

  const targets: Array<{ id: string; recipient: string; createdAt: string }> = [];
  const seen = new Set<string>();
  const addTarget = (id: string, recipient: string, createdAt: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      targets.push({ id, recipient: recipient || "—", createdAt });
    }
  };

  if (wantSms) {
    const buildSms = () => {
      let b = supabase
        .from("sms_outbox")
        .select("id, phone, created_at")
        .eq("tenant_id", tenantId);
      if (fromIso) b = b.gte("created_at", fromIso);
      if (toIso) b = b.lte("created_at", toIso);
      return b;
    };
    const [failedOrPending, v1Rows] = await Promise.all([
      buildSms()
        .in("status", ["failed", "pending"])
        .order("created_at", { ascending: false })
        .limit(fetchCap),
      buildSms()
        .eq("status", "sent")
        .like("provider_message_id", "v1:%")
        .order("created_at", { ascending: false })
        .limit(fetchCap)
    ]);
    for (const row of [...(failedOrPending.data ?? []), ...(v1Rows.data ?? [])] as RawRow[]) {
      if (typeof row.id === "string") {
        addTarget(
          `sms:${row.id}`,
          String(row.phone ?? "").trim(),
          String(row.created_at ?? "")
        );
      }
    }
  }

  if (wantEmail) {
    let b = supabase
      .from("email_outbox")
      .select("id, to_email, created_at")
      .eq("tenant_id", tenantId)
      .in("status", ["failed", "pending", "logged"]);
    if (fromIso) b = b.gte("created_at", fromIso);
    if (toIso) b = b.lte("created_at", toIso);
    const { data } = await b.order("created_at", { ascending: false }).limit(fetchCap);
    for (const row of (data ?? []) as RawRow[]) {
      if (typeof row.id === "string") {
        addTarget(
          `email:${row.id}`,
          String(row.to_email ?? "").trim(),
          String(row.created_at ?? "")
        );
      }
    }
  }

  const sorted = targets.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const batch = sorted.slice(0, maxBatch);
  const remaining = Math.max(0, sorted.length - batch.length);

  let succeeded = 0;
  let failed = 0;
  const errors: Array<{ id: string; recipient: string; error: string }> = [];

  for (let i = 0; i < batch.length; i += BULK_RETRY_CONCURRENCY) {
    const chunk = batch.slice(i, i + BULK_RETRY_CONCURRENCY);
    await Promise.all(
      chunk.map(async (target) => {
        try {
          await retryMessageLogItem(tenantId, target.id, addons);
          succeeded += 1;
        } catch (err) {
          failed += 1;
          errors.push({
            id: target.id,
            recipient: target.recipient,
            error: err instanceof Error ? err.message : "Resend failed"
          });
        }
      })
    );
  }

  return {
    attempted: batch.length,
    succeeded,
    failed,
    remaining,
    errors
  };
}
