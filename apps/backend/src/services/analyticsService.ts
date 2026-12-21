import { isActiveDailySusu, type Transaction } from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { listCustomerCreations } from "./customerService.js";
import {
  isSystemLedgerEntry,
  listOverviewLedgerTransactions,
  retainedOpeningFeeOf
} from "./transactionService.js";

function isReversedCollection(tx: Transaction): boolean {
  return tx.type === "susu_reversal" || (tx.type === "daily_susu" && Boolean(tx.reversedAt));
}

/** Customer cash in this row, including an opening fee kept on top of the credited amount. */
function customerCashAmount(tx: Transaction): number {
  return Math.round((tx.amount + retainedOpeningFeeOf(tx)) * 100) / 100;
}

type RoleContext = {
  role: string;
  scopeType: "head_office" | "branch";
  branchId?: string;
  filterBranchId?: string;
  fromDate?: string;
  toDate?: string;
};

function scopedTransactions(transactions: Transaction[], context: RoleContext): Transaction[] {
  let scoped = transactions;
  if (context.scopeType !== "head_office") {
    scoped = transactions.filter((entry) => entry.transactionBranchId === context.branchId);
  }

  if (context.filterBranchId) {
    scoped = scoped.filter((entry) => entry.transactionBranchId === context.filterBranchId);
  }

  if (context.fromDate) {
    const from = context.fromDate.slice(0, 10);
    scoped = scoped.filter((entry) => entry.createdAt.slice(0, 10) >= from);
  }
  if (context.toDate) {
    const to = context.toDate.slice(0, 10);
    scoped = scoped.filter((entry) => entry.createdAt.slice(0, 10) <= to);
  }

  return scoped;
}

type OverviewAggregates = {
  summary: {
    totalTransactions: number;
    totalDeposits: number;
    totalWithdrawals: number;
    totalDailySusu: number;
  };
  agents: AgentPerformanceRow[];
  branches: Array<{
    branchId: string;
    totalAmount: number;
    transactionCount: number;
    depositAmount: number;
    withdrawalAmount: number;
    dailySusuAmount: number;
  }>;
  trend: DailyTrendPoint[];
};

const overviewAggregateInflight = new Map<string, Promise<OverviewAggregates | null>>();

function money(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function countOf(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function missingOverviewFunction(message: string): boolean {
  return /susu_overview_aggregates|could not find the function|schema cache|retained_opening_fee|system_entry_kind/i.test(
    message
  );
}

async function loadOverviewAggregates(
  tenantId: string,
  context: RoleContext
): Promise<OverviewAggregates | null> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return null;
  }

  const scopeBranch = context.scopeType === "head_office" ? "" : context.branchId ?? "";
  const filterBranch = context.filterBranchId ?? "";
  const fromDate = context.fromDate?.slice(0, 10) ?? "";
  const toDate = context.toDate?.slice(0, 10) ?? "";
  const key = `${tenantId}::${scopeBranch}::${filterBranch}::${fromDate}::${toDate}`;
  const pending = overviewAggregateInflight.get(key);
  if (pending) {
    return pending;
  }

  const load = (async () => {
    const { data, error } = await supabase.rpc("susu_overview_aggregates", {
      p_tenant_id: tenantId,
      p_scope_branch: scopeBranch || null,
      p_filter_branch: filterBranch || null,
      p_from: fromDate || null,
      p_to: toDate || null
    });
    if (error) {
      if (missingOverviewFunction(error.message)) {
        return null;
      }
      throw new Error(`Failed to load overview totals: ${error.message}`);
    }
    const payload = (data ?? {}) as Record<string, unknown>;
    const summary = (payload.summary ?? {}) as Record<string, unknown>;
    const agents = Array.isArray(payload.agents) ? payload.agents : [];
    const branches = Array.isArray(payload.branches) ? payload.branches : [];
    const trend = Array.isArray(payload.trend) ? payload.trend : [];
    return {
      summary: {
        totalTransactions: countOf(summary.totalTransactions),
        totalDeposits: money(summary.totalDeposits),
        totalWithdrawals: money(summary.totalWithdrawals),
        totalDailySusu: money(summary.totalDailySusu)
      },
      agents: agents.map((row) => {
        const item = row as Record<string, unknown>;
        return {
          fieldAgentId: String(item.fieldAgentId ?? ""),
          totalCollections: money(item.totalCollections),
          dailySusuCount: countOf(item.dailySusuCount),
          depositCount: countOf(item.depositCount),
          withdrawalCount: countOf(item.withdrawalCount),
          dailySusuAmount: money(item.dailySusuAmount),
          depositAmount: money(item.depositAmount),
          withdrawalAmount: money(item.withdrawalAmount)
        };
      }),
      branches: branches.map((row) => {
        const item = row as Record<string, unknown>;
        return {
          branchId: String(item.branchId ?? ""),
          totalAmount: money(item.totalAmount),
          transactionCount: countOf(item.transactionCount),
          depositAmount: money(item.depositAmount),
          withdrawalAmount: money(item.withdrawalAmount),
          dailySusuAmount: money(item.dailySusuAmount)
        };
      }),
      trend: trend.map((row) => {
        const item = row as Record<string, unknown>;
        return {
          date: String(item.date ?? "").slice(0, 10),
          deposits: money(item.deposits),
          withdrawals: money(item.withdrawals),
          dailySusu: money(item.dailySusu),
          transactionCount: countOf(item.transactionCount),
          net: money(item.net)
        };
      })
    };
  })().finally(() => {
    overviewAggregateInflight.delete(key);
  });

  overviewAggregateInflight.set(key, load);
  return load;
}

