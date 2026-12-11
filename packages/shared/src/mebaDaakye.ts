import { z } from "zod";
import { normalizeGhanaCardNumber } from "./ghanaCard.js";
import { normalizeGhanaPhone } from "./sms.js";

export const MEBA_DAAKYE_ADULT_AGE = 18;
export const MEBA_EMERGENCY_WITHDRAWAL_TAG = "meba_emergency_withdrawal";

export const mebaContributionCadenceSchema = z.enum(["daily", "weekly", "monthly", "flexible"]);
export type MebaContributionCadence = z.infer<typeof mebaContributionCadenceSchema>;

export const MEBA_CONTRIBUTION_CADENCE_LABELS: Record<MebaContributionCadence, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  flexible: "Flexible"
};

export const mebaWithdrawalModeSchema = z.enum(["restricted", "savings_like"]);
export type MebaWithdrawalMode = z.infer<typeof mebaWithdrawalModeSchema>;

export const MEBA_WITHDRAWAL_MODE_LABELS: Record<MebaWithdrawalMode, string> = {
  restricted: "Locked until age 18 and/or maturity",
  savings_like: "Same as Normal Savings (locked minimum only)"
};

export const mebaGuardianSchema = z.object({
  fullName: z.string().trim().min(1, "Controller full name is required"),
  phone: z.string().trim().min(1, "Controller phone is required"),
  relationship: z.string().trim().min(1, "Relationship to the child is required"),
  ghanaCardNumber: z.string().trim().min(4, "Controller Ghana Card number is required"),
  location: z.string().trim().max(200).optional(),
  houseNumber: z.string().trim().max(80).optional(),
  controllerCustomerId: z.string().uuid().nullable().optional()
});

export type MebaGuardian = z.infer<typeof mebaGuardianSchema>;

export const mebaDaakyeDetailsSchema = z.object({
  contributionCadence: mebaContributionCadenceSchema,
  targetAmount: z.number().nonnegative().nullable().optional(),
  maturityDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  guardian: mebaGuardianSchema,
  withdrawalMode: mebaWithdrawalModeSchema.optional(),
  allowEarlyWithdrawalPercent: z.number().min(0).max(100).optional(),
  emergencyWithdrawalsEnabled: z.boolean().optional(),
  emergencyMaxPercent: z.number().min(0).max(100).optional(),
  policySnapshotAt: z.string().optional(),
  transitionedAt: z.string().nullable().optional(),
  transitionedByUserId: z.string().nullable().optional()
});

export type MebaDaakyeDetails = z.infer<typeof mebaDaakyeDetailsSchema>;

export const mebaDaakyePolicySchema = z.object({
  defaultCadence: mebaContributionCadenceSchema.default("daily"),
  withdrawalMode: mebaWithdrawalModeSchema.default("restricted"),
  allowEarlyWithdrawalPercent: z.number().min(0).max(100).default(0),
  emergencyWithdrawalsEnabled: z.boolean().default(true),
  emergencyMaxPercent: z.number().min(0).max(100).default(100),
  minMaturityYears: z.number().int().min(0).max(21).default(0),
  requireGuardianGhanaCard: z.boolean().default(true)
});

export type MebaDaakyePolicy = z.infer<typeof mebaDaakyePolicySchema>;

export const DEFAULT_MEBA_DAAKYE_POLICY: MebaDaakyePolicy = {
  defaultCadence: "daily",
  withdrawalMode: "restricted",
  allowEarlyWithdrawalPercent: 0,
  emergencyWithdrawalsEnabled: true,
  emergencyMaxPercent: 100,
  minMaturityYears: 0,
  requireGuardianGhanaCard: true
};

export const mebaDaakyeRegistrationSchema = z.object({
  contributionCadence: mebaContributionCadenceSchema,
  targetAmount: z.number().nonnegative().nullable().optional(),
  maturityDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  guardian: mebaGuardianSchema
});

export type MebaDaakyeRegistration = z.infer<typeof mebaDaakyeRegistrationSchema>;

export const mebaEmergencyWithdrawalSchema = z.object({
  amount: z.number().positive(),
  reason: z.string().trim().min(8, "Enter a clear emergency reason").max(500),
  transactionBranchId: z.string().min(1).optional()
});

export type MebaEmergencyWithdrawalInput = z.infer<typeof mebaEmergencyWithdrawalSchema>;

export const MEBA_CONTROLLER_NOTICE =
  "This account belongs to the child. The mother or relative is only the controller and must not treat the balance as their own savings.";

