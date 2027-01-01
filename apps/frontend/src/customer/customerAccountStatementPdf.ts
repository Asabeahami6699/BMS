import type { CustomerAccountHome, CustomerAccountStatementLine } from "@bms/shared";
import type { Customer, LedgerEntry } from "../app/api";
import { downloadCustomerAccountStatement } from "../app/customerAccountStatement";

export async function downloadCustomerPortalStatement(input: {
  home: CustomerAccountHome;
  statement: CustomerAccountStatementLine[];
  companyName?: string;
  logoUrl?: string;
  fromDate?: string;
  toDate?: string;
}): Promise<void> {
  if (!input.home.amountsVisible) {
    throw new Error("Enter your PIN to download the statement.");
  }
  const customer: Customer = {
    id: input.home.id,
    fullName: input.home.fullName,
    phone: input.home.phone,
    accountNumber: input.home.accountNumber,
    accountType: (input.home.accountType as Customer["accountType"]) ?? "susu",
    homeBranchId: "",
    dailyContributionAmount: input.home.dailyContributionAmount ?? 0,
    accountBalance: input.home.accountBalance ?? undefined,
    withdrawableBalance: input.home.withdrawableBalance ?? undefined,
    status: input.home.status === "dormant" ? "dormant" : "active"
  };
  const ledger: LedgerEntry[] = input.statement
    .filter((line) => line.amount != null && line.balanceAfter != null)
    .map((line) => ({
      id: line.id,
      transactionId: line.id,
      entryType: line.entryType,
      amount: line.amount ?? 0,
      balanceAfter: line.balanceAfter ?? 0,
      transactionBranchId: "",
      createdAt: line.createdAt,
      reason: line.reason,
      reversalStatus: line.reversalStatus
    }));
  await downloadCustomerAccountStatement({
    customer,
    ledger,
    companyName: input.companyName,
    logoUrl: input.logoUrl,
    fromDate: input.fromDate,
    toDate: input.toDate
  });
}