export async function getBranchPerformanceSummary(
  tenantId: string,
  context: RoleContext
): Promise<{
  totalTransactions: number;
  totalDeposits: number;
  totalWithdrawals: number;
  totalDailySusu: number;
}> {
  const aggregates = await loadOverviewAggregates(tenantId, context);
  if (aggregates) {
    return aggregates.summary;
  }

  const transactions = scopedTransactions(await listOverviewLedgerTransactions(tenantId), context);

  const summary = {
    totalTransactions: 0,
    totalDeposits: 0,
    totalWithdrawals: 0,
    totalDailySusu: 0
  };

  for (const transaction of transactions) {
    if (isSystemLedgerEntry(transaction) || isReversedCollection(transaction)) {
      continue;
    }
    const cash = customerCashAmount(transaction);
    summary.totalTransactions += 1;
    if (transaction.type === "deposit") {
      summary.totalDeposits += cash;
    } else if (transaction.type === "withdrawal") {
      summary.totalWithdrawals += cash;
    } else if (isActiveDailySusu(transaction)) {
      summary.totalDailySusu += cash;
    }
  }

  return summary;
}

export type AgentPerformanceRow = {
  fieldAgentId: string;
  totalCollections: number;
  dailySusuCount: number;
  depositCount: number;
  withdrawalCount: number;
  dailySusuAmount: number;
  depositAmount: number;
  withdrawalAmount: number;
};

export async function getAgentPerformance(
  tenantId: string,
  context: RoleContext
): Promise<AgentPerformanceRow[]> {
  const aggregates = await loadOverviewAggregates(tenantId, context);
  if (aggregates) {
    return aggregates.agents;
  }

  const transactions = scopedTransactions(await listOverviewLedgerTransactions(tenantId), context);
  const map = new Map<string, AgentPerformanceRow>();

  for (const transaction of transactions) {
    if (isSystemLedgerEntry(transaction) || isReversedCollection(transaction)) {
      continue;
    }
    const cash = customerCashAmount(transaction);
    const existing = map.get(transaction.fieldAgentId) ?? {
      fieldAgentId: transaction.fieldAgentId,
      totalCollections: 0,
      dailySusuCount: 0,
      depositCount: 0,
      withdrawalCount: 0,
      dailySusuAmount: 0,
      depositAmount: 0,
      withdrawalAmount: 0
    };

    if (isActiveDailySusu(transaction)) {
      existing.dailySusuCount += 1;
      existing.dailySusuAmount += cash;
      existing.totalCollections += cash;
    } else if (transaction.type === "deposit") {
      existing.depositCount += 1;
      existing.depositAmount += cash;
      existing.totalCollections += cash;
    } else if (transaction.type === "withdrawal") {
      existing.withdrawalCount += 1;
      existing.withdrawalAmount += cash;
    }

    map.set(transaction.fieldAgentId, existing);
  }

  return Array.from(map.values()).sort((a, b) => b.totalCollections - a.totalCollections);
}

