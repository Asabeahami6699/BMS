import {
  ARKESEL_SMS_PLANS,
  arkeselBundleExpiresAt,
  arkeselUnitPriceGhs,
  arkeselUsageCostGhs,
  countSmsUnits,
  getArkeselSmsPlan,
  type ArkeselSmsPlan
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { collectSupabasePages } from "../lib/supabasePages.js";
import { listPlatformTenants } from "./authService.js";

async function loadTenantLabel(tenantId: string): Promise<{ name: string; subdomain: string | null }> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return { name: tenantId, subdomain: null };
  }
  const { data } = await supabase
    .from("tenants")
    .select("name, subdomain")
    .eq("id", tenantId)
    .maybeSingle();
  return {
    name: typeof data?.name === "string" && data.name.trim() ? data.name : tenantId,
    subdomain: typeof data?.subdomain === "string" ? data.subdomain : null
  };
}

export type SmsUsageWindow = {
  messages: number;
  units: number;
  costGhs: number | null;
};

export type SmsBundleSnapshot = {
  plan: ArkeselSmsPlan;
  purchasedAt: string;
  expiresAt: string | null;
  messagesPurchased: number;
  amountGhs: number;
  unitPriceGhs: number;
  usedUnits: number;
  remainingUnits: number;
};

export type TenantSmsUsage = {
  tenantId: string;
  tenantName: string;
  subdomain: string | null;
  thisMonth: SmsUsageWindow;
  sinceBundle: SmsUsageWindow;
  allTime: SmsUsageWindow;
};

export type TenantSmsUsageResponse = {
  usage: TenantSmsUsage;
  bundle: SmsBundleSnapshot | null;
  plans: ArkeselSmsPlan[];
  storageReady: boolean;
};

export type PlatformSmsUsageResponse = {
  bundle: SmsBundleSnapshot | null;
  totals: {
    thisMonth: SmsUsageWindow;
    sinceBundle: SmsUsageWindow;
    allTime: SmsUsageWindow;
  };
  tenants: TenantSmsUsage[];
  plans: ArkeselSmsPlan[];
  storageReady: boolean;
};

type OutboxRow = {
  tenant_id: string;
  message_body: string | null;
  status: string | null;
  provider_message_id: string | null;
  created_at: string;
  sent_at: string | null;
};

/** Notification-log rows that Arkesel accepted. Later carrier failures still used credit. */
export function smsLogRowCountsAsUsage(row: {
  status?: string | null;
  provider_message_id?: string | null;
  sent_at?: string | null;
}): boolean {
  if (row.status === "sent") {
    return true;
  }
  if (row.status !== "failed") {
    return false;
  }
  return Boolean(row.provider_message_id?.trim() || row.sent_at);
}

type BundleRow = {
  plan_id: string;
  purchased_at: string;
  messages_purchased: number;
  amount_ghs: number | string;
  expires_at: string | null;
};

type TenantCount = {
  messages: number;
  units: number;
};

const memoryBundle: { row: BundleRow | null } = { row: null };

function monthStartIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

function rowTime(row: OutboxRow): string {
  return row.sent_at || row.created_at;
}

function emptyCount(): TenantCount {
  return { messages: 0, units: 0 };
}

function addCount(target: TenantCount, units: number): void {
  target.messages += 1;
  target.units += units;
}

function windowOf(count: TenantCount, plan: ArkeselSmsPlan | null): SmsUsageWindow {
  return {
    messages: count.messages,
    units: count.units,
    costGhs: plan ? arkeselUsageCostGhs(count.units, plan) : null
  };
}

function isMissingBundleTable(message: string): boolean {
  return /platform_sms_bundle|does not exist|schema cache/i.test(message);
}

async function loadBundleRow(): Promise<{ row: BundleRow | null; storageReady: boolean }> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return { row: memoryBundle.row, storageReady: true };
  }
  const { data, error } = await supabase
    .from("platform_sms_bundle")
    .select("plan_id, purchased_at, messages_purchased, amount_ghs, expires_at")
    .eq("id", "current")
    .maybeSingle();
  if (error) {
    if (isMissingBundleTable(error.message)) {
      return { row: memoryBundle.row, storageReady: false };
    }
    throw new Error(`Failed to load SMS bundle: ${error.message}`);
  }
  return { row: (data as BundleRow | null) ?? null, storageReady: true };
}

async function loadNotificationLogSms(): Promise<OutboxRow[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return [];
  }
  const rows = await collectSupabasePages<OutboxRow>(async (from, to) => {
    const result = await supabase
      .from("sms_outbox")
      .select("tenant_id, message_body, status, provider_message_id, created_at, sent_at")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    return { data: (result.data as OutboxRow[] | null) ?? null, error: result.error };
  });
  return rows.filter(smsLogRowCountsAsUsage);
}

function bundleSnapshot(row: BundleRow | null, usedUnits: number): SmsBundleSnapshot | null {
  if (!row) {
    return null;
  }
  const plan = getArkeselSmsPlan(row.plan_id);
  if (!plan) {
    return null;
  }
  const purchased = Number(row.messages_purchased) || plan.messages;
  return {
    plan,
    purchasedAt: row.purchased_at,
    expiresAt: row.expires_at,
    messagesPurchased: purchased,
    amountGhs: Number(row.amount_ghs) || plan.amountGhs,
    unitPriceGhs: arkeselUnitPriceGhs(plan),
    usedUnits,
    remainingUnits: Math.max(0, purchased - usedUnits)
  };
}

