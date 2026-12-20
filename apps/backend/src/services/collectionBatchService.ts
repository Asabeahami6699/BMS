import { accountUsesOpeningCharge, formatAccountAmount, isOpeningChargeInitialDepositNote } from "@bms/shared";
import { randomUUID } from "node:crypto";
import type { CalloverReportLineInput, SubmitCalloverInput } from "./calloverReportService.js";
import {
  extractReportedDifferences,
  getCalloverReportById,
  getLatestUnreviewedCalloverReport,
  markCalloverReportsReviewed,
  submitCalloverReport
} from "./calloverReportService.js";
import {
  getCustomerById,
  getCustomersByIdsLite,
  listCustomers,
  normalizePhoneForMatch,
  updateCustomerSavingsLockInMemory
} from "./customerService.js";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { collectSupabasePages } from "../lib/supabasePages.js";
import { beginIdempotency } from "../middleware/idempotency.js";
import { createTransaction, listTransactions, stampTransactionClassification } from "./transactionService.js";
import { computeCustomerBalance, computeCustomerBalancesBulk } from "./ledgerService.js";
import { getRegistrationFormSetup } from "./registrationFormService.js";
import { createAgentNotification, notifyTenantStaff } from "./notificationService.js";
import { openCashVarianceFromBatch } from "./cashVarianceService.js";
import { listUsersByTenant } from "./authStore.js";
import { z } from "zod";

export type BatchPostProgress = {
  batchId: string;
  phase: "validating" | "posting" | "finalizing";
  totalLines: number;
  postedLines: number;
  startedAt: string;
  updatedAt: string;
};

type InternalBatchPostProgress = BatchPostProgress & { tenantId: string };
const activeBatchPostProgress = new Map<string, InternalBatchPostProgress>();

export function getBatchPostProgress(
  tenantId: string,
  batchId: string
): BatchPostProgress | null {
  const entry = activeBatchPostProgress.get(batchId);
  if (!entry || entry.tenantId !== tenantId) {
    return null;
  }
  return {
    batchId: entry.batchId,
    phase: entry.phase,
    totalLines: entry.totalLines,
    postedLines: entry.postedLines,
    startedAt: entry.startedAt,
    updatedAt: entry.updatedAt
  };
}

export type CollectionBatchStatus = "draft" | "pending_approval" | "posted" | "rejected";

export type CollectionBatchLine = {
  id: string;
  customerId: string;
  amount: number;
  notes?: string;
  clientLineId?: string;
  transactionId?: string;
  createdAt: string;
};

export type CashVarianceStatus = "balanced" | "shortage" | "overage";

export type CollectionBatch = {
  id: string;
  tenantId: string;
  fieldAgentId: string;
  businessDate: string;
  batchSequence: number;
  status: CollectionBatchStatus;
  totalAmount: number;
  lineCount: number;
  calloverReportId?: string;
  agentNotes?: string;
  submittedAt?: string;
  postedAt?: string;
  postedBy?: string;
  cashReceivedAmount?: number;
  cashVariance?: number;
  cashVarianceStatus?: CashVarianceStatus;
  cashReceivedAt?: string;
  cashReceivedBy?: string;
  unlockedBy?: string;
  unlockReason?: string;
  unlockedAt?: string;
  lines: CollectionBatchLine[];
};

export function computeCashVariance(
  batchTotal: number,
  cashReceived: number
): { variance: number; status: CashVarianceStatus } {
  const variance = Math.round((cashReceived - batchTotal) * 100) / 100;
  if (Math.abs(variance) < 0.005) {
    return { variance: 0, status: "balanced" };
  }
  if (variance < 0) {
    return { variance, status: "shortage" };
  }
  return { variance, status: "overage" };
}

export type FieldAgentTodayCollection = {
  customerId: string;
  customerName?: string;
  accountNumber?: string;
  customerPhone?: string;
  amount: number;
  createdAt: string;
  entryCount?: number;
};

export type PriorUnsubmittedBatchSummary = {
  id: string;
  businessDate: string;
  status: CollectionBatchStatus;
  totalAmount: number;
  lineCount: number;
};

export type SameDayCreditEntry = {
  amount: number;
  source: "posted_batch" | "initial_deposit" | "counter_deposit" | "cross_account";
  customerName?: string;
  accountNumber?: string;
  notes?: string;
  createdAt: string;
};

export type SameDayCustomerCreditSummary = {
  totalAmount: number;
  entries: SameDayCreditEntry[];
};

export type AgentInitialDepositItem = {
  customerId: string;
  fullName: string;
  accountNumber?: string;
  amount: number;
  creditedAt: string;
  cashHolder: "office" | "field_agent";
  settledByBatchId?: string;
};

export type AgentInitialDepositHandover = {
  /** Total initial savings deposit cash still held by this mobilizer and expected in handover. */
  expectedTotal: number;
  /** Total initial savings deposit cash already marked received at the office today. */
  officeTotal: number;
  items: AgentInitialDepositItem[];
};

export type SimplifiedKycCapRoom = {
  currentBalance: number;
  remaining: number;
  cap: number;
  pctUsed: number;
};

export type FieldAgentTodayCollections = {
  customerIds: string[];
  totalAmount: number;
  items: FieldAgentTodayCollection[];
  batchStatus?: CollectionBatchStatus;
  batchId?: string;
  batchSequence?: number;
  postedBatchesTodayCount?: number;
  postedTotalToday?: number;
  combinedTotalToday?: number;
  /** Customer ID → total already posted today in earlier batches by this agent (used for Batch #2 duplicate guard). */
  postedCustomerTotalsToday?: Record<string, number>;
  /** Customer ID → all same-day credits (initial deposit, counter deposit, earlier batch, or cross-account same phone/ID). */
  sameDayCreditsByCustomer?: Record<string, SameDayCustomerCreditSummary>;
  /** Simplified KYC customers assigned to this agent who are approaching or at the balance cap (>=70% used or <=GHS 500 remaining). */
  simplifiedKycRoomByCustomer?: Record<string, SimplifiedKycCapRoom>;
  /** Active Susu customers assigned to this agent with 7+ days since their last posted contribution. */
  dormantDaysByCustomer?: Record<string, number>;
  unlockReason?: string;
  /** Earlier-date draft/rejected batches with recorded lines that were never submitted. */
  priorUnsubmittedBatches?: PriorUnsubmittedBatchSummary[];
};

export type SameDayDuplicateMatch = {
  lineId: string;
  customerId: string;
  customerName: string;
  accountNumber?: string;
  lineAmount: number;
  existingAmount: number;
  exactAmountMatch: boolean;
  source: "posted_batch" | "counter_or_initial_deposit" | "same_batch";
  matchType?: "same_account" | "same_phone";
  matchedCustomerName?: string;
  matchedAccountNumber?: string;
  requiresWrittenReason?: boolean;
  existingNotes?: string;
  existingCreatedAt: string;
};

type AgentContext = {
  tenantId: string;
  userId: string;
  role: string;
  branchId?: string;
};

type CoordinatorContext = {
  tenantId: string;
  userId: string;
  role: string;
  branchId?: string;
  scopeType: "head_office" | "branch";
};

const addLineSchema = z.object({
  customerId: z.string().min(1),
  amount: z.number().positive(),
  transactionBranchId: z.string().min(1),
  notes: z.string().optional(),
  clientLineId: z.string().optional()
});

const memoryBatches = new Map<string, CollectionBatch>();

