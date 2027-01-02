import {
  approveCustomerRequestSchema,
  balanceDisclosureSchema,
  CUSTOMER_APP_CANCEL_REASON,
  CUSTOMER_APP_REQUESTER_ID,
  formatAccountAmount,
  hasTenantModule,
  rejectBalanceDisclosureSchema,
  requestCustomerApprovalSchema,
  roleMayApprove,
  type BalanceDisclosure,
  type CustomerAccountWithdrawal,
  type CustomerRequestType
} from "@bms/shared";
import { randomUUID } from "node:crypto";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { getApprovalWorkflow } from "./approvalWorkflowService.js";
import {
  getCustomerById,
  getCustomerWithdrawableBalance,
  listCustomers
} from "./customerService.js";
import { computeCustomerBalance } from "./ledgerService.js";
import { findUserById } from "./authStore.js";
import { createAgentNotification, notifyTenantStaff } from "./notificationService.js";
import { getRegistrationFormSetup } from "./registrationFormService.js";
import { loadTenantModules } from "./tenantModuleService.js";
import {
  postWithdrawalForApprovedDisclosure,
  type TransactionRequestContext
} from "./transactionService.js";

/** Sync in-memory fallback check; prefer resolveFieldAgentUserIds / isFieldAgentRequesterAsync when Supabase is active. */
export function isFieldAgentRequester(userId: string | null | undefined): boolean {
  if (!userId) {
    return false;
  }
  return findUserById(userId)?.role === "field_agent";
}

/** Resolve which requester user IDs belong to field_agent accounts (works in both Supabase and memory mode). */
export async function resolveFieldAgentUserIds(
  tenantId: string,
  userIds: Array<string | null | undefined>
): Promise<Set<string>> {
  const unique = [...new Set(userIds.filter((id): id is string => Boolean(id && id.trim())))];
  const result = new Set<string>();
  if (unique.length === 0) {
    return result;
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("users")
      .select("id, role")
      .eq("tenant_id", tenantId)
      .in("id", unique);
    if (!error && Array.isArray(data)) {
      for (const u of data) {
        if (u.role === "field_agent" && typeof u.id === "string") {
          result.add(u.id);
        }
      }
      return result;
    }
  }

  for (const id of unique) {
    if (findUserById(id)?.role === "field_agent") {
      result.add(id);
    }
  }
  return result;
}

export async function isFieldAgentRequesterAsync(
  tenantId: string,
  userId: string | null | undefined
): Promise<boolean> {
  if (!userId) {
    return false;
  }
  const set = await resolveFieldAgentUserIds(tenantId, [userId]);
  return set.has(userId);
}

const DEFAULT_VISIBLE_HOURS = 6;

function resolveVisibleMs(visibleHours: number | undefined): number {
  const hours = visibleHours ?? DEFAULT_VISIBLE_HOURS;
  return hours * 60 * 60 * 1000;
}

function formatVisibleDuration(visibleHours: number): string {
  if (visibleHours < 1) {
    const mins = Math.round(visibleHours * 60);
    return `${mins} minute${mins === 1 ? "" : "s"}`;
  }
  if (Number.isInteger(visibleHours)) {
    return `${visibleHours} hour${visibleHours === 1 ? "" : "s"}`;
  }
  return `${visibleHours} hours`;
}

type DisclosureRow = {
  id: string;
  tenant_id: string;
  customer_id: string;
  field_agent_id: string;
  request_type: CustomerRequestType;
  status: string;
  balance_amount: number | null;
  withdrawal_amount: number | null;
  fulfillment_mode: string | null;
  requested_at: string;
  approved_at: string | null;
  expires_at: string | null;
  approved_by: string | null;
  request_reason: string | null;
  rejected_reason: string | null;
  momo_number: string | null;
  momo_account_name: string | null;
  payout_reference: string | null;
  transaction_proof_image: string | null;
  generated_receipt_image: string | null;
  paid_at: string | null;
  agent_delivered_by: string | null;
  agent_delivered_at: string | null;
  request_source?: string | null;
  momo_network?: string | null;
};

const DISCLOSURE_COLUMNS_CORE =
  "id, tenant_id, customer_id, field_agent_id, request_type, status, balance_amount, withdrawal_amount, fulfillment_mode, requested_at, approved_at, expires_at, approved_by, request_reason, rejected_reason, momo_number, momo_account_name, payout_reference, transaction_proof_image, generated_receipt_image, paid_at, agent_delivered_by, agent_delivered_at";
const DISCLOSURE_COLUMNS_FULL = `${DISCLOSURE_COLUMNS_CORE}, request_source, momo_network`;
let disclosureSelectColumns = DISCLOSURE_COLUMNS_FULL;

export function isCustomerAppDisclosure(row: {
  field_agent_id?: string | null;
  request_source?: string | null;
}): boolean {
  return row.field_agent_id === CUSTOMER_APP_REQUESTER_ID || row.request_source === "customer_app";
}

function rememberDisclosureColumns(message: string): boolean {
  if (/request_source|momo_network/i.test(message) && disclosureSelectColumns !== DISCLOSURE_COLUMNS_CORE) {
    disclosureSelectColumns = DISCLOSURE_COLUMNS_CORE;
    return true;
  }
  return false;
}

function asDisclosureRows(data: unknown): DisclosureRow[] {
  if (!Array.isArray(data)) {
    return [];
  }
  return data.map((row) => asDisclosureRow(row as Record<string, unknown>));
}

