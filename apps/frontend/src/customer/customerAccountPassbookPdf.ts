import type { CustomerAccountHome, CustomerAccountStatementLine, SusuCustomerPassbook } from "@bms/shared";
import { jsPDF } from "jspdf";
import { customerAccountTypeLabel, customerMoney } from "./customerAccountFormat";

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function downloadCustomerPortalPassbook(input: {
  home: CustomerAccountHome;
  susu?: SusuCustomerPassbook;
  statement: CustomerAccountStatementLine[];
  companyName?: string;
}): Promise<void> {
  const pdf = new jsPDF("p", "mm", "a4");
  const company = input.companyName || "Account";
  let y = 18;
  pdf.setFontSize(16);
  pdf.text(company, 14, y);
  y += 8;
  pdf.setFontSize(11);
  pdf.text(`${input.home.fullName} · ${input.home.accountNumber || "Account"}`, 14, y);
  y += 6;
  pdf.text(customerAccountTypeLabel(input.home.accountType), 14, y);
  y += 10;

  if (input.susu) {
    pdf.setFontSize(12);
    pdf.text(`Daily ${customerMoney(input.susu.dailyContributionAmount)}`, 14, y);
    y += 8;
    for (const card of [...input.susu.cards].sort((a, b) => a.cycleNumber - b.cycleNumber)) {
      if (y > 270) {
        pdf.addPage();
        y = 18;
      }
      pdf.setFontSize(11);
      pdf.text(
        `Card ${card.cycleNumber} · ${card.checkedBoxes}/${card.cycleDays || input.susu.cycleDays} boxes · ${card.status}`,
        14,
        y
      );
      y += 6;
      const marks = card.boxes.map((box) => (box.status === "checked" ? "X" : String(box.boxNumber))).join(" ");
      const lines = pdf.splitTextToSize(marks, 180);
      pdf.setFontSize(9);
      pdf.text(lines, 14, y);
      y += lines.length * 5 + 6;
    }
  } else {
    pdf.setFontSize(12);
    pdf.text("Savings lines", 14, y);
    y += 8;
    for (const line of input.statement.slice(0, 40)) {
      if (y > 280) {
        pdf.addPage();
        y = 18;
      }
      const label = line.entryType === "credit" ? "Deposit" : "Withdrawal";
      pdf.setFontSize(10);
      pdf.text(
        `${new Date(line.createdAt).toLocaleDateString()}  ${label}  ${customerMoney(line.amount)}`,
        14,
        y
      );
      y += 6;
    }
  }

  downloadBlob(pdf.output("blob"), `${(input.home.accountNumber || "passbook").replace(/\s+/g, "-")}-passbook.pdf`);
}

export async function downloadCustomerWithdrawalReceipt(input: {
  home: CustomerAccountHome;
  companyName?: string;
  amount: number;
  fulfillmentMode: "next_day_cash" | "momo";
  momoAccountName?: string;
  momoNumber?: string;
  paidAt?: string;
  requestedAt: string;
  branchName?: string;
}): Promise<void> {
  const pdf = new jsPDF("p", "mm", "a4");
  pdf.setFontSize(16);
  pdf.text(input.companyName || "Withdrawal receipt", 14, 20);
  pdf.setFontSize(12);
  pdf.text("Withdrawal receipt", 14, 30);
  const rows = [
    `Customer: ${input.home.fullName}`,
    `Account: ${input.home.accountNumber || "—"}`,
    `Amount: ${customerMoney(input.amount)}`,
    input.fulfillmentMode === "momo"
      ? `MoMo: ${input.momoAccountName || "—"} · ${input.momoNumber || "—"}`
      : `Cash pickup: ${input.branchName || "the branch"}`,
    `Requested: ${new Date(input.requestedAt).toLocaleString()}`,
    `Paid: ${input.paidAt ? new Date(input.paidAt).toLocaleString() : "—"}`,
    "Status: Paid"
  ];
  rows.forEach((line, index) => {
    pdf.text(line, 14, 42 + index * 8);
  });
  downloadBlob(pdf.output("blob"), `withdrawal-receipt-${input.requestedAt.slice(0, 10)}.pdf`);
}
