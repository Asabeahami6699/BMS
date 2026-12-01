import { randomUUID } from "node:crypto";
import {
  createMobilizerFieldAuditSchema,
  mobilizerAuditCadenceDays,
  mobilizerAuditDueSoonWindowDays,
  type MobilizerAuditBalancesResponse,
  type MobilizerAuditCustomerBalance,
  type MobilizerAuditItem,
  type MobilizerAuditStatus,
  type MobilizerFieldAuditRecord,
  type MobilizerFieldAuditSummary
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { getApprovalWorkflow } from "./approvalWorkflowService.js";
import { listUsersByTenant } from "./authStore.js";
import { listBranches } from "./branchService.js";
import { listCustomers } from "./customerService.js";
import { notifyTenantStaff } from "./notificationService.js";
import { fetchTenantUserNameMap } from "./userNameResolver.js";

type AuditRoleContext = {
  userId: string;
  role: string;
  scopeType: "head_office" | "branch";
  branchId?: string;
};

type RawAuditRow = {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  agent_user_id: string;
  coordinator_user_id: string;
  audit_date: string;
  customers_verified: number;
  passbooks_checked: number;
  discrepancy_found: boolean;
  notes: string | null;
  created_at: string;
};

const memoryAudits = new Map<string, RawAuditRow[]>();

export function clearMemoryMobilizerAudits(tenantId?: string): void {
  if (tenantId) {
    memoryAudits.delete(tenantId);
  } else {
    memoryAudits.clear();
  }
}

function isMissingAuditTable(message: string): boolean {
  return /mobilizer_field_audits|does not exist|schema cache|could not find the table/i.test(message);
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function diffDays(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const toMs = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return 0;
  }
  return Math.max(0, Math.floor((toMs - fromMs) / 86_400_000));
}

function addDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) {
    return todayIsoDate();
  }
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

type ActiveMobilizer = {
  userId: string;
  fullName: string;
  email: string;
  branchId: string | null;
};

async function loadActiveMobilizers(tenantId: string): Promise<ActiveMobilizer[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return listUsersByTenant(tenantId)
      .filter((u) => u.role === "field_agent" && (u.status ?? "active") === "active")
      .map((u) => ({
        userId: u.id,
        fullName: u.fullName?.trim() || u.email || u.id,
        email: u.email ?? "",
        branchId: u.branchId ?? null
      }));
  }

  const { data, error } = await supabase
    .from("users")
    .select("id, email, full_name, branch_id, status")
    .eq("tenant_id", tenantId)
    .eq("role", "field_agent");

  if (error) {
    throw new Error(`Failed to load mobilizers: ${error.message}`);
  }

  return (data ?? [])
    .filter((row) => (row.status ?? "active") === "active")
    .map((row) => ({
      userId: String(row.id),
      fullName:
        (typeof row.full_name === "string" && row.full_name.trim()) ||
        (typeof row.email === "string" && row.email.trim()) ||
        String(row.id),
      email: typeof row.email === "string" ? row.email : "",
      branchId: row.branch_id ? String(row.branch_id) : null
    }));
}

async function loadAuditRows(
  tenantId: string
): Promise<{ storageReady: boolean; rows: RawAuditRow[] }> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const list = [...(memoryAudits.get(tenantId) ?? [])].sort(
      (a, b) => b.audit_date.localeCompare(a.audit_date) || b.created_at.localeCompare(a.created_at)
    );
    return { storageReady: true, rows: list };
  }

  const { data, error } = await supabase
    .from("mobilizer_field_audits")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("audit_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(500);

  if (error) {
    if (isMissingAuditTable(error.message)) {
      return { storageReady: false, rows: [] };
    }
    throw new Error(`Failed to load mobilizer field audits: ${error.message}`);
  }

  return {
    storageReady: true,
    rows: (data ?? []).map((r) => ({
      id: String(r.id),
      tenant_id: String(r.tenant_id),
      branch_id: r.branch_id ? String(r.branch_id) : null,
      agent_user_id: String(r.agent_user_id),
      coordinator_user_id: String(r.coordinator_user_id),
      audit_date: String(r.audit_date).slice(0, 10),
      customers_verified: Number(r.customers_verified ?? 0),
      passbooks_checked: Number(r.passbooks_checked ?? 0),
      discrepancy_found: Boolean(r.discrepancy_found),
      notes: typeof r.notes === "string" && r.notes.trim() ? r.notes.trim() : null,
      created_at: String(r.created_at ?? new Date().toISOString())
    }))
  };
}