export function listMemoryCollectionBatchesForTenant(tenantId: string): CollectionBatch[] {
  return [...memoryBatches.values()].filter((b) => b.tenantId === tenantId);
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function isMissingSequenceColumnError(message?: string): boolean {
  return Boolean(message && /batch_sequence|unlocked_by|unlock_reason|unlocked_at/i.test(message));
}

function findMemoryBatchesForAgentDate(
  tenantId: string,
  agentId: string,
  date: string
): CollectionBatch[] {
  return [...memoryBatches.values()]
    .filter((b) => b.tenantId === tenantId && b.fieldAgentId === agentId && b.businessDate === date)
    .sort((a, b) => b.batchSequence - a.batchSequence);
}

function findLatestMemoryBatch(
  tenantId: string,
  agentId: string,
  date: string
): CollectionBatch | null {
  return findMemoryBatchesForAgentDate(tenantId, agentId, date)[0] ?? null;
}

function aggregateItems(lines: CollectionBatchLine[]): FieldAgentTodayCollection[] {
  const grouped = new Map<
    string,
    { amount: number; firstCreatedAt: string; entryCount: number; order: number }
  >();
  let order = 0;
  for (const line of lines) {
    const existing = grouped.get(line.customerId);
    if (!existing) {
      grouped.set(line.customerId, {
        amount: line.amount,
        firstCreatedAt: line.createdAt,
        entryCount: 1,
        order: order++
      });
      continue;
    }
    existing.amount += line.amount;
    existing.entryCount += 1;
    if (line.createdAt < existing.firstCreatedAt) {
      existing.firstCreatedAt = line.createdAt;
    }
  }
  return [...grouped.entries()]
    .sort(([, a], [, b]) => {
      const cmp = a.firstCreatedAt.localeCompare(b.firstCreatedAt);
      return cmp !== 0 ? cmp : a.order - b.order;
    })
    .map(([customerId, row]) => ({
      customerId,
      amount: row.amount,
      createdAt: row.firstCreatedAt,
      entryCount: row.entryCount
    }));
}

function toTodayCollections(
  batch: CollectionBatch | null,
  postedSummary?: {
    count: number;
    totalAmount: number;
    customerTotals?: Record<string, number>;
  }
): FieldAgentTodayCollections {
  const postedCount = postedSummary?.count ?? (batch?.status === "posted" ? 1 : 0);
  const postedTotal =
    postedSummary?.totalAmount ?? (batch?.status === "posted" ? batch.totalAmount : 0);
  const postedCustomerTotalsToday =
    postedSummary?.customerTotals && Object.keys(postedSummary.customerTotals).length > 0
      ? postedSummary.customerTotals
      : undefined;
  if (!batch) {
    return {
      customerIds: [],
      totalAmount: 0,
      items: [],
      postedBatchesTodayCount: postedCount,
      postedTotalToday: postedTotal,
      combinedTotalToday: postedTotal,
      ...(postedCustomerTotalsToday ? { postedCustomerTotalsToday } : {})
    };
  }
  const combinedTotalToday =
    batch.status === "posted"
      ? postedTotal
      : Math.round((postedTotal + batch.totalAmount) * 100) / 100;
  if (batch.lines.length === 0) {
    return {
      customerIds: [],
      totalAmount: batch.totalAmount,
      items: [],
      batchStatus: batch.status,
      batchId: batch.id,
      batchSequence: batch.batchSequence,
      postedBatchesTodayCount: postedCount,
      postedTotalToday: postedTotal,
      combinedTotalToday,
      ...(postedCustomerTotalsToday ? { postedCustomerTotalsToday } : {}),
      unlockReason: batch.unlockReason
    };
  }
  const items = aggregateItems(batch.lines);
  return {
    customerIds: items.map((i) => i.customerId),
    totalAmount: batch.totalAmount,
    items,
    batchStatus: batch.status,
    batchId: batch.id,
    batchSequence: batch.batchSequence,
    postedBatchesTodayCount: postedCount,
    postedTotalToday: postedTotal,
    combinedTotalToday,
    ...(postedCustomerTotalsToday ? { postedCustomerTotalsToday } : {}),
    unlockReason: batch.unlockReason
  };
}

async function hydrateBatchFromRow(batchRow: Record<string, unknown>): Promise<CollectionBatch> {
  const supabase = getSupabaseAdminClient();
  const lines: CollectionBatchLine[] = [];
  if (supabase) {
    const { data: lineRows, error: lineErr } = await supabase
      .from("field_agent_collection_batch_lines")
      .select("id, customer_id, amount, notes, client_line_id, transaction_id, created_at")
      .eq("batch_id", String(batchRow.id))
      .order("created_at", { ascending: true });

    if (lineErr) {
      throw new Error(`Failed to load batch lines: ${lineErr.message}`);
    }

    for (const row of lineRows ?? []) {
      lines.push({
        id: String(row.id),
        customerId: String(row.customer_id),
        amount: Number(row.amount),
        notes: row.notes ?? undefined,
        clientLineId: row.client_line_id ?? undefined,
        transactionId: row.transaction_id ?? undefined,
        createdAt: row.created_at
      });
    }
  }

  const computedTotal = Math.round(lines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;

  return {
    id: String(batchRow.id),
    tenantId: String(batchRow.tenant_id),
    fieldAgentId: String(batchRow.field_agent_id),
    businessDate: String(batchRow.business_date).slice(0, 10),
    batchSequence: Math.max(1, Number(batchRow.batch_sequence ?? 1)),
    status: batchRow.status as CollectionBatchStatus,
    totalAmount: computedTotal,
    lineCount: lines.length,
    calloverReportId: (batchRow.callover_report_id as string | null) ?? undefined,
    agentNotes: (batchRow.agent_notes as string | null) ?? undefined,
    submittedAt: (batchRow.submitted_at as string | null) ?? undefined,
    postedAt: (batchRow.posted_at as string | null) ?? undefined,
    postedBy: (batchRow.posted_by as string | null) ?? undefined,
    cashReceivedAmount:
      batchRow.cash_received_amount != null ? Number(batchRow.cash_received_amount) : undefined,
    cashVariance: batchRow.cash_variance != null ? Number(batchRow.cash_variance) : undefined,
    cashVarianceStatus: (batchRow.cash_variance_status as CashVarianceStatus | null) ?? undefined,
    cashReceivedAt: (batchRow.cash_received_at as string | null) ?? undefined,
    cashReceivedBy: (batchRow.cash_received_by as string | null) ?? undefined,
    unlockedBy: (batchRow.unlocked_by as string | null) ?? undefined,
    unlockReason: (batchRow.unlock_reason as string | null) ?? undefined,
    unlockedAt: (batchRow.unlocked_at as string | null) ?? undefined,
    lines
  };
}

async function loadBatchById(tenantId: string, batchId: string): Promise<CollectionBatch | null> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data: batchRow, error } = await supabase
      .from("field_agent_collection_batches")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("id", batchId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to load collection batch: ${error.message}`);
    }
    if (!batchRow) {
      return null;
    }
    return hydrateBatchFromRow(batchRow as Record<string, unknown>);
  }

  const found = memoryBatches.get(batchId);
  return found && found.tenantId === tenantId ? found : null;
}

async function loadBatchRow(
  tenantId: string,
  fieldAgentId: string,
  businessDate: string
): Promise<CollectionBatch | null> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    let { data: rows, error } = await supabase
      .from("field_agent_collection_batches")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("field_agent_id", fieldAgentId)
      .eq("business_date", businessDate)
      .order("batch_sequence", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1);

    if (error && isMissingSequenceColumnError(error.message)) {
      const retry = await supabase
        .from("field_agent_collection_batches")
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("field_agent_id", fieldAgentId)
        .eq("business_date", businessDate)
        .order("created_at", { ascending: false })
        .limit(1);
      rows = retry.data;
      error = retry.error;
    }

    if (error) {
      throw new Error(`Failed to load collection batch: ${error.message}`);
    }
    const batchRow = rows?.[0];
    if (!batchRow) {
      return null;
    }
    return hydrateBatchFromRow(batchRow as Record<string, unknown>);
  }

  return findLatestMemoryBatch(tenantId, fieldAgentId, businessDate);
}

async function loadPostedSummaryForDay(
  tenantId: string,
  fieldAgentId: string,
  businessDate: string
): Promise<{ count: number; totalAmount: number; customerTotals: Record<string, number> }> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("field_agent_collection_batches")
      .select("id, total_amount")
      .eq("tenant_id", tenantId)
      .eq("field_agent_id", fieldAgentId)
      .eq("business_date", businessDate)
      .eq("status", "posted");
    if (error) {
      return { count: 0, totalAmount: 0, customerTotals: {} };
    }
    const rows = data ?? [];
    const totalAmount =
      Math.round(rows.reduce((sum, r) => sum + Number(r.total_amount ?? 0), 0) * 100) / 100;
    const customerTotals: Record<string, number> = {};
    const postedBatchIds = rows.map((r) => String(r.id));
    if (postedBatchIds.length > 0) {
      const { data: lineRows } = await supabase
        .from("field_agent_collection_batch_lines")
        .select("customer_id, amount")
        .in("batch_id", postedBatchIds);
      for (const lr of lineRows ?? []) {
        const cid = String(lr.customer_id);
        customerTotals[cid] =
          Math.round(((customerTotals[cid] ?? 0) + Number(lr.amount ?? 0)) * 100) / 100;
      }
    }
    return { count: rows.length, totalAmount, customerTotals };
  }

  const posted = findMemoryBatchesForAgentDate(tenantId, fieldAgentId, businessDate).filter(
    (b) => b.status === "posted"
  );
  const customerTotals: Record<string, number> = {};
  for (const b of posted) {
    for (const l of b.lines) {
      customerTotals[l.customerId] =
        Math.round(((customerTotals[l.customerId] ?? 0) + l.amount) * 100) / 100;
    }
  }
  return {
    count: posted.length,
    totalAmount: Math.round(posted.reduce((sum, b) => sum + b.totalAmount, 0) * 100) / 100,
    customerTotals
  };
}

type BatchHeader = {
  id: string;
  tenantId: string;
  fieldAgentId: string;
  businessDate: string;
  batchSequence: number;
  status: CollectionBatchStatus;
  totalAmount: number;
  lineCount: number;
};

async function loadBatchHeader(
  tenantId: string,
  fieldAgentId: string,
  businessDate: string
): Promise<BatchHeader | null> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    let { data: rows, error } = await supabase
      .from("field_agent_collection_batches")
      .select("id, tenant_id, field_agent_id, business_date, batch_sequence, status, total_amount, line_count")
      .eq("tenant_id", tenantId)
      .eq("field_agent_id", fieldAgentId)
      .eq("business_date", businessDate)
      .order("batch_sequence", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1);

    if (error && isMissingSequenceColumnError(error.message)) {
      const retry = await supabase
        .from("field_agent_collection_batches")
        .select("id, tenant_id, field_agent_id, business_date, status, total_amount, line_count")
        .eq("tenant_id", tenantId)
        .eq("field_agent_id", fieldAgentId)
        .eq("business_date", businessDate)
        .order("created_at", { ascending: false })
        .limit(1);
      rows = retry.data as typeof rows;
      error = retry.error;
    }

    if (error) {
      throw new Error(`Failed to load collection batch: ${error.message}`);
    }
    const batchRow = rows?.[0];
    if (!batchRow) {
      return null;
    }

    return {
      id: String(batchRow.id),
      tenantId: batchRow.tenant_id,
      fieldAgentId: batchRow.field_agent_id,
      businessDate: String(batchRow.business_date).slice(0, 10),
      batchSequence: Math.max(1, Number((batchRow as { batch_sequence?: unknown }).batch_sequence ?? 1)),
      status: batchRow.status as CollectionBatchStatus,
      totalAmount: Number(batchRow.total_amount ?? 0),
      lineCount: Number(batchRow.line_count ?? 0)
    };
  }

  const batch = findLatestMemoryBatch(tenantId, fieldAgentId, businessDate);
  if (!batch) {
    return null;
  }
  return {
    id: batch.id,
    tenantId: batch.tenantId,
    fieldAgentId: batch.fieldAgentId,
    businessDate: batch.businessDate,
    batchSequence: batch.batchSequence,
    status: batch.status,
    totalAmount: batch.totalAmount,
    lineCount: batch.lineCount
  };
}

async function markBatchPendingApproval(
  batch: BatchHeader,
  calloverReportId: string,
  agentNotes?: string
): Promise<void> {
  const submittedAt = new Date().toISOString();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("field_agent_collection_batches")
      .update({
        status: "pending_approval",
        submitted_at: submittedAt,
        callover_report_id: calloverReportId,
        agent_notes: agentNotes ?? null,
        updated_at: submittedAt
      })
      .eq("id", batch.id);
    if (error) {
      throw new Error(`Failed to submit collection batch: ${error.message}`);
    }
    return;
  }

  const memoryBatch = memoryBatches.get(batch.id);
  if (memoryBatch) {
    memoryBatch.status = "pending_approval";
    memoryBatch.submittedAt = submittedAt;
    memoryBatch.calloverReportId = calloverReportId;
    memoryBatch.agentNotes = agentNotes;
  }
}

async function persistBatch(batch: CollectionBatch): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const fullRow = {
      id: batch.id,
      tenant_id: batch.tenantId,
      field_agent_id: batch.fieldAgentId,
      business_date: batch.businessDate,
      batch_sequence: batch.batchSequence,
      status: batch.status,
      total_amount: batch.totalAmount,
      line_count: batch.lineCount,
      callover_report_id: batch.calloverReportId ?? null,
      agent_notes: batch.agentNotes ?? null,
      submitted_at: batch.submittedAt ?? null,
      posted_at: batch.postedAt ?? null,
      posted_by: batch.postedBy ?? null,
      cash_received_amount: batch.cashReceivedAmount ?? null,
      cash_variance: batch.cashVariance ?? null,
      cash_variance_status: batch.cashVarianceStatus ?? null,
      cash_received_at: batch.cashReceivedAt ?? null,
      cash_received_by: batch.cashReceivedBy ?? null,
      unlocked_by: batch.unlockedBy ?? null,
      unlock_reason: batch.unlockReason ?? null,
      unlocked_at: batch.unlockedAt ?? null,
      updated_at: new Date().toISOString()
    };

    let { error } = await supabase
      .from("field_agent_collection_batches")
      .upsert(fullRow, { onConflict: "id" });

    if (error && isMissingSequenceColumnError(error.message)) {
      const legacyRow = {
        id: fullRow.id,
        tenant_id: fullRow.tenant_id,
        field_agent_id: fullRow.field_agent_id,
        business_date: fullRow.business_date,
        status: fullRow.status,
        total_amount: fullRow.total_amount,
        line_count: fullRow.line_count,
        callover_report_id: fullRow.callover_report_id,
        agent_notes: fullRow.agent_notes,
        submitted_at: fullRow.submitted_at,
        posted_at: fullRow.posted_at,
        posted_by: fullRow.posted_by,
        cash_received_amount: fullRow.cash_received_amount,
        cash_variance: fullRow.cash_variance,
        cash_variance_status: fullRow.cash_variance_status,
        cash_received_at: fullRow.cash_received_at,
        cash_received_by: fullRow.cash_received_by,
        updated_at: fullRow.updated_at
      };
      const retry = await supabase
        .from("field_agent_collection_batches")
        .upsert(legacyRow, { onConflict: "id" });
      error = retry.error;
    }

    if (error) {
      throw new Error(`Failed to save collection batch: ${error.message}`);
    }
    return;
  }
  memoryBatches.set(batch.id, batch);
}

async function getOrCreateDraftBatch(
  tenantId: string,
  fieldAgentId: string,
  businessDate: string
): Promise<CollectionBatch> {
  const existing = await loadBatchRow(tenantId, fieldAgentId, businessDate);
  if (existing) {
    if (existing.status === "posted") {
      throw new Error(
        "Today's collections are already posted. Ask your coordinator to unlock an extra batch if you need to collect more today."
      );
    }
    if (existing.status === "pending_approval") {
      throw new Error("Collections are awaiting coordinator approval. Wait for posting before adding more.");
    }
    return existing;
  }

  const batch: CollectionBatch = {
    id: randomUUID(),
    tenantId,
    fieldAgentId,
    businessDate,
    batchSequence: 1,
    status: "draft",
    totalAmount: 0,
    lineCount: 0,
    lines: []
  };
  await persistBatch(batch);
  return batch;
}

async function listAgentPriorUnsubmittedBatches(
  tenantId: string,
  fieldAgentId: string,
  beforeDate: string
): Promise<PriorUnsubmittedBatchSummary[]> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("field_agent_collection_batches")
      .select("id, business_date, status, total_amount, line_count")
      .eq("tenant_id", tenantId)
      .eq("field_agent_id", fieldAgentId)
      .lt("business_date", beforeDate)
      .in("status", ["draft", "rejected"])
      .gt("line_count", 0)
      .order("business_date", { ascending: true })
      .limit(14);
    if (error) {
      return [];
    }
    return (data ?? []).map((row) => ({
      id: String(row.id),
      businessDate: String(row.business_date).slice(0, 10),
      status: row.status as CollectionBatchStatus,
      totalAmount: Number(row.total_amount ?? 0),
      lineCount: Number(row.line_count ?? 0)
    }));
  }

  const out: PriorUnsubmittedBatchSummary[] = [];
  for (const b of memoryBatches.values()) {
    if (
      b.tenantId === tenantId &&
      b.fieldAgentId === fieldAgentId &&
      b.businessDate < beforeDate &&
      (b.status === "draft" || b.status === "rejected") &&
      b.lineCount > 0
    ) {
      out.push({
        id: b.id,
        businessDate: b.businessDate,
        status: b.status,
        totalAmount: b.totalAmount,
        lineCount: b.lineCount
      });
    }
  }
  return out.sort((a, b) => a.businessDate.localeCompare(b.businessDate));
}

async function loadAgentSimplifiedKycRoom(
  tenantId: string,
  fieldAgentId: string,
  batch: CollectionBatch | null
): Promise<Record<string, SimplifiedKycCapRoom>> {
  const formSetup = await getRegistrationFormSetup(tenantId);
  const cap = formSetup.simplifiedKyc.maxBalanceGhs;
  if (!cap || cap <= 0) {
    return {};
  }

  let simplifiedIds: string[] = [];
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    try {
      const data = await collectSupabasePages<{ id: string }>(async (from, to) => {
        const { data: page, error } = await supabase
          .from("customers")
          .select("id")
          .eq("tenant_id", tenantId)
          .eq("assigned_field_agent_id", fieldAgentId)
          .eq("status", "active")
          .eq("kyc_tier", "simplified")
          .order("id", { ascending: true })
          .range(from, to);
        return { data: page ?? [], error };
      });
      if (data.length === 0) {
        return {};
      }
      simplifiedIds = data.map((r) => String(r.id));
    } catch {
      return {};
    }
  } else {
    const all = await listCustomers(tenantId, { agentId: fieldAgentId, status: "active", light: true });
    simplifiedIds = all.filter((c) => c.kycTier === "simplified").map((c) => c.id);
    if (simplifiedIds.length === 0) {
      return {};
    }
  }

  const pendingInBatchByCustomer = new Map<string, number>();
  for (const line of batch?.lines ?? []) {
    if (!line.transactionId) {
      pendingInBatchByCustomer.set(
        line.customerId,
        Math.round(((pendingInBatchByCustomer.get(line.customerId) ?? 0) + line.amount) * 100) / 100
      );
    }
  }

  const balanceByCustomer = new Map<string, number>();
  if (supabase) {
    const CHUNK = 100;
    for (let i = 0; i < simplifiedIds.length; i += CHUNK) {
      const slice = simplifiedIds.slice(i, i + CHUNK);
      let txRows: Array<Record<string, unknown>> = [];
      try {
        txRows = await collectSupabasePages<Record<string, unknown>>(async (from, to) => {
          const { data, error } = await supabase
            .from("customer_transactions")
            .select("customer_id, type, amount, reversed_at")
            .eq("tenant_id", tenantId)
            .in("customer_id", slice)
            .is("reversed_at", null)
            .order("id", { ascending: true })
            .range(from, to);
          return { data: (data ?? []) as Record<string, unknown>[], error };
        });
      } catch {
        txRows = [];
      }
      for (const row of txRows) {
        const cid = String(row.customer_id);
        const amt = Number(row.amount ?? 0);
        const prev = balanceByCustomer.get(cid) ?? 0;
        if (row.type === "daily_susu" || row.type === "deposit") {
          balanceByCustomer.set(cid, prev + amt);
        } else if (row.type === "withdrawal") {
          balanceByCustomer.set(cid, prev - amt);
        }
      }
    }
  } else {
    await Promise.all(
      simplifiedIds.map(async (cid) => {
        balanceByCustomer.set(cid, await computeCustomerBalance(tenantId, cid));
      })
    );
  }

  const out: Record<string, SimplifiedKycCapRoom> = {};
  for (const cid of simplifiedIds) {
    const currentBalance = Math.max(
      0,
      Math.round(((balanceByCustomer.get(cid) ?? 0) + (pendingInBatchByCustomer.get(cid) ?? 0)) * 100) /
        100
    );
    const remaining = Math.max(0, Math.round((cap - currentBalance) * 100) / 100);
    const pctUsed = Math.min(100, Math.round((currentBalance / cap) * 100));
    if (pctUsed >= 70 || remaining <= 500) {
      out[cid] = { currentBalance, remaining, cap, pctUsed };
    }
  }
  return out;
}

async function loadAgentDormantDaysMap(
  tenantId: string,
  fieldAgentId: string
): Promise<Record<string, number>> {
  const { listDormantSusuCustomers } = await import("./susuRiskAlertsService.js");
  const alerts = await listDormantSusuCustomers(tenantId, { days: 7, agentId: fieldAgentId });
  const out: Record<string, number> = {};
  for (const alert of alerts) {
    if (alert.daysInactive >= 7) {
      out[alert.customerId] = alert.daysInactive;
    }
  }
  return out;
}

export async function getAgentTodayCollections(context: AgentContext): Promise<FieldAgentTodayCollections> {
  const businessDate = todayDate();
  const [batch, postedSummary, priorUnsubmittedBatches, sameDayCreditsByCustomer, dormantDaysByCustomer] =
    await Promise.all([
      loadBatchRow(context.tenantId, context.userId, businessDate),
      loadPostedSummaryForDay(context.tenantId, context.userId, businessDate),
      listAgentPriorUnsubmittedBatches(context.tenantId, context.userId, businessDate),
      loadAgentSameDayCustomerCredits(context.tenantId, context.userId, businessDate),
      loadAgentDormantDaysMap(context.tenantId, context.userId).catch(
        () => ({}) as Record<string, number>
      )
    ]);
  const [summary, simplifiedKycRoomByCustomer] = await Promise.all([
    Promise.resolve(toTodayCollections(batch, postedSummary)),
    loadAgentSimplifiedKycRoom(context.tenantId, context.userId, batch).catch(
      () => ({}) as Record<string, SimplifiedKycCapRoom>
    )
  ]);
  const enrichedItems = await enrichTodayCollectionItems(context.tenantId, summary.items);
  return {
    ...summary,
    items: enrichedItems,
    ...(Object.keys(sameDayCreditsByCustomer).length > 0 ? { sameDayCreditsByCustomer } : {}),
    ...(Object.keys(simplifiedKycRoomByCustomer).length > 0 ? { simplifiedKycRoomByCustomer } : {}),
    ...(Object.keys(dormantDaysByCustomer).length > 0 ? { dormantDaysByCustomer } : {}),
    priorUnsubmittedBatches
  };
}

type FastCollectionCustomer = {
  id: string;
  status: string;
  assignedFieldAgentId?: string;
  fullName: string;
  accountNumber?: string;
  phone?: string;
  kycTier?: string;
};

async function loadFastCustomerForCollection(
  tenantId: string,
  customerId: string
): Promise<FastCollectionCustomer | null> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const customer = await getCustomerById(tenantId, customerId);
    if (!customer) {
      return null;
    }
    return {
      id: customer.id,
      status: customer.status,
      assignedFieldAgentId: customer.assignedFieldAgentId,
      fullName: customer.fullName,
      accountNumber: customer.accountNumber,
      phone: customer.phone,
      kycTier: customer.kycTier
    };
  }

  let { data, error } = await supabase
    .from("customers")
    .select("id, status, assigned_field_agent_id, full_name, account_number, phone, kyc_tier")
    .eq("tenant_id", tenantId)
    .eq("id", customerId)
    .maybeSingle();

  if (error && /kyc_tier/i.test(error.message)) {
    const retry = await supabase
      .from("customers")
      .select("id, status, assigned_field_agent_id, full_name, account_number, phone")
      .eq("tenant_id", tenantId)
      .eq("id", customerId)
      .maybeSingle();
    data = retry.data ? { ...retry.data, kyc_tier: null } : null;
    error = retry.error;
  }

  if (error) {
    throw new Error(`Failed to fetch customer: ${error.message}`);
  }
  if (!data) {
    return null;
  }

  return {
    id: String(data.id),
    status: String(data.status),
    assignedFieldAgentId: data.assigned_field_agent_id
      ? String(data.assigned_field_agent_id)
      : undefined,
    fullName: String(data.full_name ?? data.id),
    accountNumber: data.account_number ? String(data.account_number) : undefined,
    phone: data.phone ? String(data.phone) : undefined,
    kycTier: data.kyc_tier ? String(data.kyc_tier) : undefined
  };
}

export async function addCollectionBatchLine(
  context: AgentContext,
  input: unknown
): Promise<FieldAgentTodayCollections> {
  const payload = addLineSchema.parse(input);
  const businessDate = todayDate();

  // Fetch customer (lightweight 7-column lookup — no base64 photos or unused balance/agent joins),
  // active draft batch, and today's posted summary concurrently to cut save latency dramatically.
  const [customer, batch, postedSummary] = await Promise.all([
    loadFastCustomerForCollection(context.tenantId, payload.customerId),
    getOrCreateDraftBatch(context.tenantId, context.userId, businessDate),
    loadPostedSummaryForDay(context.tenantId, context.userId, businessDate)
  ]);

  if (!customer) {
    throw new Error("Customer not found");
  }
  if (customer.status !== "active") {
    throw new Error("Customer is not active");
  }
  if (context.role === "field_agent" && customer.assignedFieldAgentId !== context.userId) {
    throw new Error("This customer is not assigned to you");
  }

  if (payload.clientLineId) {
    const dup = batch.lines.find((l) => l.clientLineId === payload.clientLineId);
    if (dup) {
      const dupSummary = toTodayCollections(batch, postedSummary);
      return {
        ...dupSummary,
        items: await enrichTodayCollectionItems(context.tenantId, dupSummary.items)
      };
    }
  }

  // Enforce BoG Tier 1 Simplified KYC balance cap upfront so agents know immediately
  // in the field instead of blocking end-of-day call-over batch posting.
  if (customer.kycTier === "simplified") {
    const [formSetup, currentBalance] = await Promise.all([
      getRegistrationFormSetup(context.tenantId),
      computeCustomerBalance(context.tenantId, customer.id)
    ]);
    const cap = formSetup.simplifiedKyc.maxBalanceGhs;
    if (cap > 0) {
      const pendingInBatch = batch.lines
        .filter((l) => l.customerId === customer.id && !l.transactionId)
        .reduce((sum, l) => sum + l.amount, 0);
      const projected = Math.round((currentBalance + pendingInBatch + payload.amount) * 100) / 100;
      if (projected > cap) {
        const remaining = Math.max(0, Math.round((cap - currentBalance - pendingInBatch) * 100) / 100);
        const label = customer.accountNumber
          ? `${customer.fullName} (${customer.accountNumber})`
          : customer.fullName;
        throw new Error(
          `${label} has reached the Simplified KYC (Tier 1) balance cap of GHS ${formatAccountAmount(cap)} (current balance: GHS ${formatAccountAmount(currentBalance)}${pendingInBatch > 0 ? ` + GHS ${formatAccountAmount(pendingInBatch)} in today's batch` : ""}, remaining room: GHS ${formatAccountAmount(remaining)}). Upgrade this customer to Full KYC with a valid ID document before collecting more.`
        );
      }
    }
  }

  const line: CollectionBatchLine = {
    id: randomUUID(),
    customerId: payload.customerId,
    amount: payload.amount,
    notes: payload.notes,
    clientLineId: payload.clientLineId,
    createdAt: new Date().toISOString()
  };

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase.from("field_agent_collection_batch_lines").insert({
      id: line.id,
      batch_id: batch.id,
      tenant_id: context.tenantId,
      customer_id: line.customerId,
      amount: line.amount,
      notes: line.notes ?? null,
      client_line_id: line.clientLineId ?? null
    });
    if (error) {
      throw new Error(`Failed to save collection line: ${error.message}`);
    }
  }

  batch.lines.push(line);
  batch.totalAmount = Math.round(batch.lines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;
  batch.lineCount = batch.lines.length;

  const summary = toTodayCollections(batch, postedSummary);
  const onlyCurrentCustomer =
    summary.items.length === 1 && summary.items[0].customerId === customer.id;

  const updateHeaderPromise = supabase
    ? supabase
        .from("field_agent_collection_batches")
        .update({
          total_amount: batch.totalAmount,
          line_count: batch.lineCount,
          updated_at: new Date().toISOString()
        })
        .eq("id", batch.id)
        .then(({ error }) => {
          if (error) {
            throw new Error(`Failed to update collection batch totals: ${error.message}`);
          }
        })
    : persistBatch(batch);

  const enrichPromise = onlyCurrentCustomer
    ? Promise.resolve(
        summary.items.map((item) => ({
          ...item,
          customerName: customer.fullName,
          ...(customer.accountNumber ? { accountNumber: customer.accountNumber } : {}),
          ...(customer.phone ? { customerPhone: customer.phone } : {})
        }))
      )
    : enrichTodayCollectionItems(context.tenantId, summary.items);

  const [, enrichedItems] = await Promise.all([updateHeaderPromise, enrichPromise]);

  return {
    ...summary,
    items: enrichedItems
  };
}

export async function uncollectCustomerFromDraftBatch(
  context: AgentContext,
  customerId: string
): Promise<FieldAgentTodayCollections> {
  const cleanCustomerId = customerId.trim();
  if (!cleanCustomerId) {
    throw new Error("Customer ID is required");
  }

  const businessDate = todayDate();
  const [batch, postedSummary] = await Promise.all([
    loadBatchRow(context.tenantId, context.userId, businessDate),
    loadPostedSummaryForDay(context.tenantId, context.userId, businessDate)
  ]);

  if (!batch) {
    throw new Error("No open collection batch found for today");
  }
  if (batch.status === "pending_approval") {
    throw new Error(
      "Today's batch is already awaiting coordinator approval. Ask your coordinator to return or edit it."
    );
  }
  if (batch.status === "posted") {
    throw new Error(
      "Today's batch is already posted. An admin or coordinator must reverse the posted transaction."
    );
  }

  const matchingLines = batch.lines.filter((l) => l.customerId === cleanCustomerId);
  if (matchingLines.length === 0) {
    const summary = toTodayCollections(batch, postedSummary);
    return {
      ...summary,
      items: await enrichTodayCollectionItems(context.tenantId, summary.items)
    };
  }

  if (matchingLines.some((l) => Boolean(l.transactionId))) {
    throw new Error(
      "This collection is already posted to the customer's account and cannot be uncollected."
    );
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error: delErr } = await supabase
      .from("field_agent_collection_batch_lines")
      .delete()
      .eq("batch_id", batch.id)
      .eq("customer_id", cleanCustomerId)
      .is("transaction_id", null);
    if (delErr) {
      throw new Error(`Failed to uncollect customer: ${delErr.message}`);
    }
  }

  batch.lines = batch.lines.filter((l) => l.customerId !== cleanCustomerId);
  batch.totalAmount = Math.round(batch.lines.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;
  batch.lineCount = batch.lines.length;

  const summary = toTodayCollections(batch, postedSummary);
  const updateHeaderPromise = supabase
    ? supabase
        .from("field_agent_collection_batches")
        .update({
          total_amount: batch.totalAmount,
          line_count: batch.lineCount,
          updated_at: new Date().toISOString()
        })
        .eq("id", batch.id)
        .then(({ error }) => {
          if (error) {
            throw new Error(`Failed to update collection batch totals: ${error.message}`);
          }
        })
    : persistBatch(batch);

  const [, enrichedItems] = await Promise.all([
    updateHeaderPromise,
    enrichTodayCollectionItems(context.tenantId, summary.items)
  ]);

  return {
    ...summary,
    items: enrichedItems
  };
}

export async function submitCollectionBatchForApproval(
  context: AgentContext,
  calloverInput: Partial<SubmitCalloverInput> & { businessDate?: string }
): Promise<{ batchId: string; status: CollectionBatchStatus; calloverReportId: string }> {
  const requestedDate =
    typeof calloverInput?.businessDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(calloverInput.businessDate.trim())
      ? calloverInput.businessDate.trim()
      : todayDate();
  const businessDate = requestedDate;
  const hasExplicitLines = Array.isArray(calloverInput?.lines) && calloverInput.lines.length > 0;
  let batch: BatchHeader | null = null;
  let loadedBatchLines: CollectionBatchLine[] = [];
  if (hasExplicitLines) {
    batch = await loadBatchHeader(context.tenantId, context.userId, businessDate);
  } else {
    const fullBatch = await loadBatchRow(context.tenantId, context.userId, businessDate);
    batch = fullBatch;
    loadedBatchLines = fullBatch?.lines ?? [];
  }
  if (!batch || batch.lineCount <= 0) {
    throw new Error("Record at least one collection before sending for approval");
  }
  if (batch.status !== "draft" && batch.status !== "rejected") {
    throw new Error("This batch cannot be submitted in its current status");
  }

  let effectiveLines = calloverInput.lines;
  let effectiveSummary = calloverInput.summary;
  if (!hasExplicitLines) {
    const byCustomer = new Map<string, number>();
    for (const line of loadedBatchLines) {
      byCustomer.set(
        line.customerId,
        Math.round(((byCustomer.get(line.customerId) ?? 0) + line.amount) * 100) / 100
      );
    }
    const customerMap = await getCustomersByIdsLite(context.tenantId, [...byCustomer.keys()]);
    effectiveLines = [...byCustomer.entries()].map(([customerId, amount]) => ({
      customerId,
      customerName: customerMap.get(customerId)?.fullName ?? customerId,
      documentAmount: amount,
      appAmount: amount,
      varianceType: "match" as const
    }));
    const total = Math.round(effectiveLines.reduce((s, l) => s + l.appAmount, 0) * 100) / 100;
    effectiveSummary = {
      totalDocument: total,
      totalApp: total,
      totalVariance: 0,
      unresolvedCount: 0
    };
  }

  const callover = await submitCalloverReport(context.tenantId, context.userId, {
    ...calloverInput,
    lines: effectiveLines,
    summary: effectiveSummary,
    reportDate: calloverInput.reportDate ?? businessDate
  });
  await markBatchPendingApproval(batch, callover.id, calloverInput.agentNotes);

  void notifyTenantStaff({
    tenantId: context.tenantId,
    roles: ["admin", "coordinator"],
    kind: "collection_batch_pending",
    title: "Collection batch awaiting approval",
    body: `Field agent submitted GHS ${formatAccountAmount(batch.totalAmount)} for ${businessDate} (${batch.lineCount} lines).`
  }).catch(() => {
    /* non-blocking */
  });

  return { batchId: batch.id, status: "pending_approval", calloverReportId: callover.id };
}

export type PendingCollectionBatchView = CollectionBatch & {
  fieldAgentName: string;
  fieldAgentEmail?: string;
  branchId?: string;
  hasReportedDifferences?: boolean;
  reportedDifferences?: CalloverReportLineInput[];
  hasSameDayDuplicates?: boolean;
  sameDayDuplicates?: SameDayDuplicateMatch[];
  /** Same-day Savings initial deposits registered/assigned to this mobilizer. */
  initialDepositHandover?: AgentInitialDepositHandover;
  /** Batch total + Savings initial deposits still held by the mobilizer. */
  expectedCashHandover?: number;
};

function isSystemFeeOrLoanNote(notes: string | undefined): boolean {
  if (!notes) {
    return false;
  }
  const lower = notes.toLowerCase();
  return (
    lower.includes("susu_comm_tx:") ||
    lower.includes("susu_comm_refund:") ||
    lower.includes("sms_charge:") ||
    lower.includes("loan_disburse:") ||
    lower.includes("loan_repay:") ||
    lower.includes("loan_repay_reverse:")
  );
}

type ExistingDayCredit = {
  id: string;
  customerId: string;
  amount: number;
  notes?: string;
  createdAt: string;
};

type CustomerIdentityLite = {
  id: string;
  fullName: string;
  accountNumber?: string;
  phone?: string;
  phoneNorm: string;
};

function classifyCreditSource(notes: string | undefined): "posted_batch" | "initial_deposit" | "counter_deposit" {
  const lower = (notes ?? "").toLowerCase();
  if (lower.includes("batch ")) {
    return "posted_batch";
  }
  if (isOpeningChargeInitialDepositNote(lower)) {
    return "initial_deposit";
  }
  return "counter_deposit";
}

async function loadAllActiveDayCredits(
  tenantId: string,
  businessDate: string
): Promise<ExistingDayCredit[]> {
  const startIso = `${businessDate}T00:00:00.000Z`;
  const endIso = `${businessDate}T23:59:59.999Z`;
  const out: ExistingDayCredit[] = [];
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const pageSize = 1000;
    let offset = 0;
    let includeKind = true;
    for (;;) {
      const columns = includeKind
        ? "id, customer_id, type, amount, notes, created_at, reversed_at, execution_status, system_entry_kind"
        : "id, customer_id, type, amount, notes, created_at, reversed_at, execution_status";
      const { data, error } = await (supabase.from("customer_transactions") as unknown as {
        select: (columns: string) => any;
      })
        .select(columns)
        .eq("tenant_id", tenantId)
        .in("type", ["deposit", "daily_susu"])
        .gte("created_at", startIso)
        .lte("created_at", endIso)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + pageSize - 1);

      if (error) {
        if (includeKind && /system_entry_kind/i.test(error.message)) {
          includeKind = false;
          offset = 0;
          out.length = 0;
          continue;
        }
        throw new Error(`Failed to load same-day collections: ${error.message}`);
      }

      const batch = data ?? [];
      for (const row of batch) {
        const r = row as Record<string, unknown>;
        if (r.reversed_at != null) {
          continue;
        }
        const execStatus = typeof r.execution_status === "string" ? r.execution_status : null;
        if (execStatus && execStatus !== "completed" && execStatus !== "settled") {
          continue;
        }
        if (r.system_entry_kind) {
          continue;
        }
        const notes = r.notes != null ? String(r.notes) : undefined;
        if (isSystemFeeOrLoanNote(notes)) {
          continue;
        }
        out.push({
          id: String(r.id),
          customerId: String(r.customer_id),
          amount: Math.round(Number(r.amount ?? 0) * 100) / 100,
          notes,
          createdAt: String(r.created_at)
        });
      }
      if (batch.length < pageSize) {
        break;
      }
      offset += pageSize;
    }
    return out;
  }

  const allTx = await listTransactions(tenantId);
  for (const tx of allTx) {
    if (tx.type !== "deposit" && tx.type !== "daily_susu") {
      continue;
    }
    if (tx.reversedAt) {
      continue;
    }
    if (
      tx.executionStatus &&
      tx.executionStatus !== "completed" &&
      tx.executionStatus !== "bank_executed"
    ) {
      continue;
    }
    if (tx.createdAt < startIso || tx.createdAt > endIso) {
      continue;
    }
    if (isSystemFeeOrLoanNote(tx.notes)) {
      continue;
    }
    out.push({
      id: tx.id,
      customerId: tx.customerId,
      amount: Math.round(tx.amount * 100) / 100,
      notes: tx.notes,
      createdAt: tx.createdAt
    });
  }
  return out;
}

async function loadCustomerIdentities(
  tenantId: string,
  ids: string[]
): Promise<Map<string, CustomerIdentityLite>> {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  const map = new Map<string, CustomerIdentityLite>();
  if (uniqueIds.length === 0) {
    return map;
  }
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("customers")
      .select("id, full_name, account_number, phone")
      .eq("tenant_id", tenantId)
      .in("id", uniqueIds);
    if (!error && data) {
      for (const row of data) {
        const r = row as Record<string, unknown>;
        const id = String(r.id);
        map.set(id, {
          id,
          fullName: String(r.full_name ?? id),
          accountNumber: r.account_number ? String(r.account_number) : undefined,
          phone: r.phone != null ? String(r.phone) : undefined,
          phoneNorm: normalizePhoneForMatch(r.phone != null ? String(r.phone) : "")
        });
      }
      return map;
    }
  }
  await Promise.all(
    uniqueIds.map(async (cid) => {
      const cust = await getCustomerById(tenantId, cid).catch(() => null);
      if (cust) {
        map.set(cid, {
          id: cid,
          fullName: cust.fullName,
          accountNumber: cust.accountNumber,
          phone: cust.phone,
          phoneNorm: normalizePhoneForMatch(cust.phone)
        });
      }
    })
  );
  return map;
}

export async function enrichTodayCollectionItems(
  tenantId: string,
  items: FieldAgentTodayCollection[]
): Promise<FieldAgentTodayCollection[]> {
  if (items.length === 0) {
    return items;
  }
  const identities = await loadCustomerIdentities(
    tenantId,
    items.map((item) => item.customerId)
  );
  return items.map((item) => {
    const info = identities.get(item.customerId);
    if (!info) {
      return item;
    }
    return {
      ...item,
      customerName: info.fullName,
      ...(info.accountNumber ? { accountNumber: info.accountNumber } : {}),
      ...(info.phone ? { customerPhone: info.phone } : {})
    };
  });
}

/**
 * Loads all same-day credits (initial deposits, counter deposits, earlier posted batches,
 * and cross-account deposits sharing the same phone number) for a
 * field agent's assigned customers so the mobilizer app can warn before adding a duplicate.
 */
async function loadAgentSameDayCustomerCredits(
  tenantId: string,
  fieldAgentId: string,
  businessDate: string
): Promise<Record<string, SameDayCustomerCreditSummary>> {
  const dayCredits = await loadAllActiveDayCredits(tenantId, businessDate);
  if (dayCredits.length === 0) {
    return {};
  }

  let agentCustomers: CustomerIdentityLite[] = [];
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data } = await supabase
      .from("customers")
      .select("id, full_name, account_number, phone")
      .eq("tenant_id", tenantId)
      .eq("assigned_field_agent_id", fieldAgentId)
      .eq("status", "active");
    agentCustomers = (data ?? []).map((r) => ({
      id: String(r.id),
      fullName: String(r.full_name ?? r.id),
      accountNumber: r.account_number ? String(r.account_number) : undefined,
      phoneNorm: normalizePhoneForMatch(r.phone != null ? String(r.phone) : "")
    }));
  } else {
    const all = await listCustomers(tenantId, { agentId: fieldAgentId, status: "active", light: true });
    agentCustomers = all.map((c) => ({
      id: c.id,
      fullName: c.fullName,
      accountNumber: c.accountNumber,
      phoneNorm: normalizePhoneForMatch(c.phone)
    }));
  }

  if (agentCustomers.length === 0) {
    return {};
  }

  const creditCustMap = await loadCustomerIdentities(
    tenantId,
    dayCredits.map((c) => c.customerId)
  );

  const creditsByCustomerId = new Map<string, ExistingDayCredit[]>();
  const creditsByPhone = new Map<string, Array<{ credit: ExistingDayCredit; cust: CustomerIdentityLite }>>();

  for (const credit of dayCredits) {
    const list = creditsByCustomerId.get(credit.customerId) ?? [];
    list.push(credit);
    creditsByCustomerId.set(credit.customerId, list);

    const cust = creditCustMap.get(credit.customerId);
    if (cust?.phoneNorm) {
      const pList = creditsByPhone.get(cust.phoneNorm) ?? [];
      pList.push({ credit, cust });
      creditsByPhone.set(cust.phoneNorm, pList);
    }
  }

  const result: Record<string, SameDayCustomerCreditSummary> = {};
  for (const agentCust of agentCustomers) {
    const seenTxIds = new Set<string>();
    const entries: SameDayCreditEntry[] = [];

    for (const credit of creditsByCustomerId.get(agentCust.id) ?? []) {
      seenTxIds.add(credit.id);
      entries.push({
        amount: credit.amount,
        source: classifyCreditSource(credit.notes),
        customerName: agentCust.fullName,
        accountNumber: agentCust.accountNumber,
        notes: credit.notes,
        createdAt: credit.createdAt
      });
    }

    const crossMatches = agentCust.phoneNorm ? creditsByPhone.get(agentCust.phoneNorm) ?? [] : [];
    for (const { credit, cust } of crossMatches) {
      if (credit.customerId === agentCust.id || seenTxIds.has(credit.id)) {
        continue;
      }
      seenTxIds.add(credit.id);
      entries.push({
        amount: credit.amount,
        source: "cross_account",
        customerName: cust.fullName,
        accountNumber: cust.accountNumber,
        notes: credit.notes,
        createdAt: credit.createdAt
      });
    }

    if (entries.length > 0) {
      const totalAmount =
        Math.round(entries.reduce((sum, e) => sum + e.amount, 0) * 100) / 100;
      result[agentCust.id] = { totalAmount, entries };
    }
  }

  return result;
}

/**
 * Loads same-day Savings initial deposits registered/assigned to a field agent so the
 * coordinator handover card shows Batch + Initial Deposits Held by Mobilizer = Expected Cash.
 */
export async function loadAgentInitialDepositHandover(
  tenantId: string,
  fieldAgentId: string,
  businessDate: string,
  forBatchId?: string
): Promise<AgentInitialDepositHandover> {
  const startIso = `${businessDate}T00:00:00.000Z`;
  const endIso = `${businessDate}T23:59:59.999Z`;
  const items: AgentInitialDepositItem[] = [];
  const supabase = getSupabaseAdminClient();

  if (supabase) {
    let rows: Record<string, unknown>[] = [];
    const { data, error } = await supabase
      .from("customers")
      .select(
        "id, full_name, account_number, initial_deposit_amount, initial_deposit_credited_at, initial_deposit_cash_holder, initial_deposit_settled_batch_id, assigned_field_agent_id, created_by_field_agent_id"
      )
      .eq("tenant_id", tenantId)
      .in("account_type", ["savings", "meba_daakye"])
      .gt("initial_deposit_amount", 0)
      .gte("initial_deposit_credited_at", startIso)
      .lte("initial_deposit_credited_at", endIso)
      .or(`assigned_field_agent_id.eq.${fieldAgentId},created_by_field_agent_id.eq.${fieldAgentId}`);

    if (!error && data) {
      rows = data as Record<string, unknown>[];
    } else if (error && /initial_deposit_cash_holder|initial_deposit_settled_batch_id/i.test(error.message)) {
      const fallback = await supabase
        .from("customers")
        .select(
          "id, full_name, account_number, initial_deposit_amount, initial_deposit_credited_at, assigned_field_agent_id, created_by_field_agent_id"
        )
        .eq("tenant_id", tenantId)
        .in("account_type", ["savings", "meba_daakye"])
        .gt("initial_deposit_amount", 0)
        .gte("initial_deposit_credited_at", startIso)
        .lte("initial_deposit_credited_at", endIso)
        .or(`assigned_field_agent_id.eq.${fieldAgentId},created_by_field_agent_id.eq.${fieldAgentId}`);
      rows = (fallback.data ?? []) as Record<string, unknown>[];
    }

    for (const r of rows) {
      const amount = Math.round(Number(r.initial_deposit_amount ?? 0) * 100) / 100;
      if (amount <= 0) {
        continue;
      }
      const cashHolder: "office" | "field_agent" =
        r.initial_deposit_cash_holder === "field_agent" ? "field_agent" : "office";
      items.push({
        customerId: String(r.id),
        fullName: String(r.full_name ?? r.id),
        accountNumber: r.account_number ? String(r.account_number) : undefined,
        amount,
        creditedAt: String(r.initial_deposit_credited_at ?? startIso),
        cashHolder,
        settledByBatchId: r.initial_deposit_settled_batch_id
          ? String(r.initial_deposit_settled_batch_id)
          : undefined
      });
    }
  } else {
    const all = await listCustomers(tenantId, { light: true });
    for (const c of all) {
      if (
        !accountUsesOpeningCharge(c.accountType) ||
        !c.initialDepositAmount ||
        c.initialDepositAmount <= 0 ||
        !c.initialDepositCreditedAt
      ) {
        continue;
      }
      if (c.initialDepositCreditedAt < startIso || c.initialDepositCreditedAt > endIso) {
        continue;
      }
      if (c.assignedFieldAgentId !== fieldAgentId && c.createdByFieldAgentId !== fieldAgentId) {
        continue;
      }
      items.push({
        customerId: c.id,
        fullName: c.fullName,
        accountNumber: c.accountNumber,
        amount: Math.round(c.initialDepositAmount * 100) / 100,
        creditedAt: c.initialDepositCreditedAt,
        cashHolder: c.initialDepositCashHolder === "field_agent" ? "field_agent" : "office",
        settledByBatchId: c.initialDepositSettledBatchId
      });
    }
  }

  let expectedTotal = 0;
  let officeTotal = 0;
  for (const item of items) {
    if (item.cashHolder === "field_agent") {
      if (!item.settledByBatchId || (forBatchId && item.settledByBatchId === forBatchId)) {
        expectedTotal += item.amount;
      }
    } else {
      officeTotal += item.amount;
    }
  }

  return {
    expectedTotal: Math.round(expectedTotal * 100) / 100,
    officeTotal: Math.round(officeTotal * 100) / 100,
    items
  };
}

async function markAgentInitialDepositsSettled(
  tenantId: string,
  customerIds: string[],
  batchId: string
): Promise<void> {
  if (customerIds.length === 0) {
    return;
  }
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({ initial_deposit_settled_batch_id: batchId })
      .eq("tenant_id", tenantId)
      .in("id", customerIds)
      .is("initial_deposit_settled_batch_id", null);
    if (error && !/initial_deposit_settled_batch_id/i.test(error.message)) {
      console.warn("[collections] failed to link settled initial deposits:", error.message);
    }
    return;
  }
  for (const cid of customerIds) {
    updateCustomerSavingsLockInMemory(tenantId, cid, { initialDepositSettledBatchId: batchId });
  }
}

/**
 * Safeguard against duplicate same-day collections:
 * - Same customer already credited today (posted Batch #1, Savings initial deposit, or counter deposit)
 * - Another account sharing the SAME normalized phone number credited today
 * - Duplicate line for the same customer within this batch
 */
export async function detectSameDayDuplicateLines(
  tenantId: string,
  batch: CollectionBatch
): Promise<SameDayDuplicateMatch[]> {
  if (!batch.lines || batch.lines.length === 0) {
    return [];
  }

  const lineCustomerIds = Array.from(new Set(batch.lines.map((l) => l.customerId)));
  const linkedTxIds = new Set(
    batch.lines.map((l) => l.transactionId).filter((id): id is string => Boolean(id))
  );

  const allDayCredits = (await loadAllActiveDayCredits(tenantId, batch.businessDate)).filter(
    (c) => !linkedTxIds.has(c.id)
  );

  const identityMap = await loadCustomerIdentities(tenantId, [
    ...lineCustomerIds,
    ...allDayCredits.map((c) => c.customerId)
  ]);

  const existingByCustomer = new Map<string, ExistingDayCredit[]>();
  const existingByPhone = new Map<string, ExistingDayCredit[]>();

  for (const credit of allDayCredits) {
    const list = existingByCustomer.get(credit.customerId) ?? [];
    list.push(credit);
    existingByCustomer.set(credit.customerId, list);

    const cust = identityMap.get(credit.customerId);
    if (cust?.phoneNorm) {
      const pList = existingByPhone.get(cust.phoneNorm) ?? [];
      pList.push(credit);
      existingByPhone.set(cust.phoneNorm, pList);
    }
  }

  const matches: SameDayDuplicateMatch[] = [];
  const seenInBatch = new Map<string, CollectionBatchLine>();

  for (const line of batch.lines) {
    const cust = identityMap.get(line.customerId) ?? {
      id: line.customerId,
      fullName: line.customerId,
      phoneNorm: ""
    };
    const sameAccountList = existingByCustomer.get(line.customerId) ?? [];

    if (sameAccountList.length > 0) {
      const existingTotal =
        Math.round(sameAccountList.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
      const exactSingle = sameAccountList.find((item) => Math.abs(item.amount - line.amount) < 0.005);
      const exactTotal = Math.abs(existingTotal - line.amount) < 0.005;
      const ref = exactSingle ?? sameAccountList[sameAccountList.length - 1]!;
      const existingAmount = exactSingle ? exactSingle.amount : existingTotal;
      const isPostedBatch = (ref.notes ?? "").toLowerCase().includes("batch ");
      const exactMatch = Boolean(exactSingle || exactTotal);

      matches.push({
        lineId: line.id,
        customerId: line.customerId,
        customerName: cust.fullName,
        accountNumber: cust.accountNumber,
        lineAmount: line.amount,
        existingAmount,
        exactAmountMatch: exactMatch,
        source: isPostedBatch ? "posted_batch" : "counter_or_initial_deposit",
        matchType: "same_account",
        requiresWrittenReason: exactMatch && !isPostedBatch,
        existingNotes: ref.notes,
        existingCreatedAt: ref.createdAt
      });
    } else {
      // Cross-account check by normalized phone number only
      const crossList = (cust.phoneNorm ? existingByPhone.get(cust.phoneNorm) ?? [] : []).filter(
        (c) => c.customerId !== line.customerId
      );

      if (crossList.length > 0) {
        const exactSingle = crossList.find((item) => Math.abs(item.amount - line.amount) < 0.005);
        const existingTotal =
          Math.round(crossList.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
        const exactTotal = Math.abs(existingTotal - line.amount) < 0.005;
        const ref = exactSingle ?? crossList[crossList.length - 1]!;
        const refCust = identityMap.get(ref.customerId);
        const existingAmount = exactSingle ? exactSingle.amount : existingTotal;
        const isPostedBatch = (ref.notes ?? "").toLowerCase().includes("batch ");
        const exactMatch = Boolean(exactSingle || exactTotal);

        matches.push({
          lineId: line.id,
          customerId: line.customerId,
          customerName: cust.fullName,
          accountNumber: cust.accountNumber,
          lineAmount: line.amount,
          existingAmount,
          exactAmountMatch: exactMatch,
          source: isPostedBatch ? "posted_batch" : "counter_or_initial_deposit",
          matchType: "same_phone",
          matchedCustomerName: refCust?.fullName,
          matchedAccountNumber: refCust?.accountNumber,
          requiresWrittenReason: exactMatch,
          existingNotes: ref.notes,
          existingCreatedAt: ref.createdAt
        });
      } else if (seenInBatch.has(line.customerId)) {
        const first = seenInBatch.get(line.customerId)!;
        matches.push({
          lineId: line.id,
          customerId: line.customerId,
          customerName: cust.fullName,
          accountNumber: cust.accountNumber,
          lineAmount: line.amount,
          existingAmount: first.amount,
          exactAmountMatch: Math.abs(first.amount - line.amount) < 0.005,
          source: "same_batch",
          matchType: "same_account",
          requiresWrittenReason: false,
          existingNotes: first.notes ?? "Earlier entry in this same batch",
          existingCreatedAt: first.createdAt
        });
      }
    }

    if (!seenInBatch.has(line.customerId)) {
      seenInBatch.set(line.customerId, line);
    }
  }

  return matches;
}

async function loadReportedDifferencesForBatch(
  batch: CollectionBatch
): Promise<CalloverReportLineInput[]> {
  if (batch.calloverReportId) {
    const linked = await getCalloverReportById(batch.tenantId, batch.calloverReportId);
    const linkedDiffs = extractReportedDifferences(linked);
    if (linkedDiffs.length > 0) {
      return linkedDiffs;
    }
  }
  const latestUnreviewed = await getLatestUnreviewedCalloverReport(
    batch.tenantId,
    batch.fieldAgentId,
    batch.businessDate
  );
  return extractReportedDifferences(latestUnreviewed);
}

function agentMatchesBranchFilter(
  agentBranchId: string | undefined,
  context: CoordinatorContext,
  filterBranchId?: string
): boolean {
  if (context.scopeType === "branch" && context.branchId) {
    if (!agentBranchId || agentBranchId !== context.branchId) {
      return false;
    }
  }
  if (filterBranchId) {
    return agentBranchId === filterBranchId;
  }
  return true;
}

async function resolveAgentName(
  tenantId: string,
  agentId: string
): Promise<{ name: string; email?: string; branchId?: string }> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data } = await supabase
      .from("users")
      .select("full_name, email, branch_id")
      .eq("tenant_id", tenantId)
      .eq("id", agentId)
      .maybeSingle();
    if (data) {
      return {
        name: data.full_name?.trim() || data.email || agentId,
        email: data.email ?? undefined,
        branchId: data.branch_id ?? undefined
      };
    }
  }
  const user = listUsersByTenant(tenantId).find((u) => u.id === agentId);
  return {
    name: user?.fullName ?? user?.email ?? agentId,
    email: user?.email,
    branchId: user?.branchId
  };
}

export async function listPendingCollectionBatches(
  context: CoordinatorContext,
  options?: { businessDate?: string; fieldAgentId?: string; branchId?: string }
): Promise<PendingCollectionBatchView[]> {
  if (context.role !== "admin" && context.role !== "coordinator") {
    throw new Error("Only admin or coordinator can review collection batches");
  }

  const businessDate = options?.businessDate?.trim() || todayDate();
  const supabase = getSupabaseAdminClient();
  const results: PendingCollectionBatchView[] = [];

  if (supabase) {
    let query = supabase
      .from("field_agent_collection_batches")
      .select("*")
      .eq("tenant_id", context.tenantId)
      .lte("business_date", businessDate)
      .eq("status", "pending_approval");

    if (options?.fieldAgentId) {
      query = query.eq("field_agent_id", options.fieldAgentId);
    }

    const { data, error } = await query
      .order("business_date", { ascending: true })
      .order("submitted_at", { ascending: false });
    if (error) {
      throw new Error(`Failed to list pending batches: ${error.message}`);
    }

    for (const row of data ?? []) {
      const batch = await loadBatchById(context.tenantId, String(row.id));
      if (!batch) {
        continue;
      }
      const agent = await resolveAgentName(context.tenantId, batch.fieldAgentId);
      if (!agentMatchesBranchFilter(agent.branchId, context, options?.branchId)) {
        continue;
      }
      const [reportedDifferences, sameDayDuplicates, initialDepositHandover] = await Promise.all([
        loadReportedDifferencesForBatch(batch),
        detectSameDayDuplicateLines(context.tenantId, batch),
        loadAgentInitialDepositHandover(context.tenantId, batch.fieldAgentId, batch.businessDate, batch.id)
      ]);
      const expectedCashHandover =
        Math.round((batch.totalAmount + initialDepositHandover.expectedTotal) * 100) / 100;
      results.push({
        ...batch,
        fieldAgentName: agent.name,
        fieldAgentEmail: agent.email,
        branchId: agent.branchId,
        hasReportedDifferences: reportedDifferences.length > 0,
        reportedDifferences,
        hasSameDayDuplicates: sameDayDuplicates.length > 0,
        sameDayDuplicates,
        initialDepositHandover,
        expectedCashHandover
      });
    }
    return results;
  }

  for (const batch of memoryBatches.values()) {
    if (
      batch.tenantId === context.tenantId &&
      batch.businessDate <= businessDate &&
      batch.status === "pending_approval" &&
      (!options?.fieldAgentId || batch.fieldAgentId === options.fieldAgentId)
    ) {
      const agent = await resolveAgentName(context.tenantId, batch.fieldAgentId);
      if (!agentMatchesBranchFilter(agent.branchId, context, options?.branchId)) {
        continue;
      }
      const [reportedDifferences, sameDayDuplicates, initialDepositHandover] = await Promise.all([
        loadReportedDifferencesForBatch(batch),
        detectSameDayDuplicateLines(context.tenantId, batch),
        loadAgentInitialDepositHandover(context.tenantId, batch.fieldAgentId, batch.businessDate, batch.id)
      ]);
      const expectedCashHandover =
        Math.round((batch.totalAmount + initialDepositHandover.expectedTotal) * 100) / 100;
      results.push({
        ...batch,
        fieldAgentName: agent.name,
        fieldAgentEmail: agent.email,
        branchId: agent.branchId,
        hasReportedDifferences: reportedDifferences.length > 0,
        reportedDifferences,
        hasSameDayDuplicates: sameDayDuplicates.length > 0,
        sameDayDuplicates,
        initialDepositHandover,
        expectedCashHandover
      });
    }
  }
  return results.sort((a, b) => a.businessDate.localeCompare(b.businessDate));
}

export type PostedCollectionBatchView = PendingCollectionBatchView & {
  hasOpenNextBatch: boolean;
  openNextBatchStatus?: CollectionBatchStatus;
  openNextBatchSequence?: number;
  isLatestBatchForAgent: boolean;
  canUnlockExtraBatch: boolean;
  reversedLinesCount?: number;
  reversedAmount?: number;
  netPostedAfterReversals?: number;
};

export async function listPostedCollectionBatches(
  context: CoordinatorContext,
  options?: { businessDate?: string; fieldAgentId?: string; branchId?: string }
): Promise<PostedCollectionBatchView[]> {
  if (context.role !== "admin" && context.role !== "coordinator") {
    throw new Error("Only admin or coordinator can view posted collection batches");
  }

  const businessDate = options?.businessDate?.trim() || todayDate();
  const isToday = businessDate === todayDate();
  const supabase = getSupabaseAdminClient();
  const allForDate: CollectionBatch[] = [];

  if (supabase) {
    let query = supabase
      .from("field_agent_collection_batches")
      .select("*")
      .eq("tenant_id", context.tenantId)
      .eq("business_date", businessDate);

    if (options?.fieldAgentId) {
      query = query.eq("field_agent_id", options.fieldAgentId);
    }

    const { data, error } = await query.order("created_at", { ascending: false });
    if (error) {
      throw new Error(`Failed to list posted batches: ${error.message}`);
    }

    for (const row of data ?? []) {
      allForDate.push(await hydrateBatchFromRow(row as Record<string, unknown>));
    }
  } else {
    for (const batch of memoryBatches.values()) {
      if (
        batch.tenantId === context.tenantId &&
        batch.businessDate === businessDate &&
        (!options?.fieldAgentId || batch.fieldAgentId === options.fieldAgentId)
      ) {
        allForDate.push(batch);
      }
    }
  }

  const openByAgent = new Map<string, CollectionBatch>();
  const maxPostedSeqByAgent = new Map<string, number>();

  for (const b of allForDate) {
    if (b.status === "posted") {
      const prev = maxPostedSeqByAgent.get(b.fieldAgentId) ?? 0;
      if (b.batchSequence > prev) {
        maxPostedSeqByAgent.set(b.fieldAgentId, b.batchSequence);
      }
    } else {
      const existing = openByAgent.get(b.fieldAgentId);
      if (!existing || b.batchSequence > existing.batchSequence) {
        openByAgent.set(b.fieldAgentId, b);
      }
    }
  }

  const posted = allForDate
    .filter((b) => b.status === "posted")
    .sort((a, b) => {
      const timeCmp = (b.postedAt ?? "").localeCompare(a.postedAt ?? "");
      return timeCmp !== 0 ? timeCmp : b.batchSequence - a.batchSequence;
    });

  // Bulk-load post-posting reversals for all posted batch lines so coordinators immediately see
  // when a posted batch had any line reversed afterwards.
  const allPostedLineTxIds = [
    ...new Set(
      posted.flatMap((b) =>
        b.lines.map((l) => l.transactionId).filter((id): id is string => Boolean(id))
      )
    )
  ];
  const reversedTxAmountById = new Map<string, number>();
  if (allPostedLineTxIds.length > 0) {
    if (supabase) {
      const CHUNK = 100;
      for (let i = 0; i < allPostedLineTxIds.length; i += CHUNK) {
        const slice = allPostedLineTxIds.slice(i, i + CHUNK);
        const { data: revRows } = await supabase
          .from("customer_transactions")
          .select("id, amount")
          .eq("tenant_id", context.tenantId)
          .in("id", slice)
          .not("reversed_at", "is", null);
        for (const r of revRows ?? []) {
          reversedTxAmountById.set(String(r.id), Number(r.amount ?? 0));
        }
      }
    } else {
      const idSet = new Set(allPostedLineTxIds);
      const memTxs = await listTransactions(context.tenantId);
      for (const tx of memTxs) {
        if (idSet.has(tx.id) && tx.reversedAt) {
          reversedTxAmountById.set(tx.id, tx.amount);
        }
      }
    }
  }

  const results: PostedCollectionBatchView[] = [];
  for (const batch of posted) {
    const agent = await resolveAgentName(context.tenantId, batch.fieldAgentId);
    if (!agentMatchesBranchFilter(agent.branchId, context, options?.branchId)) {
      continue;
    }
    const openNext = openByAgent.get(batch.fieldAgentId);
    const maxPostedSeq = maxPostedSeqByAgent.get(batch.fieldAgentId) ?? batch.batchSequence;
    const isLatestBatchForAgent = batch.batchSequence >= maxPostedSeq;
    const hasOpenNextBatch = Boolean(openNext);
    const initialDepositHandover = await loadAgentInitialDepositHandover(
      context.tenantId,
      batch.fieldAgentId,
      batch.businessDate,
      batch.id
    );
    const expectedCashHandover =
      Math.round((batch.totalAmount + initialDepositHandover.expectedTotal) * 100) / 100;
    let reversedLinesCount = 0;
    let reversedAmount = 0;
    for (const line of batch.lines) {
      if (line.transactionId && reversedTxAmountById.has(line.transactionId)) {
        reversedLinesCount += 1;
        reversedAmount += reversedTxAmountById.get(line.transactionId) ?? line.amount;
      }
    }
    reversedAmount = Math.round(reversedAmount * 100) / 100;
    const netPostedAfterReversals = Math.round(Math.max(0, batch.totalAmount - reversedAmount) * 100) / 100;
    results.push({
      ...batch,
      fieldAgentName: agent.name,
      fieldAgentEmail: agent.email,
      branchId: agent.branchId,
      initialDepositHandover,
      expectedCashHandover,
      hasOpenNextBatch,
      openNextBatchStatus: openNext?.status,
      openNextBatchSequence: openNext?.batchSequence,
      isLatestBatchForAgent,
      canUnlockExtraBatch: isToday && isLatestBatchForAgent && !hasOpenNextBatch,
      reversedLinesCount,
      reversedAmount,
      netPostedAfterReversals
    });
  }
  return results;
}

export async function unlockExtraCollectionBatch(
  context: CoordinatorContext,
  input: { batchId?: string; fieldAgentId?: string; reason: string }
): Promise<{
  batch: CollectionBatch;
  priorPostedCount: number;
  priorPostedTotal: number;
  fieldAgentName: string;
}> {
  if (context.role !== "admin" && context.role !== "coordinator") {
    throw new Error("Only admin or coordinator can unlock an extra collection batch");
  }

  const reason = input.reason?.trim() ?? "";
  if (reason.length < 3) {
    throw new Error("Enter a short reason (at least 3 characters) for unlocking an extra batch");
  }

  let fieldAgentId = input.fieldAgentId?.trim() || "";
  let businessDate = todayDate();

  if (input.batchId) {
    const sourceBatch = await loadBatchById(context.tenantId, input.batchId);
    if (!sourceBatch) {
      throw new Error("Source collection batch not found");
    }
    if (sourceBatch.status !== "posted") {
      throw new Error("Only a posted collection batch can be followed by an extra batch");
    }
    fieldAgentId = sourceBatch.fieldAgentId;
    businessDate = sourceBatch.businessDate;
  }

  if (!fieldAgentId) {
    throw new Error("Field agent is required");
  }

  if (businessDate !== todayDate()) {
    throw new Error("Extra collection batches can only be unlocked for today's business date");
  }

  const agent = await resolveAgentName(context.tenantId, fieldAgentId);
  if (!agentMatchesBranchFilter(agent.branchId, context)) {
    throw new Error("This field agent belongs to another branch");
  }

  const latest = await loadBatchRow(context.tenantId, fieldAgentId, businessDate);
  if (!latest) {
    throw new Error("This field agent has no posted batch today — they can already collect normally");
  }
  if (latest.status !== "posted") {
    throw new Error(
      `This field agent already has an open batch (Batch #${latest.batchSequence} · ${latest.status.replace(/_/g, " ")})`
    );
  }

  const postedSummary = await loadPostedSummaryForDay(context.tenantId, fieldAgentId, businessDate);
  const nextSequence = latest.batchSequence + 1;
  const now = new Date().toISOString();
  const nextBatch: CollectionBatch = {
    id: randomUUID(),
    tenantId: context.tenantId,
    fieldAgentId,
    businessDate,
    batchSequence: nextSequence,
    status: "draft",
    totalAmount: 0,
    lineCount: 0,
    unlockedBy: context.userId,
    unlockReason: reason,
    unlockedAt: now,
    lines: []
  };

  try {
    await persistBatch(nextBatch);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/duplicate key|unique constraint/i.test(msg)) {
      throw new Error(
        "Could not unlock extra batch. Make sure database migration 108_collection_batch_sequence.sql is applied and no extra batch is already open."
      );
    }
    throw error;
  }

  try {
    await createAgentNotification({
      tenantId: context.tenantId,
      userId: fieldAgentId,
      kind: "collection_batch_pending",
      title: `Extra batch unlocked (Batch #${nextSequence})`,
      body: `Coordinator unlocked Batch #${nextSequence} for today (${reason}). You can continue collecting — at call-over, hand over cash for Batch #${nextSequence} only (earlier posted today: GHS ${formatAccountAmount(postedSummary.totalAmount)}).`
    });
  } catch {
    /* non-blocking */
  }

  return {
    batch: nextBatch,
    priorPostedCount: postedSummary.count,
    priorPostedTotal: postedSummary.totalAmount,
    fieldAgentName: agent.name
  };
}

