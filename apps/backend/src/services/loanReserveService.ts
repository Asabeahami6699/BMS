import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { isMissingSupabaseResource } from "../lib/supabaseSchema.js";
import { isSusuLoanBridgeActive } from "./susuLoanBridgeService.js";

export type LoanInstallmentReserve = {
  loanId: string;
  installmentNumber: number;
  dueDate: string;
  amountReserved: number;
};

/**
 * Next unpaid installment remaining for each disbursed loan belonging to the customer.
 * Only applies when Susu↔Loans bridge is enabled (Susu + Loans subscribed).
 */
export async function listCustomerLoanInstallmentReserves(
  tenantId: string,
  customerId: string
): Promise<LoanInstallmentReserve[]> {
  if (!(await isSusuLoanBridgeActive(tenantId))) {
    return [];
  }

  const supabase = getSupabaseAdminClient();
  const loanIds: string[] = [];

  if (supabase) {
    const { data, error } = await supabase
      .from("loan_applications")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("customer_id", customerId)
      .eq("status", "disbursed");
    if (error) {
      if (isMissingSupabaseResource(error.message)) {
        return [];
      }
      throw new Error(`Failed to load loans for reserve: ${error.message}`);
    }
    for (const row of data ?? []) {
      loanIds.push(String(row.id));
    }
  } else {
    const { listLoanApplications } = await import("./loanService.js");
    const apps = await listLoanApplications(tenantId);
    for (const app of apps) {
      if (app.customerId === customerId && app.status === "disbursed") {
        loanIds.push(app.id);
      }
    }
  }

  const reserves: LoanInstallmentReserve[] = [];
  for (const loanId of loanIds) {
    const next = await getNextUnpaidInstallment(tenantId, loanId);
    if (next && next.amountReserved > 0) {
      reserves.push({ loanId, ...next });
    }
  }
  return reserves;
}

export async function getCustomerLoanInstallmentReserve(
  tenantId: string,
  customerId: string
): Promise<number> {
  const reserves = await listCustomerLoanInstallmentReserves(tenantId, customerId);
  return Math.round(reserves.reduce((sum, r) => sum + r.amountReserved, 0) * 100) / 100;
}

/**
 * Batched version of `getCustomerLoanInstallmentReserve` for customer list enrichment.
 * Checks Susu↔Loans bridge once and fetches disbursed loans + unpaid schedules in at most
 * 2 queries instead of O(N) per-customer round trips.
 */
export async function getLoanInstallmentReservesByCustomer(
  tenantId: string,
  customerIds: string[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const uniqueIds = [...new Set(customerIds.filter(Boolean))];
  if (uniqueIds.length === 0) {
    return result;
  }

  if (!(await isSusuLoanBridgeActive(tenantId))) {
    return result;
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    for (const id of uniqueIds) {
      const amount = await getCustomerLoanInstallmentReserve(tenantId, id);
      if (amount > 0) {
        result.set(id, amount);
      }
    }
    return result;
  }

  const { data: loanRows, error: loanError } = await supabase
    .from("loan_applications")
    .select("id, customer_id")
    .eq("tenant_id", tenantId)
    .eq("status", "disbursed")
    .in("customer_id", uniqueIds);

  if (loanError) {
    if (isMissingSupabaseResource(loanError.message)) {
      return result;
    }
    throw new Error(`Failed to load loans for reserves: ${loanError.message}`);
  }

  const loanToCustomer = new Map<string, string>();
  const loanIds: string[] = [];
  for (const row of loanRows ?? []) {
    const loanId = String(row.id);
    const custId = String(row.customer_id);
    loanIds.push(loanId);
    loanToCustomer.set(loanId, custId);
  }
  if (loanIds.length === 0) {
    return result;
  }

  const { data: schedRows, error: schedError } = await supabase
    .from("loan_repayment_schedule")
    .select("loan_id, installment_number, amount_due, amount_paid, status")
    .eq("tenant_id", tenantId)
    .in("loan_id", loanIds)
    .neq("status", "paid")
    .order("installment_number", { ascending: true });

  if (schedError) {
    if (isMissingSupabaseResource(schedError.message)) {
      return result;
    }
    throw new Error(`Failed to load loan schedules for reserves: ${schedError.message}`);
  }

  // First unpaid installment (lowest installment_number) per loan
  const seenLoan = new Set<string>();
  for (const row of schedRows ?? []) {
    const loanId = String(row.loan_id);
    if (seenLoan.has(loanId)) {
      continue;
    }
    seenLoan.add(loanId);
    const amountDue = Number(row.amount_due ?? 0);
    const amountPaid = Number(row.amount_paid ?? 0);
    const reserved = Math.max(0, Math.round((amountDue - amountPaid) * 100) / 100);
    if (reserved <= 0) {
      continue;
    }
    const custId = loanToCustomer.get(loanId);
    if (custId) {
      result.set(custId, Math.round(((result.get(custId) ?? 0) + reserved) * 100) / 100);
    }
  }

  return result;
}

async function getNextUnpaidInstallment(
  tenantId: string,
  loanId: string
): Promise<{ installmentNumber: number; dueDate: string; amountReserved: number } | null> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("loan_repayment_schedule")
      .select("installment_number, due_date, amount_due, amount_paid, status")
      .eq("tenant_id", tenantId)
      .eq("loan_id", loanId)
      .neq("status", "paid")
      .order("installment_number", { ascending: true })
      .limit(1);
    if (error) {
      if (isMissingSupabaseResource(error.message)) {
        return null;
      }
      throw new Error(`Failed to load loan schedule: ${error.message}`);
    }
    const row = data?.[0];
    if (!row) {
      return null;
    }
    const amountDue = Number(row.amount_due ?? 0);
    const amountPaid = Number(row.amount_paid ?? 0);
    const amountReserved = Math.max(0, Math.round((amountDue - amountPaid) * 100) / 100);
    if (amountReserved <= 0) {
      return null;
    }
    return {
      installmentNumber: Number(row.installment_number),
      dueDate: String(row.due_date),
      amountReserved
    };
  }

  const { getLoanDetail } = await import("./loanService.js");
  try {
    const detail = await getLoanDetail(tenantId, loanId);
    const next = [...detail.schedule]
      .filter((s) => s.status !== "paid")
      .sort((a, b) => a.installmentNumber - b.installmentNumber)[0];
    if (!next) {
      return null;
    }
    const amountReserved = Math.max(
      0,
      Math.round((next.amountDue - next.amountPaid) * 100) / 100
    );
    if (amountReserved <= 0) {
      return null;
    }
    return {
      installmentNumber: next.installmentNumber,
      dueDate: next.dueDate,
      amountReserved
    };
  } catch {
    return null;
  }
}