async function aggregateUsage(): Promise<{
  byTenant: Map<string, { thisMonth: TenantCount; sinceBundle: TenantCount; allTime: TenantCount }>;
  bundle: SmsBundleSnapshot | null;
  storageReady: boolean;
  plan: ArkeselSmsPlan | null;
}> {
  const [{ row, storageReady }, sent] = await Promise.all([loadBundleRow(), loadNotificationLogSms()]);
  const plan = row ? getArkeselSmsPlan(row.plan_id) : null;
  const monthStart = monthStartIso();
  const bundleStart = row?.purchased_at ?? null;
  const byTenant = new Map<
    string,
    { thisMonth: TenantCount; sinceBundle: TenantCount; allTime: TenantCount }
  >();

  const bucket = (tenantId: string) => {
    const existing = byTenant.get(tenantId);
    if (existing) {
      return existing;
    }
    const created = { thisMonth: emptyCount(), sinceBundle: emptyCount(), allTime: emptyCount() };
    byTenant.set(tenantId, created);
    return created;
  };

  let usedSinceBundle = 0;
  for (const item of sent) {
    const units = countSmsUnits(item.message_body ?? "");
    const when = rowTime(item);
    const counts = bucket(item.tenant_id);
    addCount(counts.allTime, units);
    if (when >= monthStart) {
      addCount(counts.thisMonth, units);
    }
    if (!bundleStart || when >= bundleStart) {
      addCount(counts.sinceBundle, units);
      usedSinceBundle += units;
    }
  }

  return {
    byTenant,
    bundle: bundleSnapshot(row, usedSinceBundle),
    storageReady,
    plan
  };
}

function usageForTenant(
  tenantId: string,
  tenantName: string,
  subdomain: string | null,
  counts: { thisMonth: TenantCount; sinceBundle: TenantCount; allTime: TenantCount } | undefined,
  plan: ArkeselSmsPlan | null
): TenantSmsUsage {
  const safe = counts ?? { thisMonth: emptyCount(), sinceBundle: emptyCount(), allTime: emptyCount() };
  return {
    tenantId,
    tenantName,
    subdomain,
    thisMonth: windowOf(safe.thisMonth, plan),
    sinceBundle: windowOf(safe.sinceBundle, plan),
    allTime: windowOf(safe.allTime, plan)
  };
}

export async function getTenantSmsUsage(tenantId: string): Promise<TenantSmsUsageResponse> {
  const [aggregated, label] = await Promise.all([aggregateUsage(), loadTenantLabel(tenantId)]);
  return {
    usage: usageForTenant(
      tenantId,
      label.name,
      label.subdomain,
      aggregated.byTenant.get(tenantId),
      aggregated.plan
    ),
    bundle: aggregated.bundle,
    plans: ARKESEL_SMS_PLANS,
    storageReady: aggregated.storageReady
  };
}

export async function getPlatformSmsUsage(): Promise<PlatformSmsUsageResponse> {
  const [aggregated, tenants] = await Promise.all([aggregateUsage(), listPlatformTenants()]);
  const rows = tenants
    .map((tenant) =>
      usageForTenant(
        tenant.id,
        tenant.name,
        tenant.subdomain ?? null,
        aggregated.byTenant.get(tenant.id),
        aggregated.plan
      )
    )
    .sort((a, b) => b.sinceBundle.units - a.sinceBundle.units || a.tenantName.localeCompare(b.tenantName));

  const sum = (pick: (row: TenantSmsUsage) => SmsUsageWindow): SmsUsageWindow => {
    const messages = rows.reduce((total, row) => total + pick(row).messages, 0);
    const units = rows.reduce((total, row) => total + pick(row).units, 0);
    return {
      messages,
      units,
      costGhs: aggregated.plan ? arkeselUsageCostGhs(units, aggregated.plan) : null
    };
  };

  return {
    bundle: aggregated.bundle,
    totals: {
      thisMonth: sum((row) => row.thisMonth),
      sinceBundle: sum((row) => row.sinceBundle),
      allTime: sum((row) => row.allTime)
    },
    tenants: rows,
    plans: ARKESEL_SMS_PLANS,
    storageReady: aggregated.storageReady
  };
}

export async function savePlatformSmsBundle(input: {
  planId: string;
  purchasedAt?: string;
  updatedBy?: string;
}): Promise<PlatformSmsUsageResponse> {
  const plan = getArkeselSmsPlan(input.planId);
  if (!plan) {
    throw new Error("Choose an Arkesel SMS bundle");
  }
  const purchasedAt = input.purchasedAt?.trim()
    ? new Date(input.purchasedAt).toISOString()
    : new Date().toISOString();
  if (Number.isNaN(new Date(purchasedAt).getTime())) {
    throw new Error("Enter a valid purchase date");
  }
  const row: BundleRow = {
    plan_id: plan.id,
    purchased_at: purchasedAt,
    messages_purchased: plan.messages,
    amount_ghs: plan.amountGhs,
    expires_at: arkeselBundleExpiresAt(purchasedAt, plan)
  };

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memoryBundle.row = row;
    return getPlatformSmsUsage();
  }

  const { error } = await supabase.from("platform_sms_bundle").upsert({
    id: "current",
    plan_id: row.plan_id,
    purchased_at: row.purchased_at,
    messages_purchased: row.messages_purchased,
    amount_ghs: row.amount_ghs,
    expires_at: row.expires_at,
    updated_at: new Date().toISOString(),
    updated_by: input.updatedBy ?? null
  });
  if (error) {
    if (isMissingBundleTable(error.message)) {
      throw new Error("SMS bundle storage is not installed yet. Apply migration 130_platform_sms_bundle.sql.");
    }
    throw new Error(`Failed to save SMS bundle: ${error.message}`);
  }
  memoryBundle.row = row;
  return getPlatformSmsUsage();
}