export async function getBranchBreakdown(
  tenantId: string,
  context: RoleContext
): Promise<
  Array<{
    branchId: string;
    totalAmount: number;
    transactionCount: number;
    depositAmount: number;
    withdrawalAmount: number;
    dailySusuAmount: number;
  }>
> {
  const aggregates = await loadOverviewAggregates(tenantId, context);
  if (aggregates) {
    return aggregates.branches;
  }

  const transactions = scopedTransactions(await listOverviewLedgerTransactions(tenantId), context);
  const map = new Map<
    string,
    {
      branchId: string;
      totalAmount: number;
      transactionCount: number;
      depositAmount: number;
      withdrawalAmount: number;
      dailySusuAmount: number;
    }
  >();

  for (const transaction of transactions) {
    const bucket = map.get(transaction.transactionBranchId) ?? {
      branchId: transaction.transactionBranchId,
      totalAmount: 0,
      transactionCount: 0,
      depositAmount: 0,
      withdrawalAmount: 0,
      dailySusuAmount: 0
    };
    if (isSystemLedgerEntry(transaction) || isReversedCollection(transaction)) {
      continue;
    }
    const cash = customerCashAmount(transaction);
    bucket.transactionCount += 1;
    bucket.totalAmount += cash;
    if (transaction.type === "deposit") {
      bucket.depositAmount += cash;
    } else if (transaction.type === "withdrawal") {
      bucket.withdrawalAmount += cash;
    } else if (isActiveDailySusu(transaction)) {
      bucket.dailySusuAmount += cash;
    }
    map.set(transaction.transactionBranchId, bucket);
  }

  return Array.from(map.values()).sort((a, b) => b.totalAmount - a.totalAmount);
}

export type DailyTrendPoint = {
  date: string;
  deposits: number;
  withdrawals: number;
  dailySusu: number;
  transactionCount: number;
  net: number;
};

