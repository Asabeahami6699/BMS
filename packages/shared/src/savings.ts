/** Fallback when a company has not saved its own savings opening amount. */
export const SAVINGS_INITIAL_DEPOSIT_GHS = 20;

/** Savings and Meba Daakye share the opening charge and locked minimum. */
export function accountUsesOpeningCharge(accountType: string | null | undefined): boolean {
  return accountType === "savings" || accountType === "meba_daakye";
}

/** Ledger note written when the opening deposit is credited on approval. */
export function isOpeningChargeInitialDepositNote(notes: string | null | undefined): boolean {
  const lower = (notes ?? "").trim().toLowerCase();
  return (
    lower.startsWith("savings initial deposit") || lower.startsWith("meba daakye initial deposit")
  );
}

/** Opening-deposit credits that never sit in a cashier drawer. */
export function isOpeningChargeNonDrawerNote(notes: string | null | undefined): boolean {
  const lower = (notes ?? "").trim().toLowerCase();
  return (
    isOpeningChargeInitialDepositNote(lower) ||
    lower.startsWith("balance of savings initial deposit") ||
    lower.startsWith("balance of meba daakye initial deposit")
  );
}