export async function getMobilizerFieldAuditSummary(
  tenantId: string,
  context: AuditRoleContext,
  branchFilter?: string
): Promise<MobilizerFieldAuditSummary> {
  const [workflow, allMobilizers, auditData, branches, nameMap] = await Promise.all([
    getApprovalWorkflow(tenantId).catch(() => ({ mobilizerAuditCadence: "weekly" as const })),
    loadActiveMobilizers(tenantId),
    loadAuditRows(tenantId),
    listBranches(tenantId).catch(() => []),
    fetchTenantUserNameMap(tenantId).catch(() => new Map<string, string>())
  ]);

  const cadence = workflow.mobilizerAuditCadence ?? "weekly";
  const cadenceDays = mobilizerAuditCadenceDays(cadence);
  const dueSoonWindow = mobilizerAuditDueSoonWindowDays(cadence);
  const asOfDate = todayIsoDate();

  const effectiveBranchId =
    context.scopeType === "branch" && context.branchId
      ? context.branchId
      : branchFilter?.trim() || undefined;

  const branchNameById = new Map(branches.map((b) => [b.id, b.name]));

  const scopedMobilizers = effectiveBranchId
    ? allMobilizers.filter((m) => m.branchId === effectiveBranchId)
    : allMobilizers;
  const scopedAgentIds = new Set(scopedMobilizers.map((m) => m.userId));

  const latestByAgent = new Map<string, RawAuditRow>();
  for (const row of auditData.rows) {
    if (!latestByAgent.has(row.agent_user_id)) {
      latestByAgent.set(row.agent_user_id, row);
    }
  }

  const mobilizers: MobilizerAuditItem[] = scopedMobilizers.map((m) => {
    const latest = latestByAgent.get(m.userId) ?? null;
    let status: MobilizerAuditStatus;
    let daysSinceLastAudit: number | null = null;
    let daysUntilNextAudit: number | null = null;
    let nextDueDate = asOfDate;

    if (!latest) {
      status = "overdue";
      daysSinceLastAudit = null;
      daysUntilNextAudit = 0;
      nextDueDate = asOfDate;
    } else {
      daysSinceLastAudit = diffDays(latest.audit_date, asOfDate);
      daysUntilNextAudit = Math.max(0, cadenceDays - daysSinceLastAudit);
      nextDueDate = addDays(latest.audit_date, cadenceDays);
      if (daysSinceLastAudit >= cadenceDays) {
        status = "overdue";
      } else if (daysUntilNextAudit <= dueSoonWindow) {
        status = "due_soon";
      } else {
        status = "up_to_date";
      }
    }

    return {
      agentUserId: m.userId,
      agentName: m.fullName,
      email: m.email,
      branchId: m.branchId,
      branchName: m.branchId ? branchNameById.get(m.branchId) ?? null : null,
      lastAuditDate: latest?.audit_date ?? null,
      lastAuditedByName: latest
        ? nameMap.get(latest.coordinator_user_id) ?? latest.coordinator_user_id
        : null,
      lastDiscrepancyFound: Boolean(latest?.discrepancy_found),
      daysSinceLastAudit,
      daysUntilNextAudit,
      nextDueDate,
      status
    };
  });

  const statusOrder: Record<MobilizerAuditStatus, number> = {
    overdue: 0,
    due_soon: 1,
    up_to_date: 2
  };
  mobilizers.sort((a, b) => {
    const orderDiff = statusOrder[a.status] - statusOrder[b.status];
    if (orderDiff !== 0) return orderDiff;
    // Never audited first, then oldest audit first so nobody gets skipped
    if (a.lastAuditDate == null && b.lastAuditDate != null) return -1;
    if (a.lastAuditDate != null && b.lastAuditDate == null) return 1;
    if (a.lastAuditDate && b.lastAuditDate && a.lastAuditDate !== b.lastAuditDate) {
      return a.lastAuditDate.localeCompare(b.lastAuditDate);
    }
    return a.agentName.localeCompare(b.agentName);
  });

  const recentAudits: MobilizerFieldAuditRecord[] = auditData.rows
    .filter((r) => !effectiveBranchId || scopedAgentIds.has(r.agent_user_id) || r.branch_id === effectiveBranchId)
    .slice(0, 30)
    .map((r) => ({
      id: r.id,
      tenantId: r.tenant_id,
      branchId: r.branch_id,
      branchName: r.branch_id ? branchNameById.get(r.branch_id) ?? null : null,
      agentUserId: r.agent_user_id,
      agentName: nameMap.get(r.agent_user_id) ?? r.agent_user_id,
      coordinatorUserId: r.coordinator_user_id,
      coordinatorName: nameMap.get(r.coordinator_user_id) ?? r.coordinator_user_id,
      auditDate: r.audit_date,
      customersVerified: r.customers_verified,
      passbooksChecked: r.passbooks_checked,
      discrepancyFound: r.discrepancy_found,
      notes: r.notes,
      createdAt: r.created_at
    }));

  return {
    cadence,
    cadenceDays,
    asOfDate,
    storageReady: auditData.storageReady,
    totalMobilizers: mobilizers.length,
    overdueCount: mobilizers.filter((m) => m.status === "overdue").length,
    dueSoonCount: mobilizers.filter((m) => m.status === "due_soon").length,
    upToDateCount: mobilizers.filter((m) => m.status === "up_to_date").length,
    mobilizers,
    recentAudits
  };
}

