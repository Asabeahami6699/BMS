import type { Customer } from "../api";
import { lookupPartnerBankAccount, searchCustomers } from "../api";

export function isSusuCustomer(customer: Customer): boolean {
  return customer.accountType === "susu";
}

function matchByAccountNumber(customers: Customer[], accountNumber: string): Customer | undefined {
  const normalized = accountNumber.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return customers.find((customer) => customer.accountNumber?.toLowerCase() === normalized);
}

export type ResolvedDepositAccount = {
  customer?: Customer;
  partnerAccountNumber?: string;
  partnerAccountName?: string;
  partnerBankLabel?: string;
  partnerBankProductId?: string | null;
  partnerGhanaCardNumber?: string;
};

export async function resolveDepositCustomerByAccountNumber(
  accountNumber: string,
  localCustomers: Customer[],
  options?: { partnerBankOnly?: boolean }
): Promise<ResolvedDepositAccount | null> {
  const trimmed = accountNumber.trim();
  if (!trimmed) {
    return null;
  }

  if (!options?.partnerBankOnly) {
    const localMatch = matchByAccountNumber(localCustomers, trimmed);
    if (localMatch) {
      return { customer: localMatch };
    }

    try {
      const searchResults = await searchCustomers(trimmed);
      const exact = matchByAccountNumber(searchResults, trimmed);
      if (exact) {
        return { customer: exact };
      }
    } catch {
      /* fall through to partner lookup */
    }
  }

  try {
    const partnerAccount = await lookupPartnerBankAccount(trimmed);
    if (!partnerAccount) {
      return null;
    }
    const partnerGhanaCardNumber =
      typeof partnerAccount.workflowData?.ghana_card_number === "string" &&
      partnerAccount.workflowData.ghana_card_number.trim()
        ? partnerAccount.workflowData.ghana_card_number.trim()
        : undefined;
    const partnerAccountName =
      partnerAccount.accountName?.trim() || partnerAccount.customerName?.trim() || undefined;
    const customerId = partnerAccount.customerId;
    if (!customerId) {
      return {
        partnerAccountNumber: partnerAccount.accountNumber,
        partnerAccountName,
        partnerBankLabel: partnerAccount.bankLabel,
        partnerBankProductId: partnerAccount.bankProductId ?? null,
        partnerGhanaCardNumber
      };
    }

    const linked = localCustomers.find((customer) => customer.id === customerId);
    if (linked) {
      return {
        customer: linked,
        partnerAccountNumber: partnerAccount.accountNumber,
        partnerAccountName: partnerAccountName ?? linked.fullName,
        partnerBankLabel: partnerAccount.bankLabel,
        partnerBankProductId: partnerAccount.bankProductId ?? null,
        partnerGhanaCardNumber
      };
    }

    const searchResults = await searchCustomers(customerId);
    const fromSearch = searchResults.find((customer) => customer.id === customerId);
    if (fromSearch) {
      return {
        customer: fromSearch,
        partnerAccountNumber: partnerAccount.accountNumber,
        partnerAccountName: partnerAccountName ?? fromSearch.fullName,
        partnerBankLabel: partnerAccount.bankLabel,
        partnerBankProductId: partnerAccount.bankProductId ?? null,
        partnerGhanaCardNumber
      };
    }

    return {
      customer: {
        id: customerId,
        fullName: partnerAccountName || "Account holder",
        phone: "",
        homeBranchId: partnerAccount.branchId ?? "",
        dailyContributionAmount: 0,
        status: "active",
        accountNumber: partnerAccount.accountNumber
      },
      partnerAccountNumber: partnerAccount.accountNumber,
      partnerAccountName,
      partnerBankLabel: partnerAccount.bankLabel,
      partnerBankProductId: partnerAccount.bankProductId ?? null,
      partnerGhanaCardNumber
    };
  } catch {
    return null;
  }
}