async function selectDisclosureRows(
  run: (columns: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>
): Promise<{ data: unknown; error: { message: string } | null }> {
  let result = await run(disclosureSelectColumns);
  if (result.error && rememberDisclosureColumns(result.error.message)) {
    result = await run(disclosureSelectColumns);
  }
  return result;
}

async function notifyCustomerAppDisclosure(
  row: DisclosureRow,
  input: { kind: string; title: string; body: string }
): Promise<void> {
  if (!isCustomerAppDisclosure(row)) {
    return;
  }
  try {
    const { notifyCustomerAccount } = await import("./customerAccountWithdrawalService.js");
    await notifyCustomerAccount({
      tenantId: row.tenant_id,
      customerId: row.customer_id,
      kind: input.kind,
      title: input.title,
      body: input.body,
      withdrawalId: row.id
    });
  } catch {
    // Non-blocking
  }
}

const memoryDisclosures = new Map<string, DisclosureRow[]>();

function disclosureDbError(action: string, message: string): Error {
  const lower = message.toLowerCase();
  if (lower.includes("request_type") || lower.includes("withdrawal_amount")) {
    return new Error(
      `${action}: run Supabase migration 019_customer_request_withdrawals.sql.`
    );
  }
  if (lower.includes("request_reason")) {
    return new Error(
      `${action}: run Supabase migration 018_balance_disclosure_request_reason.sql.`
    );
  }
  if (lower.includes("customer_balance_disclosures")) {
    return new Error(
      `${action}: run Supabase migration 017_customer_balance_disclosures.sql.`
    );
  }
  if (
    lower.includes("momo_number") ||
    lower.includes("transaction_proof") ||
    lower.includes("image_url")
  ) {
    return new Error(`${action}: run Supabase migration 020_momo_withdrawal_receipts.sql.`);
  }
  if (lower.includes("agent_delivered")) {
    return new Error(
      `${action}: run Supabase migration 092_agent_withdrawal_delivered.sql.`
    );
  }
  if (lower.includes("agent_notifications_kind_check")) {
    return new Error(
      `${action}: re-run migration 017, 019, 020, or 092 for notification kinds in Supabase.`
    );
  }
  return new Error(`${action}: ${message}`);
}

function tenantKey(tenantId: string): string {
  return tenantId;
}

function getMemoryList(tenantId: string): DisclosureRow[] {
  return memoryDisclosures.get(tenantKey(tenantId)) ?? [];
}

function setMemoryList(tenantId: string, rows: DisclosureRow[]): void {
  memoryDisclosures.set(tenantKey(tenantId), rows);
}

/** Shared in-memory lookup for local/test mode (when Supabase is not configured). */
export function getMemoryBalanceDisclosureRow(
  tenantId: string,
  disclosureId: string
): DisclosureRow | null {
  return getMemoryList(tenantId).find((r) => r.id === disclosureId) ?? null;
}

function mapRow(
  row: DisclosureRow,
  extras?: {
    customerName?: string;
    customerPhone?: string;
    customerAccountNumber?: string;
    fieldAgentName?: string;
    isFieldAgentRequest?: boolean;
    requestSource?: "field_agent" | "customer_app";
  }
): BalanceDisclosure {
  const customerApp = isCustomerAppDisclosure(row);
  const parsed = balanceDisclosureSchema.parse({
    id: row.id,
    tenantId: row.tenant_id,
    customerId: row.customer_id,
    fieldAgentId: row.field_agent_id,
    customerName: extras?.customerName,
    customerPhone: extras?.customerPhone,
    customerAccountNumber: extras?.customerAccountNumber,
    fieldAgentName: customerApp ? "Customer app" : extras?.fieldAgentName,
    isFieldAgentRequest:
      extras?.isFieldAgentRequest ?? isFieldAgentRequester(row.field_agent_id),
    requestSource: extras?.requestSource ?? (customerApp ? "customer_app" : "field_agent"),
    requestType: row.request_type ?? "balance",
    status: row.status,
    balanceAmount: row.balance_amount != null ? Number(row.balance_amount) : undefined,
    withdrawalAmount:
      row.withdrawal_amount != null ? Number(row.withdrawal_amount) : undefined,
    fulfillmentMode: row.fulfillment_mode ?? undefined,
    requestedAt: row.requested_at,
    approvedAt: row.approved_at ?? undefined,
    expiresAt: row.expires_at ?? undefined,
    requestReason: row.request_reason ?? undefined,
    rejectedReason: row.rejected_reason ?? undefined,
    momoNumber: row.momo_number ?? undefined,
    momoAccountName: row.momo_account_name ?? undefined,
    momoNetwork:
      row.momo_network === "MTN" || row.momo_network === "VOD" || row.momo_network === "ATL"
        ? row.momo_network
        : undefined,
    payoutReference: row.payout_reference ?? undefined,
    transactionProofImage: row.transaction_proof_image ?? undefined,
    generatedReceiptImage: row.generated_receipt_image ?? undefined,
    paidAt: row.paid_at ?? undefined,
    agentDeliveredBy: row.agent_delivered_by ?? undefined,
    agentDeliveredAt: row.agent_delivered_at ?? undefined
  });
  // Ensure delivery fields survive even if an older @bms/shared schema strips them.
  return {
    ...parsed,
    agentDeliveredBy: row.agent_delivered_by ?? parsed.agentDeliveredBy,
    agentDeliveredAt: row.agent_delivered_at ?? parsed.agentDeliveredAt
  };
}

function asDisclosureRow(data: Record<string, unknown>): DisclosureRow {
  return {
    ...(data as unknown as DisclosureRow),
    request_type: ((data.request_type as CustomerRequestType | undefined) ?? "balance") as CustomerRequestType,
    agent_delivered_by:
      data.agent_delivered_by != null ? String(data.agent_delivered_by) : null,
    agent_delivered_at:
      data.agent_delivered_at != null ? String(data.agent_delivered_at) : null
  };
}

function isCashFulfillmentMode(mode: string | null | undefined): boolean {
  return mode !== "momo";
}

function canMarkAgentDelivered(row: DisclosureRow): boolean {
  if (row.request_type !== "withdrawal") {
    return false;
  }
  if (row.agent_delivered_at) {
    return false;
  }
  // Cash: teller Pay now completed → agent delivers to customer.
  // MoMo: completed once teller pays and sends to customer's MoMo wallet.
  if (isCashFulfillmentMode(row.fulfillment_mode) && row.status === "completed") {
    return true;
  }
  return false;
}

function isVisibleBalanceApproval(row: DisclosureRow, now = Date.now()): boolean {
  if (row.request_type !== "balance") {
    return false;
  }
  if (row.status !== "approved" || row.balance_amount == null || !row.expires_at) {
    return false;
  }
  return new Date(row.expires_at).getTime() > now;
}

function isActiveWithdrawalApproval(row: DisclosureRow): boolean {
  if (row.request_type !== "withdrawal") {
    return false;
  }
  // Delivered to customer — process complete; allow a new withdrawal request.
  if (row.agent_delivered_at) {
    return false;
  }
  // Susu cash: cs_approved (awaiting teller) → completed (office cash ready).
  // MoMo / legacy: approved.
  return (
    row.status === "approved" ||
    row.status === "cs_approved" ||
    row.status === "bank_executed" ||
    row.status === "completed"
  );
}

async function expireStaleBalanceRows(tenantId: string): Promise<void> {
  const supabase = getSupabaseAdminClient();
  const now = new Date().toISOString();
  if (supabase) {
    await supabase
      .from("customer_balance_disclosures")
      .update({ status: "expired" })
      .eq("tenant_id", tenantId)
      .eq("request_type", "balance")
      .eq("status", "approved")
      .lt("expires_at", now);
    return;
  }

  const rows = getMemoryList(tenantId);
  let changed = false;
  for (const row of rows) {
    if (
      row.request_type === "balance" &&
      row.status === "approved" &&
      row.expires_at &&
      new Date(row.expires_at).getTime() <= Date.now()
    ) {
      row.status = "expired";
      changed = true;
    }
  }
  if (changed) {
    setMemoryList(tenantId, rows);
  }
}

async function fetchRowsForAgent(tenantId: string, fieldAgentId: string): Promise<DisclosureRow[]> {
  await expireStaleBalanceRows(tenantId);
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await selectDisclosureRows((columns) =>
      supabase
        .from("customer_balance_disclosures")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("field_agent_id", fieldAgentId)
        .order("requested_at", { ascending: false })
    );
    if (error) {
      throw disclosureDbError("Failed to load customer requests", error.message);
    }
    return asDisclosureRows(data);
  }

  return getMemoryList(tenantId).filter((r) => r.field_agent_id === fieldAgentId);
}

