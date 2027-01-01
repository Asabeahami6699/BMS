import { customerAccountActivityLabel, formatAccountAmount } from "@bms/shared";

export function customerMoney(amount: number | null | undefined, hidden = false): string {
  if (hidden || amount == null) {
    return "GHS ••••••";
  }
  return `GHS ${formatAccountAmount(amount)}`;
}

export function customerWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
}

export function customerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) ?? "CU").toUpperCase();
}

export function customerAccountTypeLabel(accountType?: string): string {
  if (accountType === "meba_daakye") return "Meba Daakye";
  if (accountType === "savings") return "Savings";
  if (accountType === "group") return "Group";
  return "Susu";
}

export function customerActivityLabel(
  reason: string | undefined,
  entryType: "credit" | "debit"
): string {
  return customerAccountActivityLabel(reason, entryType);
}