export async function getCollectionBatchById(
  context: CoordinatorContext,
  batchId: string
): Promise<PendingCollectionBatchView> {
  const batch = await loadBatchById(context.tenantId, batchId);

  if (!batch) {
    throw new Error("Collection batch not found");
  }

  const [agent, reportedDifferences, sameDayDuplicates, initialDepositHandover] = await Promise.all([
    resolveAgentName(context.tenantId, batch.fieldAgentId),
    loadReportedDifferencesForBatch(batch),
    detectSameDayDuplicateLines(context.tenantId, batch),
    loadAgentInitialDepositHandover(context.tenantId, batch.fieldAgentId, batch.businessDate, batch.id)
  ]);
  const expectedCashHandover =
    Math.round((batch.totalAmount + initialDepositHandover.expectedTotal) * 100) / 100;
  return {
    ...batch,
    fieldAgentName: agent.name,
    fieldAgentEmail: agent.email,
    branchId: agent.branchId,
    hasReportedDifferences: reportedDifferences.length > 0,
    reportedDifferences,
    hasSameDayDuplicates: sameDayDuplicates.length > 0,
    sameDayDuplicates,
    initialDepositHandover,
    expectedCashHandover
  };
}

const batchPostLocks = new Map<string, Promise<unknown>>();

function withBatchLock<T>(batchId: string, work: () => Promise<T>): Promise<T> {
  const previous = batchPostLocks.get(batchId) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  batchPostLocks.set(batchId, tail);
  return run.finally(() => {
    if (batchPostLocks.get(batchId) === tail) {
      batchPostLocks.delete(batchId);
    }
  });
}

