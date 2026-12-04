import { formatAccountAmount } from "@bms/shared";

export type ShareOutcome = "shared" | "whatsapp" | "copied" | "cancelled";

function normalizeGhanaWhatsAppPhone(phone?: string): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("0")) {
    return `233${digits.slice(1)}`;
  }
  if (digits.length === 12 && digits.startsWith("233")) {
    return digits;
  }
  return null;
}

export function buildCollectionReceiptText(input: {
  companyName?: string;
  customerName: string;
  accountNumber?: string;
  amount: number;
  paymentCount?: number;
  recordedAt: string;
  agentName?: string;
  batchStatus?: "draft" | "pending_approval" | "posted" | "rejected";
}): string {
  const when = new Date(input.recordedAt);
  const dateStr = Number.isNaN(when.getTime())
    ? new Date().toLocaleString()
    : when.toLocaleString(undefined, {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
  const statusLine =
    input.batchStatus === "posted"
      ? "Status: Posted to account"
      : "Status: Recorded by field agent (pending end-of-day posting)";
  const lines = [
    `*${(input.companyName?.trim() || "SUSU COLLECTION RECEIPT").toUpperCase()}*`,
    "Daily Collection Receipt",
    "------------------------------",
    `Customer: ${input.customerName}`,
    ...(input.accountNumber ? [`Account #: ${input.accountNumber}`] : []),
    `Amount: GHS ${formatAccountAmount(input.amount)}${
      (input.paymentCount ?? 1) > 1 ? ` (${input.paymentCount} payments)` : ""
    }`,
    `Date/Time: ${dateStr}`,
    ...(input.agentName ? [`Field Agent: ${input.agentName}`] : []),
    statusLine,
    "------------------------------",
    "Thank you for saving with us."
  ];
  return lines.join("\n");
}

export function buildPassbookSummaryText(input: {
  companyName?: string;
  customerName: string;
  accountNumber?: string;
  cycleNumber: number;
  checkedBoxes: number;
  cycleDays: number;
  dailyPlan: number;
  grossContributions: number;
  bbfRemaining?: number;
  status: string;
}): string {
  const lines = [
    `*${(input.companyName?.trim() || "SUSU PASSBOOK SUMMARY").toUpperCase()}*`,
    `Susu Passbook — Page #${input.cycleNumber}`,
    "------------------------------",
    `Customer: ${input.customerName}`,
    ...(input.accountNumber ? [`Account #: ${input.accountNumber}`] : []),
    `Boxes Checked: ${input.checkedBoxes} / ${input.cycleDays}`,
    `Daily Plan: GHS ${formatAccountAmount(input.dailyPlan)} / box`,
    `Total Contributed (Page #${input.cycleNumber}): GHS ${formatAccountAmount(input.grossContributions)}`,
    ...((input.bbfRemaining ?? 0) > 0.005
      ? [`Balance Brought Forward: GHS ${formatAccountAmount(input.bbfRemaining ?? 0)}`]
      : []),
    `Cycle Status: ${input.status.replace(/_/g, " ")}`,
    "------------------------------",
    `Generated: ${new Date().toLocaleDateString()}`
  ];
  return lines.join("\n");
}

/**
 * Shares plain-text receipt / passbook summary via:
 * 1. Native Web Share API (mobile share sheet — WhatsApp, SMS, etc.)
 * 2. WhatsApp web/app deep link (when `preferWhatsApp` or valid phone is provided and native share isn't available)
 * 3. Clipboard copy fallback
 */
export async function shareCustomerText(input: {
  title: string;
  text: string;
  phone?: string;
}): Promise<ShareOutcome> {
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title: input.title, text: input.text });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return "cancelled";
      }
    }
  }

  const waPhone = normalizeGhanaWhatsAppPhone(input.phone);
  if (waPhone && typeof window !== "undefined") {
    const url = `https://wa.me/${waPhone}?text=${encodeURIComponent(input.text)}`;
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (opened) {
      return "whatsapp";
    }
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(input.text);
    return "copied";
  }

  // Last-resort textarea copy fallback
  if (typeof document !== "undefined") {
    const area = document.createElement("textarea");
    area.value = input.text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.focus();
    area.select();
    document.execCommand("copy");
    document.body.removeChild(area);
    return "copied";
  }

  throw new Error("Sharing is not supported on this device");
}