export async function getDailyTransactionTrend(
  tenantId: string,
  context: RoleContext,
  days = 14
): Promise<DailyTrendPoint[]> {
  const end = new Date();
  if (context.toDate && /^\d{4}-\d{2}-\d{2}$/.test(context.toDate)) {
    end.setTime(new Date(`${context.toDate}T23:59:59.999`).getTime());
  } else {
    end.setHours(23, 59, 59, 999);
  }
  const start = new Date(end);
  if (context.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(context.fromDate)) {
    start.setTime(new Date(`${context.fromDate}T00:00:00.000`).getTime());
  } else {
    start.setDate(start.getDate() - (days - 1));
    start.setHours(0, 0, 0, 0);
  }

  const dayCount = Math.max(
    1,
    Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1
  );

  const buckets = new Map<string, DailyTrendPoint>();
  for (let i = 0; i < dayCount; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const key = d.toISOString().slice(0, 10);
    buckets.set(key, {
      date: key,
      deposits: 0,
      withdrawals: 0,
      dailySusu: 0,
      transactionCount: 0,
      net: 0
    });
  }

  const rangeStart = start.toISOString().slice(0, 10);
  const rangeEnd = end.toISOString().slice(0, 10);
  const aggregates = await loadOverviewAggregates(tenantId, {
    ...context,
    fromDate: rangeStart,
    toDate: rangeEnd
  });
  if (aggregates) {
    for (const point of aggregates.trend) {
      const bucket = buckets.get(point.date);
      if (!bucket) {
        continue;
      }
      bucket.deposits = point.deposits;
      bucket.withdrawals = point.withdrawals;
      bucket.dailySusu = point.dailySusu;
      bucket.transactionCount = point.transactionCount;
      bucket.net = point.net;
    }
    return Array.from(buckets.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  const transactions = scopedTransactions(await listOverviewLedgerTransactions(tenantId), context);

  for (const tx of transactions) {
    const key = tx.createdAt.slice(0, 10);
    const bucket = buckets.get(key);
    if (!bucket) {
      continue;
    }
    if (isSystemLedgerEntry(tx) || isReversedCollection(tx)) {
      continue;
    }
    const cash = customerCashAmount(tx);
    bucket.transactionCount += 1;
    if (tx.type === "deposit") {
      bucket.deposits += cash;
    } else if (tx.type === "withdrawal") {
      bucket.withdrawals += cash;
    } else if (isActiveDailySusu(tx)) {
      bucket.dailySusu += cash;
    }
    bucket.net = bucket.deposits + bucket.dailySusu - bucket.withdrawals;
  }

  return Array.from(buckets.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export type CustomerAccountMix = {
  susu: number;
  savings: number;
  group: number;
  meba_daakye: number;
  pending: number;
  totalActive: number;
};

export async function getCustomerAccountMix(
  tenantId: string,
  context: RoleContext
): Promise<CustomerAccountMix> {
  const { listCustomers } = await import("./customerService.js");
  let customers = await listCustomers(tenantId, { light: true });
  if (context.scopeType !== "head_office" && context.branchId) {
    customers = customers.filter((c) => c.homeBranchId === context.branchId);
  }
  if (context.filterBranchId) {
    customers = customers.filter((c) => c.homeBranchId === context.filterBranchId);
  }

  const mix: CustomerAccountMix = {
    susu: 0,
    savings: 0,
    group: 0,
    meba_daakye: 0,
    pending: 0,
    totalActive: 0
  };

  for (const c of customers) {
    if (c.status === "pending_activation") {
      mix.pending += 1;
      continue;
    }
    if (c.status !== "active") {
      continue;
    }
    mix.totalActive += 1;
    const type = c.accountType ?? "susu";
    if (type === "savings") {
      mix.savings += 1;
    } else if (type === "group") {
      mix.group += 1;
    } else if (type === "meba_daakye") {
      mix.meba_daakye += 1;
    } else {
      mix.susu += 1;
    }
  }

  return mix;
}

export type AccountCreationSummary = {
  total: number;
  byBranch: Array<{ branchId: string; accountsCreated: number }>;
};

function inDateRange(iso: string, fromDate?: string, toDate?: string): boolean {
  const day = iso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return false;
  }
  if (fromDate && day < fromDate.slice(0, 10)) {
    return false;
  }
  if (toDate && day > toDate.slice(0, 10)) {
    return false;
  }
  return true;
}

export async function getAccountCreationSummary(
  tenantId: string,
  context: RoleContext
): Promise<AccountCreationSummary> {
  const rows = await listCustomerCreations(tenantId);
  const counts = new Map<string, number>();
  let total = 0;

  for (const row of rows) {
    if (!inDateRange(row.createdAt, context.fromDate, context.toDate)) {
      continue;
    }
    if (context.scopeType !== "head_office" && row.homeBranchId !== context.branchId) {
      continue;
    }
    if (context.filterBranchId && row.homeBranchId !== context.filterBranchId) {
      continue;
    }
    total += 1;
    counts.set(row.homeBranchId, (counts.get(row.homeBranchId) ?? 0) + 1);
  }

  return {
    total,
    byBranch: Array.from(counts.entries())
      .map(([branchId, accountsCreated]) => ({ branchId, accountsCreated }))
      .sort((a, b) => b.accountsCreated - a.accountsCreated)
  };
}