async function postSingleBatch(
  context: CoordinatorContext,
  batch: CollectionBatch,
  options?: {
    cashReceivedAmount?: number;
    confirmDifferencesReviewed?: boolean;
    confirmDuplicatesReviewed?: boolean;
    duplicateReviewReason?: string;
  }
): Promise<CollectionBatch> {
  return withBatchLock(batch.id, () => postSingleBatchUnlocked(context, batch, options));
}

async function postSingleBatchUnlocked(
  context: CoordinatorContext,
  batch: CollectionBatch,
  options?: {
    cashReceivedAmount?: number;
    confirmDifferencesReviewed?: boolean;
    confirmDuplicatesReviewed?: boolean;
    duplicateReviewReason?: string;
  }
): Promise<CollectionBatch> {
  const fresh = await loadBatchById(context.tenantId, batch.id);
  const current = fresh ?? batch;
  if (current.status === "posted") {
    return current;
  }
  if (current.status !== "pending_approval") {
    throw new Error("Only pending batches can be posted");
  }

  const reportedDifferences = await loadReportedDifferencesForBatch(current);
  if (reportedDifferences.length > 0 && !options?.confirmDifferencesReviewed) {
    throw new Error(
      "This call-over has reported differences from the field agent and cannot be auto-posted. Review the differences first, then return to the agent or explicitly confirm before posting."
    );
  }

  const sameDayDuplicates = await detectSameDayDuplicateLines(context.tenantId, current);
  if (sameDayDuplicates.length > 0 && !options?.confirmDuplicatesReviewed) {
    const names = Array.from(new Set(sameDayDuplicates.map((d) => d.customerName)))
      .slice(0, 3)
      .join(", ");
    throw new Error(
      `Same-day duplicate deposit alert for ${names}. Remove the duplicate line(s) or explicitly confirm they are separate physical payments before posting.`
    );
  }
  const needsHardDuplicateReason = sameDayDuplicates.some((d) => d.requiresWrittenReason);
  if (
    needsHardDuplicateReason &&
    (!options?.duplicateReviewReason || options.duplicateReviewReason.trim().length < 8)
  ) {
    throw new Error(
      "An exact-amount same-day duplicate (initial deposit / counter / cross-account match) requires a written explanation (at least 8 characters) before posting."
    );
  }

  const initialDepositHandover = await loadAgentInitialDepositHandover(
    context.tenantId,
    current.fieldAgentId,
    current.businessDate,
    current.id
  );
  const expectedCashHandover =
    Math.round((current.totalAmount + initialDepositHandover.expectedTotal) * 100) / 100;

  const cashReceived =
    options?.cashReceivedAmount ??
    current.cashReceivedAmount ??
    undefined;
  if (cashReceived == null || !Number.isFinite(cashReceived) || cashReceived < 0) {
    throw new Error("Enter the cash amount the mobilizer brought to the office before posting");
  }
  const cashCheck = computeCashVariance(expectedCashHandover, cashReceived);
  current.cashReceivedAmount = Math.round(cashReceived * 100) / 100;
  current.cashVariance = cashCheck.variance;
  current.cashVarianceStatus = cashCheck.status;
  current.cashReceivedAt = new Date().toISOString();
  current.cashReceivedBy = context.userId;

  // Pre-flight validation for ALL unposted lines BEFORE committing any transaction,
  // so a single blocked customer (e.g. Tier 1 Simplified KYC cap or inactive account)
  // never leaves the batch half-posted and always names the exact customer(s).
  // Uses bulk customer + balance loaders (excluding base64 photos) so large batches post fast.
  const startedAt = new Date().toISOString();
  const initialPostedCount = current.lines.filter((l) => Boolean(l.transactionId)).length;
  activeBatchPostProgress.set(current.id, {
    tenantId: context.tenantId,
    batchId: current.id,
    phase: "validating",
    totalLines: current.lines.length,
    postedLines: initialPostedCount,
    startedAt,
    updatedAt: startedAt
  });

  try {
    const unpostedLines = current.lines.filter((l) => !l.transactionId);
    const unpostedCustomerIds = [...new Set(unpostedLines.map((l) => l.customerId))];
    const customerCache = await getCustomersByIdsLite(context.tenantId, unpostedCustomerIds);

    if (unpostedLines.length > 0) {
      const formSetup = await getRegistrationFormSetup(context.tenantId);
      const simplifiedCap = formSetup.simplifiedKyc.maxBalanceGhs;
      const pendingTotalByCustomer = new Map<string, number>();

      for (const line of unpostedLines) {
        pendingTotalByCustomer.set(
          line.customerId,
          Math.round(((pendingTotalByCustomer.get(line.customerId) ?? 0) + line.amount) * 100) / 100
        );
      }

      const simplifiedCustomerIds =
        simplifiedCap > 0
          ? unpostedCustomerIds.filter((cid) => {
              const c = customerCache.get(cid);
              return c && c.status === "active" && c.kycTier === "simplified";
            })
          : [];
      const simplifiedBalances =
        simplifiedCustomerIds.length > 0
          ? await computeCustomerBalancesBulk(context.tenantId, simplifiedCustomerIds)
          : new Map<string, number>();

      const preflightIssues: string[] = [];
      const checkedSimplified = new Set<string>();
      for (const line of unpostedLines) {
        if (!Number.isFinite(line.amount) || line.amount <= 0) {
          preflightIssues.push(`Line ${line.id} has an invalid amount (${String(line.amount)})`);
          continue;
        }
        const customer = customerCache.get(line.customerId);
        if (!customer) {
          preflightIssues.push(`Customer not found for line ${line.id}`);
          continue;
        }
        const label = customer.accountNumber
          ? `${customer.fullName} (${customer.accountNumber})`
          : customer.fullName;
        if (customer.status !== "active") {
          preflightIssues.push(`${label} is ${customer.status} (must be active to post)`);
          continue;
        }
        if (!customer.homeBranchId && !context.branchId) {
          preflightIssues.push(`${label} has no home branch assigned`);
          continue;
        }
        if (
          customer.accountType === "susu" &&
          (!Number.isFinite(customer.dailyContributionAmount) || customer.dailyContributionAmount < 0)
        ) {
          preflightIssues.push(`${label} has an invalid daily contribution amount`);
          continue;
        }
        if (
          customer.kycTier === "simplified" &&
          simplifiedCap > 0 &&
          !checkedSimplified.has(customer.id)
        ) {
          checkedSimplified.add(customer.id);
          const currentBalance = simplifiedBalances.get(customer.id) ?? 0;
          const batchAdd = pendingTotalByCustomer.get(customer.id) ?? line.amount;
          if (Math.round((currentBalance + batchAdd) * 100) / 100 > simplifiedCap) {
            preflightIssues.push(
              `${label} exceeds Simplified KYC (Tier 1) balance cap of GHS ${formatAccountAmount(simplifiedCap)} (current balance: GHS ${formatAccountAmount(currentBalance)} + batch deposit: GHS ${formatAccountAmount(batchAdd)}). Upgrade this customer to Full KYC or remove their line before posting`
            );
          }
        }
      }

      if (preflightIssues.length > 0) {
        throw new Error(preflightIssues.join("; "));
      }
    }

    let postedCount = initialPostedCount;
    activeBatchPostProgress.set(current.id, {
      tenantId: context.tenantId,
      batchId: current.id,
      phase: "posting",
      totalLines: current.lines.length,
      postedLines: postedCount,
      startedAt,
      updatedAt: new Date().toISOString()
    });

    for (const line of current.lines) {
      if (line.transactionId) {
        continue;
      }
      const customer = customerCache.get(line.customerId) ?? (await getCustomerById(context.tenantId, line.customerId));
      if (!customer) {
        throw new Error(`Customer not found for line ${line.id}`);
      }
      const customerLabel = customer.accountNumber
        ? `${customer.fullName} (${customer.accountNumber})`
        : customer.fullName;
      const branchId = customer.homeBranchId ?? context.branchId;
      if (!branchId) {
        throw new Error(`No branch for customer ${customerLabel}`);
      }

      const claim = await beginIdempotency(context.tenantId, `collection-line:${line.id}`);
      let transactionId = line.transactionId;
      if (!claim.owned) {
        const replay = claim.body as { id?: string; error?: string } | null;
        if (claim.statusCode >= 300 || !replay?.id) {
          throw new Error(replay?.error || `Line for ${customerLabel} is already being posted`);
        }
        transactionId = replay.id;
      } else {
        try {
          const tx = await createTransaction(
            {
              tenantId: context.tenantId,
              userId: context.userId,
              role: context.role,
              branchId: context.branchId,
              scopeType: context.scopeType
            },
            {
              customerId: line.customerId,
              type: "daily_susu",
              amount: line.amount,
              transactionBranchId: branchId,
              notes: line.notes
                ? `${line.notes} · batch ${current.id.slice(0, 8)}`
                : `Batch ${current.id.slice(0, 8)}`
            },
            { skipBranchFloat: true }
          );
          await claim.finish(201, tx);
          transactionId = tx.id;
        } catch (error) {
          claim.abort();
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.includes(customer.fullName)) {
            throw error;
          }
          throw new Error(`${customerLabel}: ${msg}`);
        }
      }

      if (!transactionId) {
        continue;
      }
      line.transactionId = transactionId;
      postedCount += 1;

      const supabase = getSupabaseAdminClient();
      if (supabase) {
        await supabase
          .from("field_agent_collection_batch_lines")
          .update({ transaction_id: transactionId })
          .eq("id", line.id);
        await stampTransactionClassification({
          tenantId: context.tenantId,
          transactionId,
          collectionBatchId: current.id
        });
      }

      activeBatchPostProgress.set(current.id, {
        tenantId: context.tenantId,
        batchId: current.id,
        phase: "posting",
        totalLines: current.lines.length,
        postedLines: postedCount,
        startedAt,
        updatedAt: new Date().toISOString()
      });
    }

    activeBatchPostProgress.set(current.id, {
      tenantId: context.tenantId,
      batchId: current.id,
      phase: "finalizing",
      totalLines: current.lines.length,
      postedLines: current.lines.length,
      startedAt,
      updatedAt: new Date().toISOString()
    });

    batch = current;

    batch.status = "posted";
    batch.postedAt = new Date().toISOString();
    batch.postedBy = context.userId;
    await persistBatch(batch);
  } finally {
    activeBatchPostProgress.delete(current.id);
  }

  await markCalloverReportsReviewed(
    batch.tenantId,
    batch.fieldAgentId,
    batch.businessDate,
    batch.calloverReportId
  );

  try {
    const varianceNote =
      batch.cashVarianceStatus === "shortage"
        ? ` Shortage GHS ${formatAccountAmount(Math.abs(batch.cashVariance ?? 0))} is open — pay at the office.`
        : batch.cashVarianceStatus === "overage"
          ? ` Overage GHS ${formatAccountAmount((batch.cashVariance ?? 0))} must be reconciled (missing entries) — it cannot clear a shortage.`
          : "";
    const seqLabel = batch.batchSequence > 1 ? ` (Batch #${batch.batchSequence})` : "";
    await createAgentNotification({
      tenantId: context.tenantId,
      userId: batch.fieldAgentId,
      kind: "collection_batch_posted",
      title: batch.batchSequence > 1 ? `Collections posted · Batch #${batch.batchSequence}` : "Collections posted",
      body: `Your batch${seqLabel} of GHS ${formatAccountAmount(batch.totalAmount)} for ${batch.businessDate} was posted to customer accounts.${varianceNote}`
    });
  } catch (error) {
    console.warn(
      "[collections] agent post notification failed:",
      error instanceof Error ? error.message : error
    );
  }

  const settledInitialCustomerIds = initialDepositHandover.items
    .filter((i) => i.cashHolder === "field_agent" && !i.settledByBatchId)
    .map((i) => i.customerId);
  if (settledInitialCustomerIds.length > 0) {
    await markAgentInitialDepositsSettled(context.tenantId, settledInitialCustomerIds, batch.id);
  }

  try {
    const agent = await resolveAgentName(batch.tenantId, batch.fieldAgentId);
    await openCashVarianceFromBatch(
      batch,
      context.userId,
      agent.branchId ?? context.branchId,
      initialDepositHandover.expectedTotal > 0
        ? {
            expectedCash: expectedCashHandover,
            notes: `Includes GHS ${formatAccountAmount(initialDepositHandover.expectedTotal)} initial savings deposit(s) held by mobilizer`
          }
        : undefined
    );
  } catch (error) {
    console.warn(
      "[collections] open cash variance failed:",
      error instanceof Error ? error.message : error
    );
  }

  return batch;
}

