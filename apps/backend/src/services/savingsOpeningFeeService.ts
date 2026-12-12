import { accountUsesOpeningCharge, formatAccountAmount } from "@bms/shared";
import type { Customer } from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { getCustomerById } from "./customerService.js";

export type OpeningFeeDeduction = {
  feeRetained: number;
  creditAmount: number;
  feeRemaining: number;
  feeSettled: boolean;
};

export function computeOpeningFeeDeduction(
  customer: Customer,
  collectionAmount: number,
  openingFeeGhs: number
): OpeningFeeDeduction | null {
  if (!accountUsesOpeningCharge(customer.accountType) || customer.savingsOpeningFeeCollected) {
    return null;
  }

  // Existing Meba Daakye accounts were opened before this charge. Only accounts
  // registered with a lock target (including deduct-later) take it from deposits.
  if (
    customer.accountType === "meba_daakye" &&
    !(customer.savingsLockTargetAmount && customer.savingsLockTargetAmount > 0) &&
    !customer.initialDepositCreditedAt &&
    customer.savingsLockTiming == null
  ) {
    return null;
  }

  // Accounts using the initial-deposit + locked_balance hold model (including deferred
  // `withdrawal` timing) must never withhold opening fees from later deposits.
  if (customer.initialDepositCreditedAt || customer.savingsLockTiming != null) {
    return null;
  }

  // Locked opening deposit already secured the fee on approval — do not also
  // withhold from later deposits (that would double-count institutional income).
  const locked = customer.lockedBalance ?? 0;
  if (locked > 0) {
    return null;
  }

  const recovered = customer.savingsOpeningFeeRecovered ?? 0;
  const target = openingFeeGhs;
  const remaining = Math.max(0, target - recovered);
  if (remaining <= 0) {
    return null;
  }

  const feeRetained = Math.min(collectionAmount, remaining);
  const creditAmount = Math.max(0, collectionAmount - feeRetained);
  const feeRemaining = remaining - feeRetained;

  return {
    feeRetained,
    creditAmount,
    feeRemaining,
    feeSettled: feeRemaining <= 0
  };
}

export async function recordOpeningFeeRecovery(
  tenantId: string,
  customerId: string,
  feeRetained: number,
  feeSettled: boolean
): Promise<void> {
  const customer = await getCustomerById(tenantId, customerId);
  if (!customer) {
    return;
  }

  const recovered = (customer.savingsOpeningFeeRecovered ?? 0) + feeRetained;
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({
        savings_opening_fee_recovered: recovered,
        ...(feeSettled ? { savings_opening_fee_collected: true } : {})
      })
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error) {
      throw new Error(`Failed to record opening fee recovery: ${error.message}`);
    }
    return;
  }

  customer.savingsOpeningFeeRecovered = recovered;
  if (feeSettled) {
    customer.savingsOpeningFeeCollected = true;
  }
}

export function openingFeeNote(deduction: OpeningFeeDeduction): string {
  return `Opening fee GHS ${formatAccountAmount(deduction.feeRetained)} retained from collection${
    deduction.feeRemaining > 0
      ? ` (GHS ${formatAccountAmount(deduction.feeRemaining)} still to recover from deposits)`
      : ""
  }`;
}