async function fetchPendingForTenant(tenantId: string): Promise<DisclosureRow[]> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await selectDisclosureRows((columns) =>
      supabase
        .from("customer_balance_disclosures")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("status", "pending")
        .order("requested_at", { ascending: true })
    );
    if (error) {
      throw disclosureDbError("Failed to load pending requests", error.message);
    }
    return asDisclosureRows(data);
  }

  return getMemoryList(tenantId).filter((r) => r.status === "pending");
}

async function getRowById(tenantId: string, id: string): Promise<DisclosureRow | undefined> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await selectDisclosureRows((columns) =>
      supabase
        .from("customer_balance_disclosures")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("id", id)
        .maybeSingle()
    );
    if (error) {
      throw disclosureDbError("Failed to load customer request", error.message);
    }
    if (!data) {
      return undefined;
    }
    return asDisclosureRow(data as Record<string, unknown>);
  }

  return getMemoryList(tenantId).find((r) => r.id === id);
}

async function reconcileApprovedWithdrawalDebit(
  tenantId: string,
  row: DisclosureRow,
  customer: NonNullable<Awaited<ReturnType<typeof getCustomerById>>>
): Promise<void> {
  if (row.request_type !== "withdrawal" || row.status !== "approved") {
    return;
  }
  const amount = Number(row.withdrawal_amount ?? 0);
  if (amount <= 0) {
    return;
  }
  try {
    await postWithdrawalForApprovedDisclosure({
      tenantId,
      customerId: row.customer_id,
      homeBranchId: customer.homeBranchId,
      amount,
      disclosureId: row.id,
      recordedByUserId: row.approved_by ?? row.field_agent_id,
      fieldAgentId: row.field_agent_id,
      notes: withdrawalApprovalNotes(row.id, row.fulfillment_mode, row.payout_reference)
    });
  } catch (error) {
    console.warn(
      `[balanceDisclosure] Could not reconcile withdrawal debit for disclosure ${row.id}:`,
      error instanceof Error ? error.message : error
    );
  }
}

async function enrichDisclosures(
  tenantId: string,
  rows: DisclosureRow[]
): Promise<BalanceDisclosure[]> {
  const fieldAgentIds = await resolveFieldAgentUserIds(
    tenantId,
    rows.map((r) => r.field_agent_id)
  );
  const result: BalanceDisclosure[] = [];
  for (const row of rows) {
    const customer = await getCustomerById(tenantId, row.customer_id);
    if (customer) {
      await reconcileApprovedWithdrawalDebit(tenantId, row, customer);
    }
    result.push(
      mapRow(row, {
        customerName: customer?.fullName,
        customerPhone: customer?.phone,
        customerAccountNumber: customer?.accountNumber,
        fieldAgentName: customer?.assignedFieldAgentName ?? customer?.createdByFieldAgentName,
        isFieldAgentRequest: fieldAgentIds.has(row.field_agent_id)
      })
    );
  }
  return result;
}

async function assertAgentOwnsCustomer(
  tenantId: string,
  fieldAgentId: string,
  customerId: string
) {
  const customer = await getCustomerById(tenantId, customerId);
  if (!customer) {
    throw new Error("Customer not found");
  }
  if (customer.status !== "active") {
    throw new Error("Requests are only allowed for active customers");
  }
  if (
    customer.assignedFieldAgentId !== fieldAgentId &&
    customer.createdByFieldAgentId !== fieldAgentId
  ) {
    throw new Error("Customer is not assigned to you");
  }
  return customer;
}