export function parseIsoDateOnly(value: string | null | undefined): Date | null {
  const raw = value?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return null;
  }
  const date = new Date(`${raw}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function ageInFullYears(dateOfBirth: string | null | undefined, asOf = new Date()): number | null {
  const born = parseIsoDateOnly(dateOfBirth);
  if (!born) {
    return null;
  }
  let age = asOf.getFullYear() - born.getFullYear();
  const month = asOf.getMonth() - born.getMonth();
  if (month < 0 || (month === 0 && asOf.getDate() < born.getDate())) {
    age -= 1;
  }
  return age;
}

export function isMebaDaakyeAccount(accountType?: string | null): boolean {
  return accountType === "meba_daakye";
}

/** Full Ghana mobile only: 0XXXXXXXXX or 233XXXXXXXXX. */
export function mebaControllerPhoneKey(raw?: string | null): string | null {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (
    !(digits.startsWith("0") && digits.length === 10) &&
    !(digits.startsWith("233") && digits.length === 12)
  ) {
    return null;
  }
  return normalizeGhanaPhone(raw ?? "");
}

/** Full Ghana Card only: GHA-XXXXXXXXX-X. */
export function mebaControllerCardKey(raw?: string | null): string | null {
  return normalizeGhanaCardNumber(raw ?? "");
}

export function isMebaMinor(dateOfBirth: string | null | undefined, asOf = new Date()): boolean {
  const age = ageInFullYears(dateOfBirth, asOf);
  return age == null ? true : age < MEBA_DAAKYE_ADULT_AGE;
}

export function mebaContributionPeriodLabel(cadence?: MebaContributionCadence | null): string {
  if (!cadence || cadence === "daily") return "/day";
  if (cadence === "weekly") return "/week";
  if (cadence === "monthly") return "/month";
  return "";
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function resolveMebaPolicyFromDetails(
  details?: MebaDaakyeDetails | null
): MebaDaakyePolicy {
  return {
    ...DEFAULT_MEBA_DAAKYE_POLICY,
    withdrawalMode: details?.withdrawalMode ?? DEFAULT_MEBA_DAAKYE_POLICY.withdrawalMode,
    allowEarlyWithdrawalPercent:
      details?.allowEarlyWithdrawalPercent ?? DEFAULT_MEBA_DAAKYE_POLICY.allowEarlyWithdrawalPercent,
    emergencyWithdrawalsEnabled:
      details?.emergencyWithdrawalsEnabled ?? DEFAULT_MEBA_DAAKYE_POLICY.emergencyWithdrawalsEnabled,
    emergencyMaxPercent: details?.emergencyMaxPercent ?? DEFAULT_MEBA_DAAKYE_POLICY.emergencyMaxPercent
  };
}

export function mebaWithdrawalUnlocked(
  details: MebaDaakyeDetails | null | undefined,
  dateOfBirth: string | null | undefined,
  asOf = new Date()
): boolean {
  if (!details) return false;
  if (details.transitionedAt) return true;
  const policy = resolveMebaPolicyFromDetails(details);
  if (policy.withdrawalMode === "savings_like") return true;
  if (isMebaMinor(dateOfBirth, asOf)) return false;
  const maturity = parseIsoDateOnly(details.maturityDate ?? null);
  if (maturity && asOf < maturity) return false;
  return true;
}

export function resolveMebaWithdrawalHold(
  customer: {
    accountType?: string | null;
    dateOfBirth?: string | null;
    mebaDaakye?: MebaDaakyeDetails | null;
  },
  ledgerBalance: number,
  asOf = new Date()
): number {
  if (!isMebaDaakyeAccount(customer.accountType) || !customer.mebaDaakye) {
    return 0;
  }
  if (mebaWithdrawalUnlocked(customer.mebaDaakye, customer.dateOfBirth, asOf)) {
    return 0;
  }
  const policy = resolveMebaPolicyFromDetails(customer.mebaDaakye);
  const earlyPct = Math.min(100, Math.max(0, policy.allowEarlyWithdrawalPercent));
  const allowed = round2((Math.max(0, ledgerBalance) * earlyPct) / 100);
  return round2(Math.max(0, ledgerBalance - allowed));
}

export function snapshotMebaDetailsFromRegistration(
  input: MebaDaakyeRegistration,
  policy: MebaDaakyePolicy
): MebaDaakyeDetails {
  return {
    contributionCadence: input.contributionCadence,
    targetAmount: input.targetAmount ?? null,
    maturityDate: input.maturityDate ?? null,
    guardian: input.guardian,
    withdrawalMode: policy.withdrawalMode,
    allowEarlyWithdrawalPercent: policy.allowEarlyWithdrawalPercent,
    emergencyWithdrawalsEnabled: policy.emergencyWithdrawalsEnabled,
    emergencyMaxPercent: policy.emergencyMaxPercent,
    policySnapshotAt: new Date().toISOString()
  };
}

export function validateMebaRegistration(
  dateOfBirth: string | undefined,
  meba: MebaDaakyeRegistration | undefined,
  policy: MebaDaakyePolicy
): string | null {
  if (!meba) {
    return "Enter the child's controller (mother or relative) and the Meba Daakye plan.";
  }
  const age = ageInFullYears(dateOfBirth);
  if (age == null) {
    return "Enter the child's date of birth.";
  }
  if (age >= MEBA_DAAKYE_ADULT_AGE) {
    return "Meba Daakye is for children under 18. Register an adult on Savings or Susu instead.";
  }
  if (policy.requireGuardianGhanaCard && !mebaControllerCardKey(meba.guardian.ghanaCardNumber)) {
    return "Enter the controller's full Ghana Card number (GHA-XXXXXXXXX-X).";
  }
  if (!mebaControllerPhoneKey(meba.guardian.phone)) {
    return "Enter the controller's full phone number (e.g. 0241234567).";
  }
  if (meba.maturityDate) {
    const maturity = parseIsoDateOnly(meba.maturityDate);
    if (!maturity) {
      return "Enter a valid maturity date.";
    }
    const min = new Date();
    min.setFullYear(min.getFullYear() + policy.minMaturityYears);
    min.setHours(0, 0, 0, 0);
    if (policy.minMaturityYears > 0 && maturity < min) {
      return `Maturity must be at least ${policy.minMaturityYears} year(s) from today.`;
    }
  }
  return null;
}