export async function postCollectionBatch(
  context: CoordinatorContext,
  batchId: string,
  options?: {
    cashReceivedAmount?: number;
    confirmDifferencesReviewed?: boolean;
    confirmDuplicatesReviewed?: boolean;
    duplicateReviewReason?: string;
  }
): Promise<CollectionBatch> {
  const batchView = await getCollectionBatchById(context, batchId);
  return postSingleBatch(context, batchView, options);
}

export async function rejectCollectionBatch(
  context: CoordinatorContext,
  batchId: string,
  reason?: string
): Promise<CollectionBatch> {
  if (context.role !== "admin" && context.role !== "coordinator") {
    throw new Error("Only admin or coordinator can return a collection batch");
  }
  const batch = await getCollectionBatchById(context, batchId);
  if (batch.status !== "pending_approval") {
    throw new Error("Only pending collection batches can be returned to the agent");
  }
  const note = reason?.trim() || undefined;
  batch.status = "rejected";
  if (note) {
    batch.agentNotes = note;
  }
  await persistBatch(batch);
  try {
    await createAgentNotification({
      tenantId: context.tenantId,
      userId: batch.fieldAgentId,
      kind: "collection_batch_pending",
      title: "Call-over returned for review",
      body: note
        ? `Your call-over batch for ${batch.businessDate} was returned by the coordinator: ${note}`
        : `Your call-over batch for ${batch.businessDate} was returned by the coordinator to resolve differences before posting.`
    });
  } catch {
    /* non-blocking */
  }
  return batch;
}

