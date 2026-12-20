import type {
  MobilizerActivityEvent,
  MobilizerActivityEventType,
  MobilizerActivityKpis,
  MobilizerActivityPeriod,
  MobilizerActivityReport,
  MobilizerDailyTrendPoint,
  MobilizerHourlyBucket,
  MobilizerPerformanceRow
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { collectSupabasePages } from "../lib/supabasePages.js";
import { listUsersByTenant } from "./authStore.js";
import { listBranches } from "./branchService.js";
import { listMemoryCollectionBatchesForTenant } from "./collectionBatchService.js";
import { listCustomers } from "./customerService.js";
import { listTransactions } from "./transactionService.js";

type ActivityActorContext = {
  userId: string;
  role: string;
  scopeType: "head_office" | "branch";
  branchId?: string;
};

export type MobilizerActivityQuery = {
  period?: string;
  date?: string;
  from?: string;
  to?: string;
  branchId?: string;
  agentId?: string;
  activityType?: string;
  limit?: number;
};

const MAX_TIMELINE_EVENTS = 600;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function parseIsoDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!ISO_DATE_RE.test(trimmed)) return null;
  const ms = Date.parse(`${trimmed}T00:00:00Z`);
  return Number.isFinite(ms) ? trimmed : null;
}

function formatDateFromUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDaysUtc(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return formatDateFromUtc(d);
}

function formatMonthLabel(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

function formatShortDate(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC"
  });
}

export function resolveActivityPeriod(query: MobilizerActivityQuery): {
  mode: MobilizerActivityPeriod;
  from: string;
  to: string;
  label: string;
} {
  const rawMode = String(query.period ?? "day").toLowerCase();
  const mode: MobilizerActivityPeriod =
    rawMode === "week" || rawMode === "month" || rawMode === "year" || rawMode === "custom"
      ? rawMode
      : "day";

  const anchor = parseIsoDate(query.date) ?? todayIsoDate();

  if (mode === "custom") {
    let from = parseIsoDate(query.from) ?? anchor;
    let to = parseIsoDate(query.to) ?? from;
    if (from > to) {
      [from, to] = [to, from];
    }
    const maxTo = addDaysUtc(from, 400);
    if (to > maxTo) {
      to = maxTo;
    }
    return {
      mode,
      from,
      to,
      label: from === to ? formatShortDate(from) : `${formatShortDate(from)} – ${formatShortDate(to)}`
    };
  }

  if (mode === "day") {
    return {
      mode,
      from: anchor,
      to: anchor,
      label: formatShortDate(anchor)
    };
  }

  if (mode === "week") {
    const d = new Date(`${anchor}T00:00:00Z`);
    const dayOfWeek = d.getUTCDay(); // 0=Sun..6=Sat
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const from = addDaysUtc(anchor, diffToMonday);
    const to = addDaysUtc(from, 6);
    return {
      mode,
      from,
      to,
      label: `Week of ${formatShortDate(from)} – ${formatShortDate(to)}`
    };
  }

  if (mode === "month") {
    const [yStr, mStr] = anchor.split("-");
    const year = Number(yStr);
    const monthIndex = Number(mStr) - 1;
    const first = new Date(Date.UTC(year, monthIndex, 1));
    const last = new Date(Date.UTC(year, monthIndex + 1, 0));
    const from = formatDateFromUtc(first);
    const to = formatDateFromUtc(last);
    return {
      mode,
      from,
      to,
      label: formatMonthLabel(from)
    };
  }

  // year
  const year = Number(anchor.slice(0, 4));
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  return {
    mode: "year",
    from,
    to,
    label: `Year ${year}`
  };
}

function isIgnorableTableError(message: string | undefined): boolean {
  if (!message) return false;
  return /does not exist|schema cache|could not find the table|relation .* does not exist/i.test(
    message
  );
}

function extractTimeHHmm(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "00:00";
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function extractHourUtc(iso: string): number {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 0;
  return d.getUTCHours();
}

export function hasRapidBurstOnDay(timestampsMs: number[]): boolean {
  if (timestampsMs.length < 5) return false;
  const sorted = [...timestampsMs].sort((a, b) => a - b);
  const windowMs = 15 * 60 * 1000;
  let maxInWindow = 0;
  let left = 0;
  for (let right = 0; right < sorted.length; right += 1) {
    while (sorted[right] - sorted[left] > windowMs) {
      left += 1;
    }
    const span = right - left + 1;
    if (span > maxInWindow) {
      maxInWindow = span;
    }
  }
  return maxInWindow / sorted.length >= 0.6;
}

type MobilizerInfo = {
  agentId: string;
  agentName: string;
  agentEmail: string;
  branchId: string | null;
  branchName: string | null;
};

type RawCustomerLite = {
  id: string;
  fullName: string;
  accountNumber?: string;
  accountType: string;
  status: string;
  branchId: string | null;
  createdByAgentId: string | null;
  assignedAgentId: string | null;
  initialDepositAmount: number;
  createdAt: string;
};

type RawBatch = {
  id: string;
  fieldAgentId: string;
  branchId: string | null;
  businessDate: string;
  status: string;
  batchNumber?: number;
  submittedAt: string | null;
  postedAt: string | null;
  createdAt: string;
};

type RawBatchLine = {
  id: string;
  batchId: string;
  customerId: string;
  amount: number;
  notes?: string;
  createdAt: string;
};

type RawWithdrawalTx = {
  id: string;
  customerId: string;
  amount: number;
  notes?: string;
  createdAt: string;
  executionStatus?: string;
};

type RawDisclosure = {
  id: string;
  customerId: string;
  fieldAgentId: string;
  requestType: string;
  status: string;
  withdrawalAmount: number | null;
  requestedAt: string;
  deliveredAt: string | null;
  requestReason: string | null;
};

type RawVariance = {
  id: string;
  fieldAgentId: string;
  businessDate: string;
  varianceType: string;
  varianceAmount: number;
  status: string;
  notes: string | null;
  createdAt: string;
};

type RawFieldAudit = {
  id: string;
  agentUserId: string;
  auditDate: string;
  customersVerified: number;
  passbooksChecked: number;
  discrepancyFound: boolean;
  notes: string | null;
  createdAt: string;
};

type RawAttendance = {
  id: string;
  userId: string;
  businessDate: string;
  checkIn: string | null;
  checkOut: string | null;
  status: string;
  createdAt: string;
};

type RawAuditLog = {
  id: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string | null;
  createdAt: string;
};

async function loadScopedMobilizers(
  tenantId: string,
  effectiveBranchId: string | undefined,
  branchNameById: Map<string, string>
): Promise<MobilizerInfo[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return listUsersByTenant(tenantId)
      .filter((u) => u.role === "field_agent")
      .filter((u) => !effectiveBranchId || u.branchId === effectiveBranchId)
      .map((u) => ({
        agentId: u.id,
        agentName: u.fullName?.trim() || u.email,
        agentEmail: u.email,
        branchId: u.branchId ?? null,
        branchName: u.branchId ? branchNameById.get(u.branchId) ?? null : null
      }))
      .sort((a, b) => a.agentName.localeCompare(b.agentName));
  }

  let q = supabase
    .from("users")
    .select("id, full_name, email, branch_id, role, status")
    .eq("tenant_id", tenantId)
    .eq("role", "field_agent");
  if (effectiveBranchId) {
    q = q.eq("branch_id", effectiveBranchId);
  }
  const { data, error } = await q;
  if (error) {
    throw new Error(`Failed to load mobilizers: ${error.message}`);
  }
  return (data ?? [])
    .map((r) => {
      const row = r as Record<string, unknown>;
      const branchId = row.branch_id ? String(row.branch_id) : null;
      const email = String(row.email ?? "");
      const fullName = String(row.full_name ?? "").trim() || email;
      return {
        agentId: String(row.id),
        agentName: fullName,
        agentEmail: email,
        branchId,
        branchName: branchId ? branchNameById.get(branchId) ?? null : null
      };
    })
    .sort((a, b) => a.agentName.localeCompare(b.agentName));
}