export async function requestCustomerApproval(
  tenantId: string,
  fieldAgentId: string,
  customerId: string,
  input: unknown
): Promise<BalanceDisclosure> {
  const payload = requestCustomerApprovalSchema.parse(input ?? {});
  if (payload.type === "withdrawal" && payload.fulfillmentMode === "momo") {
    if (!payload.momoNumber?.trim() || !payload.momoAccountName?.trim()) {
      throw new Error("MoMo number and account name are required for MoMo withdrawals");
    }
  }
  const customer = await assertAgentOwnsCustomer(tenantId, fieldAgentId, customerId);

  const existing = await fetchRowsForAgent(tenantId, fieldAgentId);
  const forCustomer = existing.filter((r) => r.customer_id === customerId);
  const pendingSameType = forCustomer.find(
    (r) => r.status === "pending" && r.request_type === payload.type
  );
  if (pendingSameType) {
    return mapRow(pendingSameType, { customerName: customer.fullName });
  }

  if (payload.type === "balance") {
    const visible = forCustomer.find((r) => isVisibleBalanceApproval(r));
    if (visible) {
      throw new Error("Balance is already visible. Wait until the coordinator's visibility window ends.");
    }
  } else {
    if (customer.kycTier === "simplified") {
      const formSetup = await getRegistrationFormSetup(tenantId);
      if (!formSetup.simplifiedKyc.allowFieldAgentWithdrawalRequest) {
        throw new Error(
          "This customer is on Simplified KYC (Tier 1). Field agent withdrawal requests are turned off for Simplified KYC accounts — please direct the customer to the branch for face-verified withdrawal, or ask an admin to enable it in Settings → Form setup."
        );
      }
    }
    const activeWithdrawal = forCustomer.find((r) => isActiveWithdrawalApproval(r));
    if (activeWithdrawal) {
      throw new Error(
        "A withdrawal is already approved for this customer. Pay out or wait for coordinator to clear it before requesting again."
      );
    }
    const withdrawable = await getCustomerWithdrawableBalance(tenantId, customerId);
    if (payload.amount > withdrawable) {
      throw new Error(
        `Withdrawal exceeds available funds. Withdrawable: GHS ${formatAccountAmount(withdrawable)} (opening deposit cannot be withdrawn).`
      );
    }
  }

  const id = randomUUID();
  const requestedAt = new Date().toISOString();
  const row: DisclosureRow = {
    id,
    tenant_id: tenantId,
    customer_id: customerId,
    field_agent_id: fieldAgentId,
    request_type: payload.type,
    status: "pending",
    balance_amount: null,
    withdrawal_amount: payload.type === "withdrawal" ? payload.amount : null,
    fulfillment_mode: payload.type === "withdrawal" ? payload.fulfillmentMode : null,
    requested_at: requestedAt,
    approved_at: null,
    expires_at: null,
    approved_by: null,
    request_reason: payload.reason,
    rejected_reason: null,
    momo_number: payload.type === "withdrawal" && payload.fulfillmentMode === "momo" ? payload.momoNumber!.trim() : null,
    momo_account_name:
      payload.type === "withdrawal" && payload.fulfillmentMode === "momo"
        ? payload.momoAccountName!.trim()
        : null,
    payout_reference: null,
    transaction_proof_image: null,
    generated_receipt_image: null,
    paid_at: null,
    agent_delivered_by: null,
    agent_delivered_at: null
  };

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase.from("customer_balance_disclosures").insert({
      id: row.id,
      tenant_id: row.tenant_id,
      customer_id: row.customer_id,
      field_agent_id: row.field_agent_id,
      request_type: row.request_type,
      status: row.status,
      withdrawal_amount: row.withdrawal_amount,
      fulfillment_mode: row.fulfillment_mode,
      requested_at: row.requested_at,
      request_reason: row.request_reason,
      momo_number: row.momo_number,
      momo_account_name: row.momo_account_name
    });
    if (error) {
      throw disclosureDbError("Failed to submit request", error.message);
    }
  } else {
    setMemoryList(tenantId, [row, ...getMemoryList(tenantId)]);
  }

  const pendingKind =
    payload.type === "withdrawal" ? "withdrawal_request_pending" : "balance_request_pending";
  const pendingTitle =
    payload.type === "withdrawal" ? "Withdrawal pending approval" : "Balance request pending";
  const amountLine =
    payload.type === "withdrawal" && payload.amount != null
      ? ` GHS ${formatAccountAmount(payload.amount)}`
      : "";
  try {
    // Field-agent cash: coordinator (+ admin) only — not Customer Service.
    // MoMo: coordinator can pay; CS may assist. Balance visibility: coordinator/admin.
    const staffRoles =
      payload.type === "withdrawal"
        ? payload.fulfillmentMode === "momo"
          ? (["coordinator", "admin", "customer_service"] as const)
          : (["coordinator", "admin"] as const)
        : (["coordinator", "admin"] as const);
    await notifyTenantStaff({
      tenantId,
      roles: [...staffRoles],
      kind: pendingKind,
      customerId,
      title: pendingTitle,
      body:
        payload.type === "withdrawal" && payload.fulfillmentMode !== "momo"
          ? `${customer.fullName}${amountLine} — Coordinator: call registration phone, then approve. Teller Pay now next.`
          : `${customer.fullName}${amountLine} — review in Pending approvals.`
    });
  } catch {
    // Non-blocking
  }

  return mapRow(row, {
    customerName: customer.fullName,
    customerPhone: customer.phone,
    customerAccountNumber: customer.accountNumber
  });
}

/** @deprecated Use requestCustomerApproval */
export async function requestCustomerBalanceDisclosure(
  tenantId: string,
  fieldAgentId: string,
  customerId: string,
  input: unknown
): Promise<BalanceDisclosure> {
  const body =
    typeof input === "object" && input !== null && "type" in input
      ? input
      : { type: "balance" as const, ...(input as object) };
  return requestCustomerApproval(tenantId, fieldAgentId, customerId, body);
}

function latestPerCustomerAndType(rows: DisclosureRow[]): DisclosureRow[] {
  const latest = new Map<string, DisclosureRow>();
  for (const row of rows) {
    const key = `${row.customer_id}:${row.request_type}`;
    if (!latest.has(key)) {
      latest.set(key, row);
    }
  }
  return [...latest.values()];
}

export async function listAgentBalanceDisclosures(
  tenantId: string,
  fieldAgentId: string
): Promise<BalanceDisclosure[]> {
  const rows = await fetchRowsForAgent(tenantId, fieldAgentId);
  const visibleOrActionable = latestPerCustomerAndType(rows).filter((r) => {
    if (r.status === "pending" || r.status === "rejected") {
      return true;
    }
    if (r.request_type === "balance") {
      return isVisibleBalanceApproval(r);
    }
    return isActiveWithdrawalApproval(r);
  });
  return enrichDisclosures(tenantId, visibleOrActionable);
}