export type CancelUnpostedBatchResult = {
  deletedBatchId: string;
  fieldAgentId: string;
  businessDate: string;
  removedLineCount: number;
  removedTotalAmount: number;
};

/**
 * Cancels/deletes an UNPOSTED collection batch (pending_approval, draft, or rejected).
 * Posted batches can never be canceled. Touches zero customer ledgers or alerts.
 */
export async function cancelUnpostedCollectionBatch(
  context: CoordinatorContext,
  batchId: string,
  reason: string
): Promise<CancelUnpostedBatchResult> {
  if (context.role !== "admin" && context.role !== "coordinator") {
    throw new Error("Only admin or coordinator can cancel an unposted collection batch");
  }
  const trimmedReason = reason?.trim() ?? "";
  if (trimmedReason.length < 3) {
    throw new Error("Enter a short reason before canceling an unposted batch");
  }

  const batch = await getCollectionBatchById(context, batchId);
  if (batch.status === "posted") {
    throw new Error("Posted collection batches cannot be canceled");
  }
  const postedLinesCount = batch.lines.filter((line) => Boolean(line.transactionId)).length;
  if (postedLinesCount > 0) {
    throw new Error(
      `This batch already has ${postedLinesCount} posted line${postedLinesCount === 1 ? "" : "s"} credited to customer accounts and cannot be canceled. Post the remaining lines or reverse those transactions under Transactions.`
    );
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error: deleteErr } = await supabase
      .from("field_agent_collection_batches")
      .delete()
      .eq("tenant_id", context.tenantId)
      .eq("id", batch.id)
      .neq("status", "posted");
    if (deleteErr) {
      throw new Error(`Failed to cancel collection batch: ${deleteErr.message}`);
    }
    if (batch.calloverReportId) {
      await supabase
        .from("field_agent_callover_reports")
        .delete()
        .eq("tenant_id", context.tenantId)
        .eq("id", batch.calloverReportId);
    }
  } else {
    memoryBatches.delete(batch.id);
  }

  try {
    await createAgentNotification({
      tenantId: context.tenantId,
      userId: batch.fieldAgentId,
      kind: "collection_batch_pending",
      title: "Unposted call-over batch canceled",
      body: `Your unposted call-over batch for ${batch.businessDate} (GHS ${batch.totalAmount.toFixed(2)}) was canceled by the coordinator: ${trimmedReason}. You can record collections cleanly.`
    });
  } catch {
    /* non-blocking */
  }

  return {
    deletedBatchId: batch.id,
    fieldAgentId: batch.fieldAgentId,
    businessDate: batch.businessDate,
    removedLineCount: batch.lines.length,
    removedTotalAmount: batch.totalAmount
  };
}

