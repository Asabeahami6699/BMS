import { z } from "zod";
import { formatAccountAmount } from "./money.js";

export const smsEventTypeSchema = z.enum([
  "deposit",
  "withdrawal",
  "daily_susu",
  "account_opened",
  "owner_alert",
  "home_susu_invite",
  "home_susu_contribution",
  "home_susu_payout",
  "home_susu_cycle",
  "broadcast",
  "test"
]);
export type SmsEventType = z.infer<typeof smsEventTypeSchema>;

/** Maximum monthly SMS service charge an admin may set (GHS). */
export const MAX_SMS_MONTHLY_CHARGE_GHS = 5;

export const tenantSmsSettingsSchema = z.object({
  tenantId: z.string().min(1),
  enabled: z.boolean(),
  notifyDeposit: z.boolean(),
  notifyWithdrawal: z.boolean(),
  notifyDailySusu: z.boolean(),
  notifyHomeSusu: z.boolean().default(true),
  /** Debit active customers this amount once per calendar month. */
  smsChargesEnabled: z.boolean().default(false),
  smsChargeAmountGhs: z
    .number()
    .min(0, "SMS charge cannot be negative")
    .max(MAX_SMS_MONTHLY_CHARGE_GHS, `SMS charge cannot exceed GHS ${MAX_SMS_MONTHLY_CHARGE_GHS}`)
    .default(0),
  senderId: z.string().max(11).optional(),
  updatedAt: z.string().optional(),
  updatedBy: z.string().optional()
});

export type TenantSmsSettings = z.infer<typeof tenantSmsSettingsSchema>;

export const updateTenantSmsSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    notifyDeposit: z.boolean().optional(),
    notifyWithdrawal: z.boolean().optional(),
    notifyDailySusu: z.boolean().optional(),
    notifyHomeSusu: z.boolean().optional(),
    smsChargesEnabled: z.boolean().optional(),
    smsChargeAmountGhs: z
      .number()
      .min(0, "SMS charge cannot be negative")
      .max(MAX_SMS_MONTHLY_CHARGE_GHS, `SMS charge cannot exceed GHS ${MAX_SMS_MONTHLY_CHARGE_GHS}`)
      .optional(),
    senderId: z.string().max(11).optional().nullable()
  })
  .superRefine((value, ctx) => {
    if (value.smsChargesEnabled === true) {
      const amount = value.smsChargeAmountGhs;
      if (amount == null || !(amount > 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["smsChargeAmountGhs"],
          message: "Enter an SMS charge greater than zero when charges are enabled"
        });
      }
    }
  });

export type UpdateTenantSmsSettingsInput = z.infer<typeof updateTenantSmsSettingsSchema>;

export const sendTestSmsSchema = z.object({
  phone: z.string().min(9).max(20),
  message: z.string().max(320).optional()
});

export type SendTestSmsInput = z.infer<typeof sendTestSmsSchema>;

export const smsOutboxStatusSchema = z.enum(["pending", "sent", "failed"]);
export type SmsOutboxStatus = z.infer<typeof smsOutboxStatusSchema>;

export function defaultTenantSmsSettings(tenantId: string): TenantSmsSettings {
  return {
    tenantId,
    enabled: true,
    notifyDeposit: true,
    notifyWithdrawal: true,
    notifyDailySusu: true,
    notifyHomeSusu: true,
    smsChargesEnabled: false,
    smsChargeAmountGhs: 0
  };
}

/** Ghana mobile: 0XXXXXXXXX → 233XXXXXXXXX */
export function normalizeGhanaPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits) {
    return null;
  }
  if (digits.startsWith("233") && digits.length === 12) {
    return digits;
  }
  if (digits.startsWith("0") && digits.length === 10) {
    return `233${digits.slice(1)}`;
  }
  // 9-digit local mobile without leading 0 (never convert a truncated 0XXXXXXXX typo!)
  if (digits.length === 9 && !digits.startsWith("0")) {
    return `233${digits}`;
  }
  return null;
}

/**
 * Validates customer phone numbers during account registration / editing so
 * truncated numbers never fail SMS delivery with "No valid number in recipients!".
 * Returns an actionable error string, or null when valid.
 */
export function validateCustomerPhoneNumber(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "Phone number is required.";
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 10) {
    return `Phone number must be at least 10 digits (currently ${digits.length} digit${digits.length === 1 ? "" : "s"}). Enter a valid number like 0241234567 so SMS alerts can be delivered.`;
  }
  if (digits.startsWith("0") && digits.length !== 10) {
    return `Phone number starting with 0 must be exactly 10 digits (currently ${digits.length} digits), e.g. 0241234567.`;
  }
  if (digits.startsWith("233") && digits.length !== 12) {
    return `Phone number starting with 233 must be 12 digits (currently ${digits.length} digits), e.g. +233241234567.`;
  }
  if (digits.length > 15) {
    return "Phone number is too long (maximum 15 digits).";
  }
  return null;
}