export async function recordMobilizerFieldAudit(
  tenantId: string,
  context: AuditRoleContext,
  rawInput: unknown
): Promise<{ record: MobilizerFieldAuditRecord; summary: MobilizerFieldAuditSummary }> {
  if (
    context.role !== "coordinator" &&
    context.role !== "admin" &&
    context.role !== "auditor" &&
    context.role !== "super_admin"
  ) {
    throw new Error("Only coordinators, admins, or auditors can log mobilizer field audits");
  }

  const input = createMobilizerFieldAuditSchema.parse(rawInput);
  const activeMobilizers = await loadActiveMobilizers(tenantId);
  const agent = activeMobilizers.find((m) => m.userId === input.agentUserId);
  if (!agent) {
    throw new Error("Selected mobilizer was not found or is inactive");
  }
  if (
    context.scopeType === "branch" &&
    context.branchId &&
    agent.branchId &&
    agent.branchId !== context.branchId
  ) {
    throw new Error("Cannot log a field audit for a mobilizer in another branch");
  }

  const auditDate = input.auditDate ?? todayIsoDate();
  const now = new Date().toISOString();
  const id = randomUUID();
  const branchId = agent.branchId ?? context.branchId ?? null;
  const row: RawAuditRow = {
    id,
    tenant_id: tenantId,
    branch_id: branchId,
    agent_user_id: agent.userId,
    coordinator_user_id: context.userId,
    audit_date: auditDate,
    customers_verified: input.customersVerified,
    passbooks_checked: input.passbooksChecked,
    discrepancy_found: input.discrepancyFound,
    notes: input.notes?.trim() || null,
    created_at: now
  };

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const existing = memoryAudits.get(tenantId) ?? [];
    memoryAudits.set(tenantId, [row, ...existing]);
  } else {
    const { error } = await supabase.from("mobilizer_field_audits").insert(row);
    if (error) {
      if (isMissingAuditTable(error.message)) {
        throw new Error(
          "Mobilizer field audits table is not ready. Apply migration 114_owner_alerts_and_mobilizer_audits.sql in Supabase, then try again."
        );
      }
      throw new Error(`Failed to save mobilizer field audit: ${error.message}`);
    }
  }

  const [branches, nameMap] = await Promise.all([
    listBranches(tenantId).catch(() => []),
    fetchTenantUserNameMap(tenantId).catch(() => new Map<string, string>())
  ]);
  const branchName = branchId ? branches.find((b) => b.id === branchId)?.name ?? null : null;
  const coordinatorName = nameMap.get(context.userId) ?? context.userId;

  if (input.discrepancyFound) {
    try {
      await notifyTenantStaff({
        tenantId,
        roles: ["admin", "auditor", "coordinator"],
        kind: "mobilizer_audit_discrepancy",
        title: `Field audit discrepancy: ${agent.fullName}`,
        body: `${coordinatorName} flagged a discrepancy during a joint field audit with ${agent.fullName} on ${auditDate} (${input.customersVerified} customers verified, ${input.passbooksChecked} passbooks checked).${row.notes ? ` Note: ${row.notes}` : ""}`
      });
    } catch {
      // Non-blocking
    }
  }

  const record: MobilizerFieldAuditRecord = {
    id,
    tenantId,
    branchId,
    branchName,
    agentUserId: agent.userId,
    agentName: agent.fullName,
    coordinatorUserId: context.userId,
    coordinatorName,
    auditDate,
    customersVerified: row.customers_verified,
    passbooksChecked: row.passbooks_checked,
    discrepancyFound: row.discrepancy_found,
    notes: row.notes,
    createdAt: now
  };

  const summary = await getMobilizerFieldAuditSummary(tenantId, context, branchId ?? undefined);
  return { record, summary };
}

export async function getMobilizerAuditCustomerBalances(
  tenantId: string,
  context: AuditRoleContext,
  agentUserId: string,
  branchFilter?: string
): Promise<MobilizerAuditBalancesResponse> {
  if (
    context.role !== "coordinator" &&
    context.role !== "admin" &&
    context.role !== "auditor" &&
    context.role !== "super_admin"
  ) {
    throw new Error("Coordinator, admin, or auditor access required");
  }

  const cleanAgentId = agentUserId.trim();
  if (!cleanAgentId) {
    throw new Error("Mobilizer ID is required");
  }

  const effectiveBranchId =
    context.scopeType === "branch" && context.branchId
      ? context.branchId
      : branchFilter?.trim() || undefined;

  const customers = await listCustomers(tenantId, {
    agentId: cleanAgentId,
    branchId: effectiveBranchId,
    includePhotos: false,
    includeBalances: true
  });

  const balances: Record<string, MobilizerAuditCustomerBalance> = {};
  for (const c of customers) {
    if (c.status === "pending_activation" || c.status === "rejected") {
      continue;
    }
    balances[c.id] = {
      customerId: c.id,
      accountBalance: Math.round(Number(c.accountBalance ?? 0) * 100) / 100,
      withdrawableBalance: Math.round(Number(c.withdrawableBalance ?? 0) * 100) / 100,
      ...(c.lockedBalance != null ? { lockedBalance: c.lockedBalance } : {}),
      ...(c.loanReserveAmount != null ? { loanReserveAmount: c.loanReserveAmount } : {})
    };
  }

  return {
    agentUserId: cleanAgentId,
    asOf: new Date().toISOString(),
    balances
  };
}