export async function getMobilizerActivityReport(
  tenantId: string,
  actor: ActivityActorContext,
  query: MobilizerActivityQuery
): Promise<MobilizerActivityReport> {
  const period = resolveActivityPeriod(query);
  const startIso = `${period.from}T00:00:00.000Z`;
  const endIso = `${period.to}T23:59:59.999Z`;

  const effectiveBranchId =
    actor.scopeType === "branch" && actor.branchId
      ? actor.branchId
      : query.branchId?.trim() || undefined;

  const branches = await listBranches(tenantId);
  const branchNameById = new Map<string, string>();
  for (const b of branches) {
    branchNameById.set(b.id, b.name);
  }

  const mobilizersList = await loadScopedMobilizers(tenantId, effectiveBranchId, branchNameById);
  const mobilizerById = new Map<string, MobilizerInfo>();
  for (const m of mobilizersList) {
    mobilizerById.set(m.agentId, m);
  }

  const requestedAgentId = query.agentId?.trim() || undefined;
  const selectedAgentId =
    requestedAgentId && mobilizerById.has(requestedAgentId) ? requestedAgentId : undefined;

  const emptyHourly: MobilizerHourlyBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    count: 0,
    amount: 0
  }));

  if (mobilizersList.length === 0) {
    return {
      period,
      kpis: {
        totalCollected: 0,
        collectionCount: 0,
        activeMobilizers: 0,
        totalMobilizers: 0,
        newAccountsCreated: 0,
        newAccountsActive: 0,
        newAccountsPending: 0,
        newAccountsRejected: 0,
        newAccountsInitialDeposits: 0,
        withdrawalsOnCreatedAccountsTotal: 0,
        withdrawalsOnCreatedAccountsCount: 0,
        netMobilization: 0,
        requestsCount: 0,
        varianceCount: 0,
        varianceTotal: 0,
        fieldAuditsCount: 0,
        auditDiscrepanciesCount: 0,
        rapidBurstMobilizers: 0,
        earliestCollectionTime: null,
        latestCollectionTime: null
      },
      hourlyDistribution: emptyHourly,
      dailyTrend: [],
      mobilizers: [],
      activities: [],
      activitiesTotalCount: 0,
      activitiesTruncated: false
    };
  }

  const agentIds = mobilizersList.map((m) => m.agentId);
  const supabase = getSupabaseAdminClient();

  let customers: RawCustomerLite[] = [];
  let batches: RawBatch[] = [];
  let batchLines: RawBatchLine[] = [];
  let withdrawalTxs: RawWithdrawalTx[] = [];
  let disclosures: RawDisclosure[] = [];
  let variances: RawVariance[] = [];
  let fieldAudits: RawFieldAudit[] = [];
  let attendanceRows: RawAttendance[] = [];
  let auditLogRows: RawAuditLog[] = [];

  if (supabase) {
    // 1) Fetch customers (created by or assigned to scoped mobilizers), batches, disclosures,
    //    variances, field audits, attendance, and audit logs in parallel.
    const [
      custCreatedRes,
      custAssignedRes,
      batchesRes,
      disclosuresRes,
      variancesRes,
      auditsRes,
      attendanceRes,
      auditLogsRes
    ] = await Promise.all([
      supabase
        .from("customers")
        .select(
          "id, full_name, account_number, account_type, status, home_branch_id, created_by_field_agent_id, assigned_field_agent_id, initial_deposit_amount, created_at"
        )
        .eq("tenant_id", tenantId)
        .in("created_by_field_agent_id", agentIds)
        .limit(5000),
      supabase
        .from("customers")
        .select(
          "id, full_name, account_number, account_type, status, home_branch_id, created_by_field_agent_id, assigned_field_agent_id, initial_deposit_amount, created_at"
        )
        .eq("tenant_id", tenantId)
        .in("assigned_field_agent_id", agentIds)
        .limit(5000),
      supabase
        .from("field_agent_collection_batches")
        .select(
          "id, field_agent_id, business_date, status, batch_sequence, submitted_at, posted_at, created_at"
        )
        .eq("tenant_id", tenantId)
        .in("field_agent_id", agentIds)
        .gte("business_date", period.from)
        .lte("business_date", period.to)
        .limit(3000),
      supabase
        .from("customer_balance_disclosures")
        .select(
          "id, customer_id, field_agent_id, request_type, status, withdrawal_amount, requested_at, agent_delivered_at, request_reason"
        )
        .eq("tenant_id", tenantId)
        .in("field_agent_id", agentIds)
        .gte("requested_at", startIso)
        .lte("requested_at", endIso)
        .limit(1000),
      supabase
        .from("field_agent_cash_variances")
        .select("id, field_agent_id, business_date, variance_type, variance_amount, status, notes, created_at")
        .eq("tenant_id", tenantId)
        .in("field_agent_id", agentIds)
        .gte("business_date", period.from)
        .lte("business_date", period.to)
        .limit(500),
      supabase
        .from("mobilizer_field_audits")
        .select(
          "id, agent_user_id, audit_date, customers_verified, passbooks_checked, discrepancy_found, notes, created_at"
        )
        .eq("tenant_id", tenantId)
        .in("agent_user_id", agentIds)
        .gte("audit_date", period.from)
        .lte("audit_date", period.to)
        .limit(500),
      supabase
        .from("hr_attendance_records")
        .select("id, user_id, business_date, check_in, check_out, status, created_at")
        .eq("tenant_id", tenantId)
        .in("user_id", agentIds)
        .gte("business_date", period.from)
        .lte("business_date", period.to)
        .limit(1000),
      supabase
        .from("audit_logs")
        .select("id, actor_user_id, action, entity_type, entity_id, created_at")
        .eq("tenant_id", tenantId)
        .in("actor_user_id", agentIds)
        .gte("created_at", startIso)
        .lte("created_at", endIso)
        .order("created_at", { ascending: false })
        .limit(500)
    ]);

    const custMap = new Map<string, RawCustomerLite>();
    for (const src of [custCreatedRes.data ?? [], custAssignedRes.data ?? []]) {
      for (const r of src as Array<Record<string, unknown>>) {
        const id = String(r.id);
        if (!custMap.has(id)) {
          custMap.set(id, {
            id,
            fullName: String(r.full_name ?? id),
            accountNumber: r.account_number ? String(r.account_number) : undefined,
            accountType: String(r.account_type ?? "susu"),
            status: String(r.status ?? "active"),
            branchId: r.home_branch_id ? String(r.home_branch_id) : null,
            createdByAgentId: r.created_by_field_agent_id ? String(r.created_by_field_agent_id) : null,
            assignedAgentId: r.assigned_field_agent_id ? String(r.assigned_field_agent_id) : null,
            initialDepositAmount: Number(r.initial_deposit_amount ?? 0) || 0,
            createdAt: String(r.created_at ?? "")
          });
        }
      }
    }
    customers = [...custMap.values()];

    if (!batchesRes.error) {
      batches = (batchesRes.data ?? []).map((r) => {
        const row = r as Record<string, unknown>;
        const fieldAgentId = String(row.field_agent_id);
        return {
          id: String(row.id),
          fieldAgentId,
          branchId: mobilizerById.get(fieldAgentId)?.branchId ?? null,
          businessDate: String(row.business_date ?? ""),
          status: String(row.status ?? "draft"),
          batchNumber: row.batch_sequence != null ? Number(row.batch_sequence) : undefined,
          submittedAt: row.submitted_at ? String(row.submitted_at) : null,
          postedAt: row.posted_at ? String(row.posted_at) : null,
          createdAt: String(row.created_at ?? "")
        };
      });
    }

    if (!disclosuresRes.error) {
      disclosures = (disclosuresRes.data ?? []).map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: String(row.id),
          customerId: String(row.customer_id),
          fieldAgentId: String(row.field_agent_id),
          requestType: String(row.request_type ?? "balance"),
          status: String(row.status ?? "pending"),
          withdrawalAmount: row.withdrawal_amount != null ? Number(row.withdrawal_amount) : null,
          requestedAt: String(row.requested_at ?? ""),
          deliveredAt: row.agent_delivered_at ? String(row.agent_delivered_at) : null,
          requestReason: row.request_reason ? String(row.request_reason) : null
        };
      });
    }

    if (!variancesRes.error) {
      variances = (variancesRes.data ?? []).map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: String(row.id),
          fieldAgentId: String(row.field_agent_id),
          businessDate: String(row.business_date ?? ""),
          varianceType: String(row.variance_type ?? "shortage"),
          varianceAmount: Number(row.variance_amount ?? 0) || 0,
          status: String(row.status ?? "open"),
          notes: row.notes ? String(row.notes) : null,
          createdAt: String(row.created_at ?? "")
        };
      });
    }

    if (!auditsRes.error || isIgnorableTableError(auditsRes.error?.message)) {
      fieldAudits = (auditsRes.data ?? []).map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: String(row.id),
          agentUserId: String(row.agent_user_id),
          auditDate: String(row.audit_date ?? ""),
          customersVerified: Number(row.customers_verified ?? 0) || 0,
          passbooksChecked: Number(row.passbooks_checked ?? 0) || 0,
          discrepancyFound: Boolean(row.discrepancy_found),
          notes: row.notes ? String(row.notes) : null,
          createdAt: String(row.created_at ?? "")
        };
      });
    }

    if (!attendanceRes.error || isIgnorableTableError(attendanceRes.error?.message)) {
      attendanceRows = (attendanceRes.data ?? []).map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: String(row.id),
          userId: String(row.user_id),
          businessDate: String(row.business_date ?? ""),
          checkIn: row.check_in ? String(row.check_in).slice(0, 5) : null,
          checkOut: row.check_out ? String(row.check_out).slice(0, 5) : null,
          status: String(row.status ?? "present"),
          createdAt: String(row.created_at ?? "")
        };
      });
    }

    if (!auditLogsRes.error || isIgnorableTableError(auditLogsRes.error?.message)) {
      auditLogRows = (auditLogsRes.data ?? []).map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: String(row.id),
          actorUserId: String(row.actor_user_id),
          action: String(row.action ?? ""),
          entityType: String(row.entity_type ?? ""),
          entityId: row.entity_id ? String(row.entity_id) : null,
          createdAt: String(row.created_at ?? "")
        };
      });
    }

    // 2) Fetch batch lines + withdrawals on created accounts in parallel (chunked safely for `.in()`)
    const batchIds = batches.map((b) => b.id);
    const createdCustomerIds = customers
      .filter((c) => c.createdByAgentId && mobilizerById.has(c.createdByAgentId))
      .map((c) => c.id);

    const chunkArray = <T,>(arr: T[], size: number): T[][] => {
      const out: T[][] = [];
      for (let i = 0; i < arr.length; i += size) {
        out.push(arr.slice(i, i + size));
      }
      return out;
    };

    const [lineChunks, withdrawalChunks] = await Promise.all([
      Promise.all(
        chunkArray(batchIds, 150).map(async (ids) => {
          try {
            const data = await collectSupabasePages<Record<string, unknown>>(async (from, to) => {
              const { data: page, error } = await supabase
                .from("field_agent_collection_batch_lines")
                .select("id, batch_id, customer_id, amount, notes, created_at")
                .in("batch_id", ids)
                .order("created_at", { ascending: true })
                .order("id", { ascending: true })
                .range(from, to);
              return { data: (page ?? []) as Record<string, unknown>[], error };
            });
            return { data, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : "failed" } };
          }
        })
      ),
      Promise.all(
        chunkArray(createdCustomerIds, 200).map(async (ids) => {
          try {
            const data = await collectSupabasePages<Record<string, unknown>>(async (from, to) => {
              const { data: page, error } = await supabase
                .from("customer_transactions")
                .select("id, customer_id, amount, notes, created_at, reversed_at, execution_status")
                .eq("tenant_id", tenantId)
                .eq("type", "withdrawal")
                .is("reversed_at", null)
                .in("customer_id", ids)
                .gte("created_at", startIso)
                .lte("created_at", endIso)
                .order("created_at", { ascending: false })
                .order("id", { ascending: false })
                .range(from, to);
              return { data: (page ?? []) as Record<string, unknown>[], error };
            });
            return { data, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : "failed" } };
          }
        })
      )
    ]);

    for (const res of lineChunks) {
      if (!res.error && res.data) {
        for (const r of res.data as Array<Record<string, unknown>>) {
          batchLines.push({
            id: String(r.id),
            batchId: String(r.batch_id),
            customerId: String(r.customer_id),
            amount: Number(r.amount ?? 0) || 0,
            notes: r.notes ? String(r.notes) : undefined,
            createdAt: String(r.created_at ?? "")
          });
        }
      }
    }

    for (const res of withdrawalChunks) {
      if (!res.error && res.data) {
        for (const r of res.data as Array<Record<string, unknown>>) {
          const execStatus = r.execution_status ? String(r.execution_status) : undefined;
          if (execStatus === "rejected" || execStatus === "cancelled") {
            continue;
          }
          withdrawalTxs.push({
            id: String(r.id),
            customerId: String(r.customer_id),
            amount: Math.abs(Number(r.amount ?? 0) || 0),
            notes: r.notes ? String(r.notes) : undefined,
            createdAt: String(r.created_at ?? ""),
            executionStatus: execStatus
          });
        }
      }
    }
  } else {
    // In-memory mode (unit tests)
    const allCusts = await listCustomers(tenantId);
    const agentSet = new Set(agentIds);
    customers = allCusts
      .filter(
        (c) =>
          (c.createdByFieldAgentId && agentSet.has(c.createdByFieldAgentId)) ||
          (c.assignedFieldAgentId && agentSet.has(c.assignedFieldAgentId))
      )
      .map((c) => ({
        id: c.id,
        fullName: c.fullName,
        accountNumber: c.accountNumber,
        accountType: c.accountType ?? "susu",
        status: c.status,
        branchId: c.homeBranchId ?? null,
        createdByAgentId: c.createdByFieldAgentId ?? null,
        assignedAgentId: c.assignedFieldAgentId ?? null,
        initialDepositAmount: Number(c.initialDepositAmount ?? 0) || 0,
        createdAt: new Date().toISOString()
      }));

    const memBatches = listMemoryCollectionBatchesForTenant(tenantId).filter(
      (b) =>
        agentSet.has(b.fieldAgentId) &&
        b.businessDate >= period.from &&
        b.businessDate <= period.to
    );
    for (const b of memBatches) {
      const agentInfo = mobilizerById.get(b.fieldAgentId);
      batches.push({
        id: b.id,
        fieldAgentId: b.fieldAgentId,
        branchId: agentInfo?.branchId ?? null,
        businessDate: b.businessDate,
        status: b.status,
        batchNumber: b.batchSequence,
        submittedAt: b.submittedAt ?? null,
        postedAt: b.postedAt ?? null,
        createdAt: b.lines[0]?.createdAt ?? b.submittedAt ?? `${b.businessDate}T08:00:00.000Z`
      });
      for (const l of b.lines) {
        batchLines.push({
          id: l.id,
          batchId: b.id,
          customerId: l.customerId,
          amount: Number(l.amount ?? 0) || 0,
          notes: l.notes,
          createdAt: l.createdAt
        });
      }
    }

    const createdSet = new Set(
      customers.filter((c) => c.createdByAgentId && agentSet.has(c.createdByAgentId)).map((c) => c.id)
    );
    const allTxs = await listTransactions(tenantId);
    withdrawalTxs = allTxs
      .filter(
        (t) =>
          t.type === "withdrawal" &&
          !t.reversedAt &&
          createdSet.has(t.customerId) &&
          t.createdAt >= startIso &&
          t.createdAt <= endIso
      )
      .map((t) => ({
        id: t.id,
        customerId: t.customerId,
        amount: Math.abs(Number(t.amount ?? 0) || 0),
        notes: t.notes,
        createdAt: t.createdAt
      }));
  }

  // Lookup maps
  const customerById = new Map<string, RawCustomerLite>();
  const createdCustomerOwner = new Map<string, string>();
  const assignedActiveByAgent = new Map<string, number>();

  for (const c of customers) {
    customerById.set(c.id, c);
    if (c.createdByAgentId && mobilizerById.has(c.createdByAgentId)) {
      createdCustomerOwner.set(c.id, c.createdByAgentId);
    }
    if (c.status === "active" && c.assignedAgentId && mobilizerById.has(c.assignedAgentId)) {
      assignedActiveByAgent.set(
        c.assignedAgentId,
        (assignedActiveByAgent.get(c.assignedAgentId) ?? 0) + 1
      );
    }
  }

  // Ensure any customer referenced in batch lines / disclosures not in our initial customer list is resolved cleanly
  const missingCustomerIds = new Set<string>();
  for (const l of batchLines) {
    if (!customerById.has(l.customerId)) missingCustomerIds.add(l.customerId);
  }
  for (const d of disclosures) {
    if (!customerById.has(d.customerId)) missingCustomerIds.add(d.customerId);
  }
  if (supabase && missingCustomerIds.size > 0) {
    const { data: extraCusts } = await supabase
      .from("customers")
      .select("id, full_name, account_number, account_type, status, home_branch_id, created_at")
      .eq("tenant_id", tenantId)
      .in("id", [...missingCustomerIds].slice(0, 300));
    for (const r of (extraCusts ?? []) as Array<Record<string, unknown>>) {
      const id = String(r.id);
      customerById.set(id, {
        id,
        fullName: String(r.full_name ?? id),
        accountNumber: r.account_number ? String(r.account_number) : undefined,
        accountType: String(r.account_type ?? "susu"),
        status: String(r.status ?? "active"),
        branchId: r.home_branch_id ? String(r.home_branch_id) : null,
        createdByAgentId: null,
        assignedAgentId: null,
        initialDepositAmount: 0,
        createdAt: String(r.created_at ?? "")
      });
    }
  }

  const batchById = new Map<string, RawBatch>();
  for (const b of batches) {
    batchById.set(b.id, b);
  }

  // Per-mobilizer accumulators
  type AgentAccumulator = {
    info: MobilizerInfo;
    totalCollected: number;
    collectionCount: number;
    uniqueCustomers: Set<string>;
    activeDays: Set<string>;
    collectionTimesByDay: Map<string, number[]>;
    firstCollectionTime: string | null;
    lastCollectionTime: string | null;
    newAccountsCreated: number;
    newAccountsActive: number;
    newAccountsPending: number;
    newAccountsRejected: number;
    newAccountsInitialDeposits: number;
    withdrawalsTotal: number;
    withdrawalsCount: number;
    requestsCount: number;
    varianceCount: number;
    varianceTotal: number;
    fieldAuditsCount: number;
    auditDiscrepanciesCount: number;
    attendanceDays: Set<string>;
    totalEventsCount: number;
  };

  const accByAgent = new Map<string, AgentAccumulator>();
  for (const m of mobilizersList) {
    accByAgent.set(m.agentId, {
      info: m,
      totalCollected: 0,
      collectionCount: 0,
      uniqueCustomers: new Set(),
      activeDays: new Set(),
      collectionTimesByDay: new Map(),
      firstCollectionTime: null,
      lastCollectionTime: null,
      newAccountsCreated: 0,
      newAccountsActive: 0,
      newAccountsPending: 0,
      newAccountsRejected: 0,
      newAccountsInitialDeposits: 0,
      withdrawalsTotal: 0,
      withdrawalsCount: 0,
      requestsCount: 0,
      varianceCount: 0,
      varianceTotal: 0,
      fieldAuditsCount: 0,
      auditDiscrepanciesCount: 0,
      attendanceDays: new Set(),
      totalEventsCount: 0
    });
  }

  const hourlyDistribution: MobilizerHourlyBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    count: 0,
    amount: 0
  }));

  const dailyMap = new Map<string, MobilizerDailyTrendPoint>();
  const ensureDaily = (dateStr: string): MobilizerDailyTrendPoint => {
    const existing = dailyMap.get(dateStr);
    if (existing) return existing;
    const created: MobilizerDailyTrendPoint = {
      date: dateStr,
      collected: 0,
      collectionCount: 0,
      newAccounts: 0,
      withdrawals: 0,
      withdrawalCount: 0
    };
    dailyMap.set(dateStr, created);
    return created;
  };

  const allEvents: MobilizerActivityEvent[] = [];
  const pushEvent = (event: MobilizerActivityEvent) => {
    const acc = accByAgent.get(event.agentId);
    if (acc) {
      acc.totalEventsCount += 1;
    }
    if (!selectedAgentId || event.agentId === selectedAgentId) {
      allEvents.push(event);
    }
  };

  // A) Collections (batch lines) + batch submissions/postings
  const batchTotals = new Map<string, { total: number; count: number }>();
  for (const line of batchLines) {
    const batch = batchById.get(line.batchId);
    if (!batch) continue;
    const acc = accByAgent.get(batch.fieldAgentId);
    if (!acc) continue;
    const cust = customerById.get(line.customerId);
    const isRejected = batch.status === "rejected" || batch.status === "cancelled";

    const bt = batchTotals.get(batch.id) ?? { total: 0, count: 0 };
    bt.total = roundMoney(bt.total + line.amount);
    bt.count += 1;
    batchTotals.set(batch.id, bt);

    const occurredAt = line.createdAt || batch.createdAt;
    const bDate = batch.businessDate || occurredAt.slice(0, 10);

    if (!isRejected) {
      acc.totalCollected = roundMoney(acc.totalCollected + line.amount);
      acc.collectionCount += 1;
      acc.uniqueCustomers.add(line.customerId);
      acc.activeDays.add(bDate);

      const hhmm = extractTimeHHmm(occurredAt);
      if (!acc.firstCollectionTime || hhmm < acc.firstCollectionTime) {
        acc.firstCollectionTime = hhmm;
      }
      if (!acc.lastCollectionTime || hhmm > acc.lastCollectionTime) {
        acc.lastCollectionTime = hhmm;
      }
      const ms = Date.parse(occurredAt);
      if (Number.isFinite(ms)) {
        const dayTimes = acc.collectionTimesByDay.get(bDate) ?? [];
        dayTimes.push(ms);
        acc.collectionTimesByDay.set(bDate, dayTimes);
      }

      if (!selectedAgentId || batch.fieldAgentId === selectedAgentId) {
        const hour = extractHourUtc(occurredAt);
        hourlyDistribution[hour].count += 1;
        hourlyDistribution[hour].amount = roundMoney(hourlyDistribution[hour].amount + line.amount);

        const dp = ensureDaily(bDate);
        dp.collected = roundMoney(dp.collected + line.amount);
        dp.collectionCount += 1;
      }
    }

    pushEvent({
      id: `col:${line.id}`,
      occurredAt,
      businessDate: bDate,
      agentId: batch.fieldAgentId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: "collection",
      title: `Collected GHS ${line.amount.toFixed(2)}`,
      subtitle: line.notes || `Batch ${batch.batchNumber ? `#${batch.batchNumber} ` : ""}(${batch.status})`,
      amount: line.amount,
      status: batch.status,
      customerId: line.customerId,
      customerName: cust?.fullName,
      accountNumber: cust?.accountNumber
    });
  }

  for (const batch of batches) {
    const acc = accByAgent.get(batch.fieldAgentId);
    if (!acc) continue;
    const bt = batchTotals.get(batch.id) ?? { total: 0, count: 0 };
    if (batch.submittedAt && batch.submittedAt >= startIso && batch.submittedAt <= endIso) {
      pushEvent({
        id: `bsub:${batch.id}`,
        occurredAt: batch.submittedAt,
        businessDate: batch.businessDate,
        agentId: batch.fieldAgentId,
        agentName: acc.info.agentName,
        branchId: acc.info.branchId,
        branchName: acc.info.branchName,
        type: "batch_submitted",
        title: `Submitted call-over batch${batch.batchNumber ? ` #${batch.batchNumber}` : ""}`,
        subtitle: `${bt.count} collection${bt.count === 1 ? "" : "s"} · GHS ${bt.total.toFixed(2)}`,
        amount: bt.total,
        status: batch.status
      });
    }
    if (batch.postedAt && batch.postedAt >= startIso && batch.postedAt <= endIso) {
      pushEvent({
        id: `bpost:${batch.id}`,
        occurredAt: batch.postedAt,
        businessDate: batch.businessDate,
        agentId: batch.fieldAgentId,
        agentName: acc.info.agentName,
        branchId: acc.info.branchId,
        branchName: acc.info.branchName,
        type: "batch_posted",
        title: `Call-over batch posted${batch.batchNumber ? ` #${batch.batchNumber}` : ""}`,
        subtitle: `${bt.count} collection${bt.count === 1 ? "" : "s"} reconciled`,
        amount: bt.total,
        status: "posted"
      });
    }
  }

  // B) New accounts created by mobilizer within period
  for (const c of customers) {
    if (!c.createdByAgentId) continue;
    const acc = accByAgent.get(c.createdByAgentId);
    if (!acc) continue;
    if (!c.createdAt || c.createdAt < startIso || c.createdAt > endIso) continue;

    acc.newAccountsCreated += 1;
    if (c.status === "active") acc.newAccountsActive += 1;
    else if (c.status === "pending_activation" || c.status === "pending_approval") {
      acc.newAccountsPending += 1;
    } else if (c.status === "rejected") acc.newAccountsRejected += 1;
    if (c.initialDepositAmount > 0 && c.status !== "rejected") {
      acc.newAccountsInitialDeposits = roundMoney(
        acc.newAccountsInitialDeposits + c.initialDepositAmount
      );
    }

    const bDate = c.createdAt.slice(0, 10);
    if (!selectedAgentId || c.createdByAgentId === selectedAgentId) {
      const dp = ensureDaily(bDate);
      dp.newAccounts += 1;
    }

    const acctTypeLabel = c.accountType === "savings" ? "Savings" : "Susu";
    pushEvent({
      id: `acct:${c.id}`,
      occurredAt: c.createdAt,
      businessDate: bDate,
      agentId: c.createdByAgentId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: "account_created",
      title: `Created ${acctTypeLabel} account`,
      subtitle:
        c.initialDepositAmount > 0
          ? `Initial deposit: GHS ${c.initialDepositAmount.toFixed(2)}`
          : `${acctTypeLabel} registration`,
      amount: c.initialDepositAmount > 0 ? c.initialDepositAmount : undefined,
      status: c.status,
      customerId: c.id,
      customerName: c.fullName,
      accountNumber: c.accountNumber
    });
  }

  // C) Withdrawals on accounts created by mobilizer within period
  for (const w of withdrawalTxs) {
    const ownerAgentId = createdCustomerOwner.get(w.customerId);
    if (!ownerAgentId) continue;
    const acc = accByAgent.get(ownerAgentId);
    if (!acc) continue;
    const cust = customerById.get(w.customerId);
    const bDate = w.createdAt.slice(0, 10);

    acc.withdrawalsTotal = roundMoney(acc.withdrawalsTotal + w.amount);
    acc.withdrawalsCount += 1;

    if (!selectedAgentId || ownerAgentId === selectedAgentId) {
      const dp = ensureDaily(bDate);
      dp.withdrawals = roundMoney(dp.withdrawals + w.amount);
      dp.withdrawalCount += 1;
    }

    pushEvent({
      id: `wd:${w.id}`,
      occurredAt: w.createdAt,
      businessDate: bDate,
      agentId: ownerAgentId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: "created_account_withdrawal",
      title: `Withdrawal on created account`,
      subtitle: w.notes || "Customer withdrew from account created by this mobilizer",
      amount: w.amount,
      status: w.executionStatus || "completed",
      customerId: w.customerId,
      customerName: cust?.fullName,
      accountNumber: cust?.accountNumber
    });
  }

  // D) Balance & withdrawal requests submitted by mobilizer
  for (const d of disclosures) {
    const acc = accByAgent.get(d.fieldAgentId);
    if (!acc) continue;
    const cust = customerById.get(d.customerId);
    acc.requestsCount += 1;
    const isWithdrawalReq = d.requestType === "withdrawal";
    pushEvent({
      id: `req:${d.id}`,
      occurredAt: d.requestedAt,
      businessDate: d.requestedAt.slice(0, 10),
      agentId: d.fieldAgentId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: isWithdrawalReq ? "withdrawal_request" : "balance_request",
      title: isWithdrawalReq ? "Submitted withdrawal request" : "Requested customer balance",
      subtitle: d.requestReason || undefined,
      amount: d.withdrawalAmount ?? undefined,
      status: d.status,
      customerId: d.customerId,
      customerName: cust?.fullName,
      accountNumber: cust?.accountNumber
    });
    if (d.deliveredAt && d.deliveredAt >= startIso && d.deliveredAt <= endIso) {
      pushEvent({
        id: `deliv:${d.id}`,
        occurredAt: d.deliveredAt,
        businessDate: d.deliveredAt.slice(0, 10),
        agentId: d.fieldAgentId,
        agentName: acc.info.agentName,
        branchId: acc.info.branchId,
        branchName: acc.info.branchName,
        type: "withdrawal_delivered",
        title: "Confirmed withdrawal cash delivery",
        subtitle: "Cash handed over to customer",
        amount: d.withdrawalAmount ?? undefined,
        status: "delivered",
        customerId: d.customerId,
        customerName: cust?.fullName,
        accountNumber: cust?.accountNumber
      });
    }
  }

  // E) Cash variances (shortages / overages)
  for (const v of variances) {
    const acc = accByAgent.get(v.fieldAgentId);
    if (!acc) continue;
    acc.varianceCount += 1;
    acc.varianceTotal = roundMoney(acc.varianceTotal + Math.abs(v.varianceAmount));
    pushEvent({
      id: `var:${v.id}`,
      occurredAt: v.createdAt || `${v.businessDate}T18:00:00.000Z`,
      businessDate: v.businessDate,
      agentId: v.fieldAgentId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: "cash_variance",
      title: `Cash ${v.varianceType === "overage" ? "overage" : "shortage"} recorded`,
      subtitle: v.notes || undefined,
      amount: Math.abs(v.varianceAmount),
      status: v.status
    });
  }

  // F) Field audits
  for (const fa of fieldAudits) {
    const acc = accByAgent.get(fa.agentUserId);
    if (!acc) continue;
    acc.fieldAuditsCount += 1;
    if (fa.discrepancyFound) acc.auditDiscrepanciesCount += 1;
    pushEvent({
      id: `audit:${fa.id}`,
      occurredAt: fa.createdAt || `${fa.auditDate}T12:00:00.000Z`,
      businessDate: fa.auditDate,
      agentId: fa.agentUserId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: "field_audit",
      title: fa.discrepancyFound ? "Field audit — discrepancy flagged" : "Field audit completed",
      subtitle: `${fa.customersVerified} customers · ${fa.passbooksChecked} passbooks${fa.notes ? ` · ${fa.notes}` : ""}`,
      status: fa.discrepancyFound ? "discrepancy" : "matched"
    });
  }

  // G) Staff attendance
  for (const att of attendanceRows) {
    const acc = accByAgent.get(att.userId);
    if (!acc) continue;
    acc.attendanceDays.add(att.businessDate);
    const inStr = att.checkIn;
    const outStr = att.checkOut;
    const occurredAt =
      inStr && /^\d{2}:\d{2}/.test(inStr)
        ? `${att.businessDate}T${inStr}:00.000Z`
        : att.createdAt || `${att.businessDate}T08:00:00.000Z`;
    pushEvent({
      id: `att:${att.id}`,
      occurredAt,
      businessDate: att.businessDate,
      agentId: att.userId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: "attendance",
      title: "Attendance logged",
      subtitle: [
        inStr ? `In ${inStr}` : null,
        outStr ? `Out ${outStr}` : null
      ]
        .filter(Boolean)
        .join(" · ") || att.status,
      status: att.status
    });
  }

  // H) Additional system audit log activities performed by the mobilizer (deduplicated against core events above)
  for (const log of auditLogRows) {
    const acc = accByAgent.get(log.actorUserId);
    if (!acc) continue;
    const lowerAction = log.action.toLowerCase();
    const lowerEntity = log.entityType.toLowerCase();
    if (
      lowerEntity === "collection_batch_line" ||
      lowerEntity === "field_agent_collection_batch" ||
      lowerEntity === "balance_disclosure" ||
      (lowerEntity === "customer" && /register|create/.test(lowerAction))
    ) {
      continue;
    }
    pushEvent({
      id: `sys:${log.id}`,
      occurredAt: log.createdAt,
      businessDate: log.createdAt.slice(0, 10),
      agentId: log.actorUserId,
      agentName: acc.info.agentName,
      branchId: acc.info.branchId,
      branchName: acc.info.branchName,
      type: "system_action",
      title: log.action || "System activity",
      subtitle: log.entityType ? `Module: ${log.entityType.replace(/_/g, " ")}` : undefined
    });
  }

  // Build per-mobilizer performance rows
  const mobilizers: MobilizerPerformanceRow[] = [...accByAgent.values()]
    .map((acc) => {
      const assignedActive = assignedActiveByAgent.get(acc.info.agentId) ?? 0;
      const coveragePct =
        assignedActive > 0
          ? Math.min(100, Math.round((acc.uniqueCustomers.size / assignedActive) * 100))
          : 0;
      const approvalRatePct =
        acc.newAccountsCreated > 0
          ? Math.round((acc.newAccountsActive / acc.newAccountsCreated) * 100)
          : 0;

      let rapidBurstDays = 0;
      for (const times of acc.collectionTimesByDay.values()) {
        if (hasRapidBurstOnDay(times)) {
          rapidBurstDays += 1;
        }
      }

      const netMobilization = roundMoney(
        acc.totalCollected + acc.newAccountsInitialDeposits - acc.withdrawalsTotal
      );

      return {
        agentId: acc.info.agentId,
        agentName: acc.info.agentName,
        agentEmail: acc.info.agentEmail,
        branchId: acc.info.branchId,
        branchName: acc.info.branchName,
        totalCollected: acc.totalCollected,
        collectionCount: acc.collectionCount,
        uniqueCustomersCollected: acc.uniqueCustomers.size,
        assignedActiveCustomers: assignedActive,
        collectionCoveragePct: coveragePct,
        activeDays: acc.activeDays.size,
        firstCollectionTime: acc.firstCollectionTime,
        lastCollectionTime: acc.lastCollectionTime,
        rapidBurstFlag: rapidBurstDays > 0,
        rapidBurstDays,
        newAccountsCreated: acc.newAccountsCreated,
        newAccountsActive: acc.newAccountsActive,
        newAccountsPending: acc.newAccountsPending,
        newAccountsRejected: acc.newAccountsRejected,
        newAccountsInitialDeposits: acc.newAccountsInitialDeposits,
        approvalRatePct,
        withdrawalsOnCreatedAccountsTotal: acc.withdrawalsTotal,
        withdrawalsOnCreatedAccountsCount: acc.withdrawalsCount,
        netMobilization,
        requestsCount: acc.requestsCount,
        varianceCount: acc.varianceCount,
        varianceTotal: acc.varianceTotal,
        fieldAuditsCount: acc.fieldAuditsCount,
        auditDiscrepanciesCount: acc.auditDiscrepanciesCount,
        attendanceDays: acc.attendanceDays.size,
        totalEventsCount: acc.totalEventsCount
      };
    })
    .sort((a, b) => b.totalCollected - a.totalCollected || b.totalEventsCount - a.totalEventsCount);

  // Aggregate KPIs (scoped to selectedAgentId if chosen, otherwise all scoped mobilizers)
  const kpiRows = selectedAgentId
    ? mobilizers.filter((m) => m.agentId === selectedAgentId)
    : mobilizers;

  const firstTimes = kpiRows
    .map((m) => m.firstCollectionTime)
    .filter((t): t is string => Boolean(t))
    .sort();
  const lastTimes = kpiRows
    .map((m) => m.lastCollectionTime)
    .filter((t): t is string => Boolean(t))
    .sort();

  const kpis: MobilizerActivityKpis = {
    totalCollected: roundMoney(kpiRows.reduce((s, m) => s + m.totalCollected, 0)),
    collectionCount: kpiRows.reduce((s, m) => s + m.collectionCount, 0),
    activeMobilizers: kpiRows.filter((m) => m.collectionCount > 0 || m.newAccountsCreated > 0).length,
    totalMobilizers: kpiRows.length,
    newAccountsCreated: kpiRows.reduce((s, m) => s + m.newAccountsCreated, 0),
    newAccountsActive: kpiRows.reduce((s, m) => s + m.newAccountsActive, 0),
    newAccountsPending: kpiRows.reduce((s, m) => s + m.newAccountsPending, 0),
    newAccountsRejected: kpiRows.reduce((s, m) => s + m.newAccountsRejected, 0),
    newAccountsInitialDeposits: roundMoney(
      kpiRows.reduce((s, m) => s + m.newAccountsInitialDeposits, 0)
    ),
    withdrawalsOnCreatedAccountsTotal: roundMoney(
      kpiRows.reduce((s, m) => s + m.withdrawalsOnCreatedAccountsTotal, 0)
    ),
    withdrawalsOnCreatedAccountsCount: kpiRows.reduce(
      (s, m) => s + m.withdrawalsOnCreatedAccountsCount,
      0
    ),
    netMobilization: roundMoney(kpiRows.reduce((s, m) => s + m.netMobilization, 0)),
    requestsCount: kpiRows.reduce((s, m) => s + m.requestsCount, 0),
    varianceCount: kpiRows.reduce((s, m) => s + m.varianceCount, 0),
    varianceTotal: roundMoney(kpiRows.reduce((s, m) => s + m.varianceTotal, 0)),
    fieldAuditsCount: kpiRows.reduce((s, m) => s + m.fieldAuditsCount, 0),
    auditDiscrepanciesCount: kpiRows.reduce((s, m) => s + m.auditDiscrepanciesCount, 0),
    rapidBurstMobilizers: kpiRows.filter((m) => m.rapidBurstFlag).length,
    earliestCollectionTime: firstTimes[0] ?? null,
    latestCollectionTime: lastTimes[lastTimes.length - 1] ?? null
  };

  // Optional activity type filter on timeline
  const requestedType = query.activityType?.trim() as MobilizerActivityEventType | "all" | undefined;
  const filteredEvents =
    requestedType && requestedType !== "all"
      ? allEvents.filter((e) => e.type === requestedType)
      : allEvents;

  filteredEvents.sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));

  const maxLimit = Math.min(
    MAX_TIMELINE_EVENTS,
    Math.max(50, Number.isFinite(Number(query.limit)) ? Math.trunc(Number(query.limit)) : 300)
  );
  const activitiesTruncated = filteredEvents.length > maxLimit;
  const activities = filteredEvents.slice(0, maxLimit);

  const dailyTrend = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date));

  return {
    period,
    kpis,
    hourlyDistribution,
    dailyTrend,
    mobilizers,
    activities,
    activitiesTotalCount: filteredEvents.length,
    activitiesTruncated
  };
}