export type RemoveCollectionBatchLineResult = {
  batchDeleted: boolean;
  batch: CollectionBatch | null;
  removedLine: CollectionBatchLine;
  previousTotalAmount: number;
  newTotalAmount: number;
};

/**
 * Removes a single line from an UNPOSTED collection batch and recalculates the batch total.
 * If it was the last remaining line, automatically deletes the now-empty unposted batch.
 */
export async function removeCollectionBatchLine(
  context: CoordinatorContext,
  batchId: string,
  lineId: string,
  reason: string
): Promise<RemoveCollectionBatchLineResult> {
  if (context.role !== "admin" && context.role !== "coordinator") {
    throw new Error("Only admin or coordinator can remove a line from a collection batch");
  }
  const trimmedReason = reason?.trim() ?? "";
  if (trimmedReason.length < 3) {
    throw new Error("Enter a short reason before removing a collection line");
  }

  const batch = await getCollectionBatchById(context, batchId);
  if (batch.status === "posted") {
    throw new Error("Lines cannot be removed from a posted collection batch");
  }

  const targetLine = batch.lines.find((line) => line.id === lineId);
  if (!targetLine) {
    throw new Error("Collection line not found in this batch");
  }
  if (targetLine.transactionId) {
    throw new Error(
      "This line has already posted to the customer's account and cannot be removed from the batch. Reverse the transaction under Transactions instead."
    );
  }

  const previousTotalAmount = batch.totalAmount;
  const remainingLines = batch.lines.filter((line) => line.id !== lineId);

  if (remainingLines.length === 0) {
    await cancelUnpostedCollectionBatch(context, batchId, trimmedReason);
    return {
      batchDeleted: true,
      batch: null,
      removedLine: targetLine,
      previousTotalAmount,
      newTotalAmount: 0
    };
  }

  const newTotalAmount =
    Math.round(remainingLines.reduce((sum, line) => sum + line.amount, 0) * 100) / 100;

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error: delLineErr } = await supabase
      .from("field_agent_collection_batch_lines")
      .delete()
      .eq("batch_id", batch.id)
      .eq("id", targetLine.id);
    if (delLineErr) {
      throw new Error(`Failed to remove collection line: ${delLineErr.message}`);
    }
    const { error: updBatchErr } = await supabase
      .from("field_agent_collection_batches")
      .update({
        total_amount: newTotalAmount,
        line_count: remainingLines.length,
        updated_at: new Date().toISOString()
      })
      .eq("tenant_id", context.tenantId)
      .eq("id", batch.id)
      .neq("status", "posted");
    if (updBatchErr) {
      throw new Error(`Failed to update batch total: ${updBatchErr.message}`);
    }
  } else {
    const stored = memoryBatches.get(batch.id);
    if (stored) {
      stored.lines = remainingLines;
      stored.totalAmount = newTotalAmount;
      stored.lineCount = remainingLines.length;
      memoryBatches.set(batch.id, stored);
    }
  }

  const updatedBatch: CollectionBatch = {
    ...batch,
    lines: remainingLines,
    totalAmount: newTotalAmount,
    lineCount: remainingLines.length
  };

  try {
    await createAgentNotification({
      tenantId: context.tenantId,
      userId: batch.fieldAgentId,
      kind: "collection_batch_pending",
      title: "Collection line removed from unposted batch",
      body: `A GHS ${targetLine.amount.toFixed(2)} entry was removed from your unposted ${batch.businessDate} batch by the coordinator (${trimmedReason}). Updated batch total: GHS ${newTotalAmount.toFixed(2)}.`
    });
  } catch {
    /* non-blocking */
  }

  return {
    batchDeleted: false,
    batch: updatedBatch,
    removedLine: targetLine,
    previousTotalAmount,
    newTotalAmount
  };
}

export async function postAllPendingCollectionBatches(
  context: CoordinatorContext,
  options?: {
    businessDate?: string;
    fieldAgentId?: string;
    branchId?: string;
    /** Map of batchId → cash brought. Required for each pending batch. */
    cashByBatchId?: Record<string, number>;
  }
): Promise<{
  posted: number;
  batchIds: string[];
  skippedWithDifferences: number;
  skippedWithDuplicates: number;
}> {
  const pending = await listPendingCollectionBatches(context, options);
  const batchIds: string[] = [];
  let skippedWithDifferences = 0;
  let skippedWithDuplicates = 0;
  for (const batch of pending) {
    if (batch.hasReportedDifferences) {
      // Never auto-post a call-over where the agent reported differences.
      skippedWithDifferences += 1;
      continue;
    }
    if (batch.hasSameDayDuplicates) {
      // Never auto-post a batch with same-day duplicate deposit alerts.
      skippedWithDuplicates += 1;
      continue;
    }
    const cash = options?.cashByBatchId?.[batch.id];
    await postSingleBatch(context, batch, { cashReceivedAmount: cash });
    batchIds.push(batch.id);
  }
  return { posted: batchIds.length, batchIds, skippedWithDifferences, skippedWithDuplicates };
}