/** Full withdrawal history for the field agent activity tracker (not latest-only). */
export async function listAgentWithdrawalActivity(
  tenantId: string,
  fieldAgentId: string,
  limit = 120
): Promise<BalanceDisclosure[]> {
  const rows = await fetchRowsForAgent(tenantId, fieldAgentId);
  const withdrawals = rows
    .filter((r) => r.request_type === "withdrawal")
    .sort((a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime())
    .slice(0, Math.max(1, Math.min(limit, 300)));
  return enrichDisclosures(tenantId, withdrawals);
}

export async function listPendingBalanceDisclosures(tenantId: string): Promise<BalanceDisclosure[]> {
  const rows = await fetchPendingForTenant(tenantId);
  return enrichDisclosures(tenantId, rows);
}

async function fetchWithdrawalsForTenant(tenantId: string, limit = 300): Promise<DisclosureRow[]> {
  await expireStaleBalanceRows(tenantId);
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await selectDisclosureRows((columns) =>
      supabase
        .from("customer_balance_disclosures")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("request_type", "withdrawal")
        .order("requested_at", { ascending: false })
        .limit(limit)
    );
    if (error) {
      throw disclosureDbError("Failed to load withdrawal requests", error.message);
    }
    return asDisclosureRows(data);
  }

  return getMemoryList(tenantId)
    .filter((r) => r.request_type === "withdrawal")
    .sort((a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime())
    .slice(0, limit);
}

function enrichWithdrawalsLight(
  rows: DisclosureRow[],
  customers: Awaited<ReturnType<typeof listCustomers>>,
  fieldAgentIds: Set<string>
): BalanceDisclosure[] {
  const customerById = new Map(customers.map((c) => [c.id, c]));
  const agentNameById = new Map<string, string>();
  for (const c of customers) {
    if (c.assignedFieldAgentId && c.assignedFieldAgentName) {
      agentNameById.set(c.assignedFieldAgentId, c.assignedFieldAgentName);
    }
  }

  return rows.map((row) => {
    const customer = customerById.get(row.customer_id);
    return mapRow(row, {
      customerName: customer?.fullName,
      customerPhone: customer?.phone,
      customerAccountNumber: customer?.accountNumber,
      fieldAgentName: isCustomerAppDisclosure(row)
        ? "Customer app"
        : agentNameById.get(row.field_agent_id) ??
          customer?.assignedFieldAgentName ??
          customer?.createdByFieldAgentName,
      isFieldAgentRequest: fieldAgentIds.has(row.field_agent_id)
    });
  });
}

type DisclosureScope = {
  role: string;
  scopeType: "head_office" | "branch";
  branchId?: string;
  filterBranchId?: string;
  fieldAgentId?: string;
};

function filterWithdrawalsByScope(
  rows: DisclosureRow[],
  customers: Awaited<ReturnType<typeof listCustomers>>,
  scope: DisclosureScope
): DisclosureRow[] {
  const customerById = new Map(customers.map((c) => [c.id, c]));
  let filtered = rows;

  if (scope.fieldAgentId) {
    filtered = filtered.filter((r) => r.field_agent_id === scope.fieldAgentId);
  }

  const branchId =
    scope.filterBranchId?.trim() ||
    (scope.scopeType !== "head_office" ? scope.branchId : undefined);
  if (branchId) {
    filtered = filtered.filter((r) => customerById.get(r.customer_id)?.homeBranchId === branchId);
  }

  return filtered;
}

export async function listTenantWithdrawalDisclosures(
  tenantId: string,
  scope: DisclosureScope
): Promise<BalanceDisclosure[]> {
  const [rows, customers] = await Promise.all([
    fetchWithdrawalsForTenant(tenantId),
    listCustomers(tenantId)
  ]);
  const scoped = filterWithdrawalsByScope(rows, customers, scope);
  const fieldAgentIds = await resolveFieldAgentUserIds(
    tenantId,
    scoped.map((r) => r.field_agent_id)
  );
  return enrichWithdrawalsLight(scoped, customers, fieldAgentIds);
}

function withdrawalApprovalNotes(
  disclosureId: string,
  fulfillmentMode: string | null,
  payoutReference?: string | null
): string {
  const modeLabel =
    fulfillmentMode === "momo"
      ? "MoMo"
      : fulfillmentMode === "agent_next_day"
        ? "agent next-day cash"
        : fulfillmentMode === "next_day_cash"
          ? "next-day cash"
          : "cash";
  const ref = payoutReference?.trim() ? ` · Ref ${payoutReference.trim()}` : "";
  return `Field agent withdrawal approved (${modeLabel}) · req ${disclosureId.slice(0, 8)}${ref}`;
}

export async function approveBalanceDisclosure(
  context: TransactionRequestContext,
  disclosureId: string,
  input: unknown = {}
): Promise<BalanceDisclosure> {
  const tenantId = context.tenantId;
  const coordinatorId = context.userId;
  const approvalPayload = approveCustomerRequestSchema.parse(input ?? {});
  const row = await getRowById(tenantId, disclosureId);
  if (!row) {
    throw new Error("Request not found");
  }
  if (row.status !== "pending") {
    throw new Error("Only pending requests can be approved");
  }

  const customer = await getCustomerById(tenantId, row.customer_id);
  if (!customer) {
    throw new Error("Customer not found");
  }

  const approvedAt = new Date();
  const ledgerBalance = await computeCustomerBalance(tenantId, row.customer_id);

  if (row.request_type === "withdrawal") {
    const workflow = await getApprovalWorkflow(tenantId);
    if (!roleMayApprove(workflow, "withdrawal", context.role)) {
      throw new Error("Your role is not allowed to approve withdrawals.");
    }

    const amount = Number(row.withdrawal_amount ?? 0);
    if (amount <= 0) {
      throw new Error("Invalid withdrawal amount on request");
    }
    const withdrawable = await getCustomerWithdrawableBalance(tenantId, row.customer_id);
    if (withdrawable < amount) {
      throw new Error(
        `Insufficient withdrawable balance. Available: GHS ${formatAccountAmount(withdrawable)} (ledger GHS ${formatAccountAmount(ledgerBalance)}); withdrawal is GHS ${formatAccountAmount(amount)}.`
      );
    }

    const isMomo = row.fulfillment_mode === "momo";
    const fieldAgentRequest = await isFieldAgentRequesterAsync(tenantId, row.field_agent_id);
    const customerAppRequest = isCustomerAppDisclosure(row);
    const tenantModules = await loadTenantModules(tenantId);
    const hasBankingModule = hasTenantModule(tenantModules, "banking");
    const hasCsApproval = context.permissions?.includes("agency.withdrawals.approve");
    // Field-agent requests, customer-app requests, MoMo withdrawals, and Susu-only tenants
    // always authorize directly to teller Pay now — never routed through Agency CS bank products.
    const postsDirectly =
      fieldAgentRequest || customerAppRequest || isMomo || !hasBankingModule || !hasCsApproval;

    if (!isMomo && (fieldAgentRequest || customerAppRequest)) {
      if (context.role !== "admin" && context.role !== "coordinator") {
        throw new Error(
          "Cash withdrawals from the field or customer app are approved by a coordinator (after calling the customer), then paid by the teller. Customer Service is not in this path."
        );
      }
    }

    if (postsDirectly) {
      // Cash & MoMo: authorize only — teller Pay now debits customer ledger and till cash.
      const approvedAtIso = approvedAt.toISOString();
      const patch = {
        status: "cs_approved" as const,
        balance_amount: ledgerBalance,
        approved_at: approvedAtIso,
        approved_by: coordinatorId,
        cs_approved_by: coordinatorId,
        cs_approved_at: approvedAtIso
      };

      const supabase = getSupabaseAdminClient();
      if (supabase) {
        const { error } = await supabase
          .from("customer_balance_disclosures")
          .update(patch)
          .eq("tenant_id", tenantId)
          .eq("id", disclosureId);
        if (error) {
          throw disclosureDbError("Failed to approve withdrawal", error.message);
        }
      } else {
        Object.assign(row, patch);
      }

      const updated: DisclosureRow = { ...row, ...patch, status: "cs_approved" };
      const momoSummary = isMomo
        ? `${row.momo_account_name ?? "Recipient"} (${row.momo_number ?? "—"})`
        : "";

      if (customerAppRequest) {
        await notifyCustomerAppDisclosure(row, {
          kind: "withdrawal_approved",
          title: isMomo ? "MoMo withdrawal approved" : "Cash withdrawal approved",
          body: isMomo
            ? `GHS ${formatAccountAmount(amount)} is approved. The office will send it to ${momoSummary}.`
            : `GHS ${formatAccountAmount(amount)} is approved. Collect cash at the branch after the teller pays.`
        });
      } else {
        await createAgentNotification({
          tenantId,
          userId: row.field_agent_id,
          customerId: row.customer_id,
          kind: "withdrawal_request_approved",
          title: isMomo
            ? "MoMo withdrawal approved — awaiting teller Pay now"
            : "Withdrawal approved — awaiting office cash",
          body: isMomo
            ? `${customer.fullName}: GHS ${formatAccountAmount(amount)} approved for MoMo (${momoSummary}). Teller Pay now will complete payout.`
            : `${customer.fullName}: GHS ${formatAccountAmount(amount)} approved. Collect from the office after teller Pay now, then deliver next visit.`
        });
      }

      try {
        await notifyTenantStaff({
          tenantId,
          roles: ["teller", "admin"],
          kind: "withdrawal_ready_for_teller",
          customerId: row.customer_id,
          title: isMomo
            ? customerAppRequest
              ? "Customer MoMo withdrawal ready — Pay now"
              : "Field MoMo withdrawal ready — Pay now"
            : customerAppRequest
              ? "Customer cash withdrawal ready — Pay now"
              : "Field withdrawal ready — Pay now",
          body: isMomo
            ? `${customer.fullName}: GHS ${formatAccountAmount(amount)} → MoMo ${momoSummary} — pay from Branch counter till.`
            : customerAppRequest
              ? `${customer.fullName}: GHS ${formatAccountAmount(amount)} — pay from Branch counter till. Customer collects at the branch.`
              : `${customer.fullName}: GHS ${formatAccountAmount(amount)} — pay from Branch counter till, then agent delivers next visit.`
        });
      } catch {
        // Non-blocking
      }

      return mapRow(updated, {
        customerName: customer.fullName,
        customerPhone: customer.phone,
        customerAccountNumber: customer.accountNumber
      });
    }

    if (!isMomo) {
      if (!hasCsApproval && context.role !== "admin") {
        throw new Error("Only Customer Service can verify cash withdrawal requests.");
      }

      const { customerServiceApproveWithdrawal } = await import("./agencyBankingService.js");
      return customerServiceApproveWithdrawal(context, disclosureId, {
        bankProductId: approvalPayload.bankProductId,
        workflowData: approvalPayload.workflowData
      });
    }

    if (!hasCsApproval && context.role !== "admin") {
      throw new Error("Only Customer Service can verify MoMo withdrawal requests.");
    }

    const { customerServiceApproveWithdrawal } = await import("./agencyBankingService.js");
    return customerServiceApproveWithdrawal(context, disclosureId, {
      bankProductId: approvalPayload.bankProductId,
      workflowData: approvalPayload.workflowData
    });
  }

  if (context.role !== "admin" && context.role !== "coordinator") {
    throw new Error("Only admin or coordinator can approve balance visibility requests");
  }

  const visibleHours = approvalPayload.visibleHours ?? DEFAULT_VISIBLE_HOURS;
  const expiresAt = new Date(approvedAt.getTime() + resolveVisibleMs(visibleHours));
  const patch = {
    status: "approved",
    balance_amount: ledgerBalance,
    approved_at: approvedAt.toISOString(),
    expires_at: expiresAt.toISOString(),
    approved_by: coordinatorId
  };

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customer_balance_disclosures")
      .update(patch)
      .eq("tenant_id", tenantId)
      .eq("id", disclosureId);
    if (error) {
      throw disclosureDbError("Failed to approve balance request", error.message);
    }
  } else {
    Object.assign(row, patch);
  }

  const updated: DisclosureRow = { ...row, ...patch, balance_amount: ledgerBalance };

  await createAgentNotification({
    tenantId,
    userId: row.field_agent_id,
    customerId: row.customer_id,
    kind: "balance_disclosure_approved",
    title: "Balance approved",
    body: `${customer.fullName}: GHS ${formatAccountAmount(ledgerBalance)} — visible for ${formatVisibleDuration(visibleHours)}`
  });

  return mapRow(updated, { customerName: customer.fullName });
}