/** Mask for outbound SMS, e.g. 130*****2577 (first 3 + stars + last 4). */
export function maskAccountNumber(accountNumber?: string): string {
  const digits = (accountNumber ?? "").replace(/\s+/g, "");
  if (!digits) {
    return "****";
  }
  if (digits.length <= 7) {
    return `${digits.slice(0, 1)}${"*".repeat(Math.max(digits.length - 2, 2))}${digits.slice(-1)}`;
  }
  const head = digits.slice(0, 3);
  const tail = digits.slice(-4);
  const stars = "*".repeat(Math.max(digits.length - 7, 2));
  return `${head}${stars}${tail}`;
}

export function formatSmsAmount(amount: number): string {
  return formatAccountAmount(amount);
}

/** Instant owner SMS when an Owner Drawing is recorded against branch vault capital. */
export function buildOwnerDrawingAlertMessage(input: {
  brand: string;
  branchName: string;
  businessDate: string;
  amount: number;
  actorName: string;
  source?: string | null;
  reference?: string | null;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatSmsAmount(input.amount);
  const refPart = input.reference?.trim() ? ` Ref: ${input.reference.trim().slice(0, 40)}.` : "";
  const srcPart = input.source?.trim() ? ` (${input.source.trim().slice(0, 40)})` : "";
  return `${brand} OWNER DRAWING ALERT: GHS ${amt} withdrawn from ${input.branchName} vault on ${input.businessDate} by ${input.actorName}${srcPart}.${refPart}`;
}

/** Instant owner SMS when a Business Capital entry (injection or owner drawing) is voided. */
export function buildOwnerCapitalVoidAlertMessage(input: {
  brand: string;
  branchName: string;
  businessDate: string;
  entryType: "injection" | "drawing" | "income_allocation";
  amount: number;
  actorName: string;
  reason: string;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatSmsAmount(input.amount);
  const kind =
    input.entryType === "drawing"
      ? "Owner drawing"
      : input.entryType === "income_allocation"
        ? "Commission allocation"
        : "Capital added";
  return `${brand} CAPITAL VOID ALERT: ${kind} of GHS ${amt} (${input.branchName}, ${input.businessDate}) was VOIDED by ${input.actorName}. Reason: ${input.reason.trim().slice(0, 80)}.`;
}

/** Instant owner SMS right after End-of-Day Closing Balance / Vault total is saved. */
export function buildOwnerEodVaultSavedAlertMessage(input: {
  brand: string;
  branchName: string;
  businessDate: string;
  expectedClosingVault: number;
  closingVaultCounted: number | null;
  vaultCountVariance: number | null;
  actorName: string;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const expected = formatSmsAmount(input.expectedClosingVault);
  if (input.closingVaultCounted == null) {
    return `${brand} EOD VAULT SAVED (${input.branchName}, ${input.businessDate}): Expected Vault GHS ${expected}. Counted not entered. Saved by ${input.actorName}.`;
  }
  const counted = formatSmsAmount(input.closingVaultCounted);
  const diff = input.vaultCountVariance ?? Math.round((input.closingVaultCounted - input.expectedClosingVault) * 100) / 100;
  const diffLabel =
    Math.abs(diff) < 0.005
      ? "Balanced (GHS 0.00)"
      : diff > 0
        ? `Surplus +GHS ${formatSmsAmount(diff)}`
        : `SHORTAGE -GHS ${formatSmsAmount(Math.abs(diff))}`;
  return `${brand} EOD VAULT SAVED (${input.branchName}, ${input.businessDate}): Expected GHS ${expected} | Counted GHS ${counted} | ${diffLabel}. Saved by ${input.actorName}.`;
}

/** Instant owner SMS when Institutional Commission Income is transferred to Business Capital. */
export function buildOwnerCommissionTransferAlertMessage(input: {
  brand: string;
  branchName: string;
  businessDate: string;
  amount: number;
  remainingIncomeBalance: number;
  actorName: string;
  reference?: string | null;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatSmsAmount(input.amount);
  const rem = formatSmsAmount(input.remainingIncomeBalance);
  const refPart = input.reference?.trim() ? ` Ref: ${input.reference.trim().slice(0, 40)}.` : "";
  return `${brand} COMMISSION TRANSFER: GHS ${amt} moved from Institutional Income to Business Capital (${input.branchName}, ${input.businessDate}) by ${input.actorName}. Remaining income: GHS ${rem}.${refPart}`;
}

/** Instant owner SMS when a Commission-to-Capital Transfer is reversed. */
export function buildOwnerCommissionTransferReversedAlertMessage(input: {
  brand: string;
  branchName: string;
  businessDate: string;
  amount: number;
  actorName: string;
  reason: string;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatSmsAmount(input.amount);
  return `${brand} COMMISSION TRANSFER REVERSED: GHS ${amt} (${input.branchName}, ${input.businessDate}) reversed back to Institutional Income by ${input.actorName}. Reason: ${input.reason.trim().slice(0, 80)}.`;
}
