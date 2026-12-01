import { formatAccountAmount } from "@bms/shared";
import type { Customer } from "../app/api";

function escapeCsvCell(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function csvRow(cells: Array<string | number>): string {
  return cells.map(escapeCsvCell).join(",");
}

function downloadCsvFile(filename: string, content: string): void {
  const blob = new Blob(["\uFEFF" + content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export type CustomersCsvOptions = {
  getMobilizerLabel: (customer: Customer) => string;
  getBranchLabel: (branchId: string) => string;
  getStatusLabel?: (status: Customer["status"]) => string;
  filenameSuffix?: string;
};

export function buildCustomersCsv(
  customers: Customer[],
  options: CustomersCsvOptions
): string {
  const rows: string[] = [];
  rows.push(
    csvRow([
      "Full Name",
      "Phone",
      "Account Number",
      "Account Type",
      "Mobilizer",
      "Branch",
      "Location",
      "House Number",
      "ID Card Number",
      "Daily Contribution (GHS)",
      "Account Balance (GHS)",
      "Withdrawable Balance (GHS)",
      "Status"
    ])
  );

  for (const customer of customers) {
    const mobilizer = options.getMobilizerLabel(customer);
    const branch = options.getBranchLabel(customer.homeBranchId);
    const status = options.getStatusLabel
      ? options.getStatusLabel(customer.status)
      : customer.status;
    rows.push(
      csvRow([
        customer.fullName,
        customer.phone ?? "",
        customer.accountNumber ?? "",
        customer.accountType ? customer.accountType.replace(/_/g, " ") : "",
        mobilizer === "—" ? "" : mobilizer,
        branch === "—" ? "" : branch,
        customer.location ?? "",
        customer.houseNumber ?? "",
        customer.idCardNumber ?? "",
        formatAccountAmount(customer.dailyContributionAmount),
        customer.accountBalance != null ? formatAccountAmount(customer.accountBalance) : "",
        customer.withdrawableBalance != null
          ? formatAccountAmount(customer.withdrawableBalance)
          : "",
        status
      ])
    );
  }

  return rows.join("\r\n");
}

export function downloadCustomersCsv(
  customers: Customer[],
  options: CustomersCsvOptions
): void {
  const date = new Date().toISOString().slice(0, 10);
  const safeSuffix = options.filenameSuffix
    ? `-${options.filenameSuffix.replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48)}`
    : "";
  const filename = `customers${safeSuffix}-${date}.csv`;
  downloadCsvFile(filename, buildCustomersCsv(customers, options));
}