export async function rejectBalanceDisclosure(
  tenantId: string,
  coordinatorId: string,
  disclosureId: string,
  input: unknown,
  actorRole?: string
): Promise<BalanceDisclosure> {
  const parsed = rejectBalanceDisclosureSchema.parse(input ?? {});
  const row = await getRowById(tenantId, disclosureId);
  if (!row) {
    throw new Error("Request not found");
  }
  if (row.status !== "pending") {
    throw new Error("Only pending requests can be rejected");
  }

  if (row.request_type === "withdrawal") {
    const workflow = await getApprovalWorkflow(tenantId);
    if (!actorRole || !roleMayApprove(workflow, "withdrawal", actorRole)) {
      throw new Error("Your role is not allowed to decline withdrawals.");
    }
  } else if (actorRole !== "admin" && actorRole !== "coordinator") {
    throw new Error("Only admin or coordinator can decline balance requests.");
  }

  const customer = await getCustomerById(tenantId, row.customer_id);
  const patch = {
    status: "rejected",
    approved_by: coordinatorId,
    rejected_reason: parsed.reason ?? null
  };

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customer_balance_disclosures")
      .update(patch)
      .eq("tenant_id", tenantId)
      .eq("id", disclosureId);
    if (error) {
      throw disclosureDbError("Failed to reject request", error.message);
    }
  } else {
    Object.assign(row, patch);
  }

  const updated: DisclosureRow = { ...row, ...patch, status: "rejected" };
  const isWithdrawal = row.request_type === "withdrawal";

  if (isCustomerAppDisclosure(row)) {
    await notifyCustomerAppDisclosure(row, {
      kind: "withdrawal_declined",
      title: "Withdrawal declined",
      body: parsed.reason
        ? `Your withdrawal was declined. ${parsed.reason}`
        : "Your withdrawal was declined. Visit the office if you need help."
    });
  } else {
    await createAgentNotification({
      tenantId,
      userId: row.field_agent_id,
      customerId: row.customer_id,
      kind: isWithdrawal ? "withdrawal_request_rejected" : "balance_disclosure_rejected",
      title: isWithdrawal ? "Withdrawal declined" : "Balance request declined",
      body: customer
        ? `${customer.fullName}${parsed.reason ? ` — ${parsed.reason}` : ""}`
        : "Your coordinator declined this request."
    });
  }

  return mapRow(updated, { customerName: customer?.fullName });
}

export async function markAgentWithdrawalDelivered(
  tenantId: string,
  fieldAgentId: string,
  disclosureId: string
): Promise<BalanceDisclosure> {
  const row = await getRowById(tenantId, disclosureId);
  if (!row || row.request_type !== "withdrawal") {
    throw new Error("Withdrawal request not found");
  }
  if (row.field_agent_id !== fieldAgentId) {
    throw new Error("You can only confirm delivery for your own withdrawal requests");
  }
  if (row.agent_delivered_at) {
    const customer = await getCustomerById(tenantId, row.customer_id);
    return mapRow(row, {
      customerName: customer?.fullName,
      customerPhone: customer?.phone,
      customerAccountNumber: customer?.accountNumber
    });
  }
  if (!canMarkAgentDelivered(row)) {
    throw new Error(
      "Delivery can be confirmed after office cash Pay now (or MoMo approval). Collect office cash first if needed."
    );
  }

  const now = new Date().toISOString();
  const patch = {
    agent_delivered_by: fieldAgentId,
    agent_delivered_at: now
  };

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data: updatedRows, error } = await selectDisclosureRows((columns) =>
      supabase
        .from("customer_balance_disclosures")
        .update(patch)
        .eq("tenant_id", tenantId)
        .eq("id", disclosureId)
        .eq("field_agent_id", fieldAgentId)
        .select(columns)
    );
    if (error) {
      throw disclosureDbError("Failed to confirm delivery", error.message);
    }
    const saved = Array.isArray(updatedRows)
      ? (updatedRows[0] as Record<string, unknown> | undefined)
      : undefined;
    if (!saved?.agent_delivered_at) {
      throw new Error(
        "Delivery was not saved. Apply Supabase migration 092_agent_withdrawal_delivered.sql and retry."
      );
    }
    Object.assign(row, asDisclosureRow(saved));
  } else {
    Object.assign(row, patch);
  }

  const customer = await getCustomerById(tenantId, row.customer_id);
  const amount = Number(row.withdrawal_amount ?? 0);
  const customerLabel = customer?.fullName ?? "Customer";

  try {
    await notifyTenantStaff({
      tenantId,
      roles: ["admin", "coordinator"],
      kind: "withdrawal_agent_delivered",
      customerId: row.customer_id,
      title: "Field agent delivered cash",
      body: `${customerLabel}: GHS ${formatAccountAmount(amount)} delivered by field agent. Withdrawal process complete.`
    });
  } catch {
    try {
      await notifyTenantStaff({
        tenantId,
        roles: ["admin", "coordinator"],
        kind: "workspace_activity",
        customerId: row.customer_id,
        title: "Field agent delivered cash",
        body: `${customerLabel}: GHS ${formatAccountAmount(amount)} delivered by field agent. Withdrawal process complete.`
      });
    } catch {
      // Non-blocking
    }
  }

  return mapRow(row, {
    customerName: customer?.fullName,
    customerPhone: customer?.phone,
    customerAccountNumber: customer?.accountNumber
  });
}

export async function markAgentWithdrawalsDeliveredBulk(
  tenantId: string,
  fieldAgentId: string,
  disclosureIds?: string[]
): Promise<BalanceDisclosure[]> {
  const rows = await fetchRowsForAgent(tenantId, fieldAgentId);
  const targets = rows.filter((row) => {
    if (!canMarkAgentDelivered(row)) {
      return false;
    }
    if (disclosureIds?.length) {
      return disclosureIds.includes(row.id);
    }
    return true;
  });

  const results: BalanceDisclosure[] = [];
  for (const row of targets) {
    results.push(await markAgentWithdrawalDelivered(tenantId, fieldAgentId, row.id));
  }
  return results;
}

export async function listCustomerAccountWithdrawalRows(
  tenantId: string,
  customerId: string
): Promise<DisclosureRow[]> {
  await expireStaleBalanceRows(tenantId);
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await selectDisclosureRows((columns) =>
      supabase
        .from("customer_balance_disclosures")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("customer_id", customerId)
        .eq("request_type", "withdrawal")
        .order("requested_at", { ascending: false })
        .limit(40)
    );
    if (error) {
      throw disclosureDbError("Failed to load withdrawals", error.message);
    }
    return asDisclosureRows(data);
  }
  return getMemoryList(tenantId)
    .filter((r) => r.customer_id === customerId && r.request_type === "withdrawal")
    .sort((a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime());
}

export function isOpenCustomerWithdrawal(row: DisclosureRow): boolean {
  if (row.request_type !== "withdrawal") {
    return false;
  }
  if (row.status === "pending") {
    return true;
  }
  return isActiveWithdrawalApproval(row);
}

export function mapCustomerAccountWithdrawal(row: DisclosureRow): CustomerAccountWithdrawal {
  return {
    id: row.id,
    amount: Number(row.withdrawal_amount ?? 0),
    fulfillmentMode: (row.fulfillment_mode === "momo" ? "momo" : "next_day_cash") as
      | "next_day_cash"
      | "momo",
    status:
      row.status === "rejected" && row.rejected_reason === CUSTOMER_APP_CANCEL_REASON
        ? "cancelled"
        : row.status,
    requestedAt: row.requested_at,
    approvedAt: row.approved_at ?? undefined,
    paidAt: row.paid_at ?? undefined,
    rejectedReason: row.rejected_reason ?? undefined,
    momoNumber: row.momo_number ?? undefined,
    momoAccountName: row.momo_account_name ?? undefined,
    momoNetwork:
      row.momo_network === "MTN" || row.momo_network === "VOD" || row.momo_network === "ATL"
        ? row.momo_network
        : undefined
  };
}

export async function insertCustomerAccountWithdrawalRow(input: {
  id: string;
  tenantId: string;
  customerId: string;
  amount: number;
  fulfillmentMode: "next_day_cash" | "momo";
  requestedAt: string;
  reason: string;
  momoNumber: string | null;
  momoAccountName: string | null;
  momoNetwork: string | null;
}): Promise<void> {
  const row: DisclosureRow = {
    id: input.id,
    tenant_id: input.tenantId,
    customer_id: input.customerId,
    field_agent_id: CUSTOMER_APP_REQUESTER_ID,
    request_type: "withdrawal",
    status: "pending",
    balance_amount: null,
    withdrawal_amount: input.amount,
    fulfillment_mode: input.fulfillmentMode,
    requested_at: input.requestedAt,
    approved_at: null,
    expires_at: null,
    approved_by: null,
    request_reason: input.reason,
    rejected_reason: null,
    momo_number: input.momoNumber,
    momo_account_name: input.momoAccountName,
    payout_reference: null,
    transaction_proof_image: null,
    generated_receipt_image: null,
    paid_at: null,
    agent_delivered_by: null,
    agent_delivered_at: null,
    request_source: "customer_app",
    momo_network: input.momoNetwork
  };
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const payload: Record<string, unknown> = {
      id: row.id,
      tenant_id: row.tenant_id,
      customer_id: row.customer_id,
      field_agent_id: row.field_agent_id,
      request_type: row.request_type,
      status: row.status,
      withdrawal_amount: row.withdrawal_amount,
      fulfillment_mode: row.fulfillment_mode,
      requested_at: row.requested_at,
      request_reason: row.request_reason,
      momo_number: row.momo_number,
      momo_account_name: row.momo_account_name,
      request_source: row.request_source ?? "customer_app",
      momo_network: row.momo_network ?? null
    };
    const { error } = await supabase.from("customer_balance_disclosures").insert(payload);
    if (error && /request_source|momo_network/i.test(error.message)) {
      throw new Error(
        "Customer withdrawal storage is not ready. Apply migration 137_customer_account_withdrawals.sql in Supabase."
      );
    }
    if (error) {
      throw disclosureDbError("Failed to submit withdrawal", error.message);
    }
    return;
  }
  setMemoryList(row.tenant_id, [row, ...getMemoryList(row.tenant_id)]);
}

export async function cancelCustomerAccountWithdrawalRow(
  tenantId: string,
  customerId: string,
  disclosureId: string
): Promise<DisclosureRow> {
  const row = await getRowById(tenantId, disclosureId);
  if (!row || row.customer_id !== customerId || row.request_type !== "withdrawal") {
    throw new Error("Withdrawal request not found");
  }
  if (!isCustomerAppDisclosure(row)) {
    throw new Error("Only customer-app withdrawals can be cancelled here");
  }
  if (row.status !== "pending") {
    throw new Error("This request can no longer be cancelled. Call the office if you need help.");
  }

  const cancelledPatch = {
    status: "cancelled",
    rejected_reason: CUSTOMER_APP_CANCEL_REASON
  };
  const fallbackPatch = {
    status: "rejected",
    rejected_reason: CUSTOMER_APP_CANCEL_REASON
  };

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const first = await supabase
      .from("customer_balance_disclosures")
      .update(cancelledPatch)
      .eq("tenant_id", tenantId)
      .eq("id", disclosureId)
      .eq("status", "pending")
      .select("id");
    if (first.error && /status|check/i.test(first.error.message)) {
      const fallback = await supabase
        .from("customer_balance_disclosures")
        .update(fallbackPatch)
        .eq("tenant_id", tenantId)
        .eq("id", disclosureId)
        .eq("status", "pending")
        .select("id");
      if (fallback.error) {
        throw disclosureDbError("Failed to cancel withdrawal", fallback.error.message);
      }
      if (!fallback.data?.length) {
        throw new Error("This request can no longer be cancelled. Call the office if you need help.");
      }
      return { ...row, ...fallbackPatch };
    }
    if (first.error) {
      throw disclosureDbError("Failed to cancel withdrawal", first.error.message);
    }
    if (!first.data?.length) {
      throw new Error("This request can no longer be cancelled. Call the office if you need help.");
    }
    return { ...row, ...cancelledPatch };
  }

  Object.assign(row, cancelledPatch);
  return row;
}
