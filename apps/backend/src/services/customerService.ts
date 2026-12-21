import {
  assignCustomerFieldAgentSchema,
  createCustomerInputSchema,
  customerRegistrationInputSchema,
  customerSchema,
  CUSTOMER_DORMANT_AFTER_MONTHS,
  CUSTOMER_INACTIVE_AFTER_MONTHS,
  formatAccountAmount,
  registrationFormIssue,
  registrationPayloadForSetup,
  loanBorrowerRegistrationSchema,
  rejectCustomerSchema,
  scheduleNextCardDailySusuSchema,
  setCustomerSmsAlertsSchema,
  updateCustomerDetailsSchema,
  updateCustomerStatusSchema,
  upgradeCustomerKycSchema,
  type AdminManagedCustomerStatus,
  type Customer,
  type CustomerRegistrationInput,
  type KycIntroducerDetails,
  type NextOfKinDetails,
  accountUsesOpeningCharge,
  isMebaDaakyeAccount,
  isMebaMinor,
  MEBA_DAAKYE_ADULT_AGE,
  mebaControllerCardKey,
  mebaControllerPhoneKey,
  mebaDaakyeDetailsSchema,
  resolveMebaPolicyFromDetails,
  resolveMebaWithdrawalHold,
  snapshotMebaDetailsFromRegistration,
  type MebaDaakyeDetails
} from "@bms/shared";
import { listTenantFieldAgents } from "./authService.js";

import { randomUUID } from "node:crypto";

import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { isMissingSupabaseResource } from "../lib/supabaseSchema.js";

import { listBranches } from "./branchService.js";

import { createAgentNotification, notifyTenantStaff } from "./notificationService.js";
import { fetchUserNameMap } from "./userNameResolver.js";
import { computeCustomerBalance } from "./ledgerService.js";
import { generateCustomerAccountNumber } from "./accountNumberPolicyService.js";
import {
  applySavingsInitialDepositOnApproval,
  resolveSavingsEffectiveLockAmount
} from "./savingsInitialDepositService.js";
import { getRegistrationFormSetup } from "./registrationFormService.js";
import { listFieldRoutes } from "./routeService.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(id: string): boolean {
  return UUID_RE.test(id);
}

async function resolveHomeBranchId(
  tenantId: string,
  agentBranchId: string | undefined,
  payloadBranchId?: string
): Promise<string> {
  const candidates = [payloadBranchId, agentBranchId].filter(
    (id): id is string => typeof id === "string" && id.length > 0
  );

  for (const id of candidates) {
    if (isValidUuid(id)) {
      return id;
    }
  }

  const branches = await listBranches(tenantId);
  const active = branches.filter((b) => b.status === "active");
  const pool = active.length > 0 ? active : branches;

  for (const id of candidates) {
    const match = pool.find((b) => b.id === id);
    if (match) {
      return match.id;
    }
  }

  if (pool.length > 0) {
    return pool[0].id;
  }

  throw new Error("No branch found for this company. Ask an admin to create a branch first.");
}



const customerStore = new Map<string, Customer[]>();
/** In-memory fallback for scheduled next-card daily Susu rate if migration 097 is not yet applied. */
const pendingDailyContributionFallback = new Map<
  string,
  { amount: number; setAt: string }
>();

function pendingDailyKey(tenantId: string, customerId: string): string {
  return `${tenantId}:${customerId}`;
}

function isMissingPendingDailyColumn(message: string): boolean {
  return /pending_daily_contribution/i.test(message);
}

function isMissingIdCardTypeColumn(message: string): boolean {
  return /id_card_type|kyc_tier|nationality|kyc_introducer_|kyc_upgraded_at/i.test(message);
}

/** In-memory fallback for customer ID card type & Simplified KYC fields if migration 102 is not yet applied. */
const kycMetadataFallback = new Map<
  string,
  {
    idCardType?: Customer["idCardType"];
    kycTier?: Customer["kycTier"];
    nationality?: string;
    kycIntroducer?: KycIntroducerDetails;
    kycUpgradedAt?: string;
  }
>();

function mapKycIntroducerFromRow(row: Record<string, unknown>): KycIntroducerDetails | undefined {
  if (
    row.kyc_introducer_name &&
    row.kyc_introducer_phone &&
    row.kyc_introducer_relationship &&
    row.kyc_introducer_ghana_card
  ) {
    return {
      fullName: String(row.kyc_introducer_name),
      phone: String(row.kyc_introducer_phone),
      relationship: String(row.kyc_introducer_relationship),
      ghanaCardNumber: String(row.kyc_introducer_ghana_card)
    };
  }
  return undefined;
}

const memoryCustomerCreatedAt = new Map<string, string>();

const SIMPLIFIED_KYC_COLUMNS = [
  "id_card_type",
  "kyc_tier",
  "nationality",
  "kyc_introducer_name",
  "kyc_introducer_phone",
  "kyc_introducer_relationship",
  "kyc_introducer_ghana_card",
  "kyc_upgraded_at"
] as const;

function stripKycColumns(row: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...row };
  for (const col of SIMPLIFIED_KYC_COLUMNS) {
    delete copy[col];
  }
  return copy;
}

const SAVINGS_INITIAL_DEPOSIT_COLUMNS = [
  "initial_deposit_amount",
  "initial_deposit_credited_at",
  "initial_deposit_cash_holder",
  "initial_deposit_settled_batch_id",
  "savings_lock_timing",
  "savings_lock_target_amount"
] as const;

function isMissingSavingsInitialDepositColumn(message: string): boolean {
  return /initial_deposit_amount|initial_deposit_credited_at|initial_deposit_cash_holder|initial_deposit_settled_batch_id|savings_lock_timing|savings_lock_target_amount/i.test(
    message
  );
}

function isMissingMebaDaakyeColumn(message: string): boolean {
  return /meba_daakye/i.test(message);
}

function isMissingSmsAlertsColumn(message: string): boolean {
  return /sms_alerts_enabled/i.test(message);
}

function stripMebaDaakyeColumn(row: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...row };
  delete copy.meba_daakye;
  return copy;
}

function parseMebaDaakyeColumn(value: unknown): MebaDaakyeDetails | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const parsed = mebaDaakyeDetailsSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export async function lookupMebaControllerCustomer(
  tenantId: string,
  phone: string | undefined,
  ghanaCardNumber?: string | undefined
): Promise<Customer | null> {
  const phoneKey = mebaControllerPhoneKey(phone);
  const cardKey = mebaControllerCardKey(ghanaCardNumber);
  if (!phoneKey && !cardKey) {
    return null;
  }
  const all = await listCustomers(tenantId, { status: "active", light: true });
  const match = all.find((customer) => {
    if (customer.accountType === "meba_daakye") {
      return false;
    }
    const phoneHit = Boolean(phoneKey && mebaControllerPhoneKey(customer.phone) === phoneKey);
    const cardHit = Boolean(cardKey && mebaControllerCardKey(customer.idCardNumber) === cardKey);
    return phoneHit || cardHit;
  });
  return match ?? null;
}

async function applyMebaControllerLink(
  tenantId: string,
  payload: CustomerRegistrationInput
): Promise<void> {
  if (payload.accountType !== "meba_daakye" || !payload.mebaDaakye) {
    return;
  }
  const linked = await lookupMebaControllerCustomer(
    tenantId,
    payload.mebaDaakye.guardian.phone,
    payload.mebaDaakye.guardian.ghanaCardNumber
  );
  if (!linked) {
    return;
  }
  payload.mebaDaakye = {
    ...payload.mebaDaakye,
    guardian: {
      ...payload.mebaDaakye.guardian,
      controllerCustomerId: linked.id,
      fullName: payload.mebaDaakye.guardian.fullName || linked.fullName,
      location: payload.mebaDaakye.guardian.location || linked.location,
      houseNumber: payload.mebaDaakye.guardian.houseNumber || linked.houseNumber
    }
  };
}

async function persistMebaDaakyeDetails(
  tenantId: string,
  customerId: string,
  details: MebaDaakyeDetails
): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({ meba_daakye: details })
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error) {
      if (isMissingMebaDaakyeColumn(error.message)) {
        throw new Error("Meba Daakye is not enabled on this database yet. Apply migration 117.");
      }
      throw new Error(`Failed to save Meba Daakye details: ${error.message}`);
    }
    return;
  }
  const customers = getTenantCustomers(tenantId);
  const idx = customers.findIndex((c) => c.id === customerId);
  if (idx >= 0) {
    customers[idx] = { ...customers[idx]!, mebaDaakye: details };
    setTenantCustomers(tenantId, customers);
  }
}

/** Normalizes a Ghana phone number to its trailing 9 national digits for duplicate matching. */
export function normalizePhoneForMatch(phone: string | undefined | null): string {
  if (!phone) {
    return "";
  }
  const digits = String(phone).replace(/\D/g, "");
  if (digits.length >= 9) {
    return digits.slice(-9);
  }
  return digits;
}

/** Normalizes a Ghana Card / ID number by stripping GHA prefix, hyphens, and whitespace. */
export function normalizeGhanaCardForMatch(idCard: string | undefined | null): string {
  if (!idCard) {
    return "";
  }
  const cleaned = String(idCard)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  const withoutGha = cleaned.startsWith("GHA") && cleaned.length >= 11 ? cleaned.slice(3) : cleaned;
  return withoutGha.length >= 6 ? withoutGha : "";
}

export type RecentDuplicateCustomerMatch = {
  id: string;
  fullName: string;
  phone: string;
  accountType?: string;
  accountNumber?: string;
  status: string;
  createdAt?: string;
  matchedBy: "phone" | "id_card" | "both";
};

export class RecentDuplicateCustomerError extends Error {
  readonly code = "RECENT_DUPLICATE_CUSTOMER" as const;
  readonly matches: RecentDuplicateCustomerMatch[];

  constructor(message: string, matches: RecentDuplicateCustomerMatch[]) {
    super(message);
    this.name = "RecentDuplicateCustomerError";
    this.matches = matches;
  }
}

function stripSavingsInitialDepositColumns(row: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...row };
  for (const col of SAVINGS_INITIAL_DEPOSIT_COLUMNS) {
    delete copy[col];
  }
  return copy;
}

/** In-memory fallback for savings initial deposit & lock timing if migration 109 is not yet applied. */
const savingsDepositMetadataFallback = new Map<
  string,
  {
    initialDepositAmount?: number;
    initialDepositCreditedAt?: string;
    savingsLockTiming?: Customer["savingsLockTiming"];
    savingsLockTargetAmount?: number;
  }
>();



function getTenantCustomers(tenantId: string): Customer[] {

  return customerStore.get(tenantId) ?? [];

}



function setTenantCustomers(tenantId: string, customers: Customer[]): void {

  customerStore.set(tenantId, customers);

}



function mapNextOfKinFromRow(row: Record<string, unknown>): NextOfKinDetails | undefined {
  if (row.next_of_kin_name) {
    return {
      fullName: String(row.next_of_kin_name),
      phone: String(row.next_of_kin_phone ?? ""),
      location: String(row.next_of_kin_location ?? ""),
      houseNumber: row.next_of_kin_house_number ? String(row.next_of_kin_house_number) : undefined
    };
  }
  if (row.next_of_kin && typeof row.next_of_kin === "string") {
    return {
      fullName: row.next_of_kin,
      phone: "",
      location: ""
    };
  }
  return undefined;
}

function kinSummary(kin: NextOfKinDetails | undefined): string | null {
  if (!kin) {
    return null;
  }
  const parts = [kin.fullName, kin.phone, kin.location, kin.houseNumber].filter(Boolean);
  return parts.join(" · ");
}

async function enrichCustomersWithAgentNames(tenantId: string, customers: Customer[]): Promise<Customer[]> {
  const ids = customers.flatMap((c) =>
    [c.createdByFieldAgentId, c.assignedFieldAgentId].filter((id): id is string => Boolean(id))
  );
  const nameMap = await fetchUserNameMap(tenantId, ids);
  return customers.map((customer) => ({
    ...customer,
    createdByFieldAgentName: nameMap.get(customer.createdByFieldAgentId),
    assignedFieldAgentName: customer.assignedFieldAgentId
      ? nameMap.get(customer.assignedFieldAgentId)
      : undefined
  }));
}

async function enrichCustomerWithAgentNames(tenantId: string, customer: Customer): Promise<Customer> {
  const [enriched] = await enrichCustomersWithAgentNames(tenantId, [customer]);
  return enriched;
}

function mapCustomerRow(row: Record<string, unknown>): Customer {
  const fb = kycMetadataFallback.get(pendingDailyKey(String(row.tenant_id), String(row.id)));
  const resolvedIdCardType =
    row.id_card_type != null ? String(row.id_card_type) : fb?.idCardType;
  const resolvedKycTier =
    row.kyc_tier != null
      ? String(row.kyc_tier)
      : (fb?.kycTier ?? (resolvedIdCardType === "no_id_simplified_kyc" ? "simplified" : "full"));

  return customerSchema.parse({
    id: String(row.id),
    tenantId: String(row.tenant_id),
    fullName: String(row.full_name),
    email: row.email ? String(row.email) : undefined,
    phone: String(row.phone),
    location: row.location ? String(row.location) : undefined,
    houseNumber: row.house_number ? String(row.house_number) : undefined,
    dateOfBirth: row.date_of_birth ? String(row.date_of_birth).slice(0, 10) : undefined,
    occupation: row.occupation ? String(row.occupation) : undefined,
    accountType: row.account_type ?? undefined,
    idCardType: resolvedIdCardType,
    idCardNumber: row.id_card_number ? String(row.id_card_number) : undefined,
    kycTier: resolvedKycTier,
    nationality: row.nationality != null ? String(row.nationality) : fb?.nationality,
    kycIntroducer: mapKycIntroducerFromRow(row) ?? fb?.kycIntroducer,
    kycUpgradedAt: row.kyc_upgraded_at != null ? String(row.kyc_upgraded_at) : fb?.kycUpgradedAt,
    photoUrl: row.photo_url ? String(row.photo_url) : undefined,
    idCardPhotoUrl: row.id_card_photo_url ? String(row.id_card_photo_url) : undefined,
    ...(row.savings_opening_fee_collected != null
      ? { savingsOpeningFeeCollected: row.savings_opening_fee_collected === true }
      : {}),
    ...(row.savings_opening_fee_recovered != null
      ? { savingsOpeningFeeRecovered: Number(row.savings_opening_fee_recovered) }
      : {}),
    ...(row.initial_deposit_amount != null
      ? { initialDepositAmount: Number(row.initial_deposit_amount) }
      : savingsDepositMetadataFallback.get(pendingDailyKey(String(row.tenant_id), String(row.id)))
            ?.initialDepositAmount != null
        ? {
            initialDepositAmount: savingsDepositMetadataFallback.get(
              pendingDailyKey(String(row.tenant_id), String(row.id))
            )!.initialDepositAmount
          }
        : {}),
    ...(row.initial_deposit_credited_at != null
      ? { initialDepositCreditedAt: String(row.initial_deposit_credited_at) }
      : savingsDepositMetadataFallback.get(pendingDailyKey(String(row.tenant_id), String(row.id)))
            ?.initialDepositCreditedAt != null
        ? {
            initialDepositCreditedAt: savingsDepositMetadataFallback.get(
              pendingDailyKey(String(row.tenant_id), String(row.id))
            )!.initialDepositCreditedAt
          }
        : {}),
    ...(row.initial_deposit_cash_holder === "office" ||
    row.initial_deposit_cash_holder === "field_agent"
      ? { initialDepositCashHolder: row.initial_deposit_cash_holder }
      : {}),
    ...(row.initial_deposit_settled_batch_id != null
      ? { initialDepositSettledBatchId: String(row.initial_deposit_settled_batch_id) }
      : {}),
    ...(row.savings_lock_timing === "first_collection" ||
    row.savings_lock_timing === "cycle_maturity" ||
    row.savings_lock_timing === "withdrawal"
      ? { savingsLockTiming: row.savings_lock_timing }
      : savingsDepositMetadataFallback.get(pendingDailyKey(String(row.tenant_id), String(row.id)))
            ?.savingsLockTiming != null
        ? {
            savingsLockTiming: savingsDepositMetadataFallback.get(
              pendingDailyKey(String(row.tenant_id), String(row.id))
            )!.savingsLockTiming
          }
        : {}),
    ...(row.savings_lock_target_amount != null
      ? { savingsLockTargetAmount: Number(row.savings_lock_target_amount) }
      : savingsDepositMetadataFallback.get(pendingDailyKey(String(row.tenant_id), String(row.id)))
            ?.savingsLockTargetAmount != null
        ? {
            savingsLockTargetAmount: savingsDepositMetadataFallback.get(
              pendingDailyKey(String(row.tenant_id), String(row.id))
            )!.savingsLockTargetAmount
          }
        : {}),
    nextOfKin: mapNextOfKinFromRow(row),
    ...(parseMebaDaakyeColumn(row.meba_daakye)
      ? { mebaDaakye: parseMebaDaakyeColumn(row.meba_daakye) }
      : {}),
    accountNumber: row.account_number ? String(row.account_number) : undefined,

    rejectionReason: row.rejection_reason ? String(row.rejection_reason) : undefined,

    homeBranchId: String(row.home_branch_id),

    assignedFieldAgentId: row.assigned_field_agent_id
      ? String(row.assigned_field_agent_id)
      : undefined,

    createdByFieldAgentId: String(row.created_by_field_agent_id),

    dailyContributionAmount: Number(row.daily_contribution_amount ?? 0),

    pendingDailyContributionAmount:
      row.pending_daily_contribution_amount != null
        ? Number(row.pending_daily_contribution_amount)
        : (pendingDailyContributionFallback.get(
            pendingDailyKey(String(row.tenant_id), String(row.id))
          )?.amount ?? undefined),
    pendingDailyContributionSetAt:
      row.pending_daily_contribution_set_at != null
        ? String(row.pending_daily_contribution_set_at)
        : (pendingDailyContributionFallback.get(
            pendingDailyKey(String(row.tenant_id), String(row.id))
          )?.setAt ?? undefined),

    lockedBalance:
      row.locked_balance != null ? Number(row.locked_balance) : undefined,

    loanCollateralLocked:
      row.loan_collateral_locked != null ? Number(row.loan_collateral_locked) : undefined,

    loanQualifiedAt: row.loan_qualified_at != null ? String(row.loan_qualified_at) : undefined,
    loanQualificationBadge:
      row.loan_qualification_badge != null ? String(row.loan_qualification_badge) : undefined,

    routeId: row.route_id ? String(row.route_id) : undefined,

    smsAlertsEnabled: row.sms_alerts_enabled === false ? false : true,

    status: row.status

  });

}



function insertRowFromCustomer(
  customer: Customer,
  options?: { offlineClientId?: string }
): Record<string, unknown> {
  const row: Record<string, unknown> = {
    id: customer.id,
    tenant_id: customer.tenantId,
    full_name: customer.fullName,
    email: customer.email || null,
    phone: customer.phone,
    location: customer.location ?? null,
    house_number: customer.houseNumber ?? null,
    date_of_birth: customer.dateOfBirth ?? null,
    occupation: customer.occupation ?? null,
    account_type: customer.accountType ?? null,
    id_card_type: customer.idCardType ?? null,
    id_card_number: customer.idCardNumber ?? null,
    kyc_tier: customer.kycTier ?? "full",
    nationality: customer.nationality ?? null,
    kyc_introducer_name: customer.kycIntroducer?.fullName ?? null,
    kyc_introducer_phone: customer.kycIntroducer?.phone ?? null,
    kyc_introducer_relationship: customer.kycIntroducer?.relationship ?? null,
    kyc_introducer_ghana_card: customer.kycIntroducer?.ghanaCardNumber ?? null,
    kyc_upgraded_at: customer.kycUpgradedAt ?? null,
    photo_url: customer.photoUrl ?? null,
    id_card_photo_url: customer.idCardPhotoUrl ?? null,
    savings_opening_fee_collected: customer.savingsOpeningFeeCollected ?? false,
    savings_opening_fee_recovered: customer.savingsOpeningFeeRecovered ?? 0,
    initial_deposit_amount: customer.initialDepositAmount ?? 0,
    initial_deposit_credited_at: customer.initialDepositCreditedAt ?? null,
    savings_lock_timing: customer.savingsLockTiming ?? null,
    savings_lock_target_amount: customer.savingsLockTargetAmount ?? 0,
    next_of_kin_name: customer.nextOfKin?.fullName ?? null,
    next_of_kin_phone: customer.nextOfKin?.phone ?? null,
    next_of_kin_location: customer.nextOfKin?.location ?? null,
    next_of_kin_house_number: customer.nextOfKin?.houseNumber ?? null,
    next_of_kin: kinSummary(customer.nextOfKin),
    account_number: customer.accountNumber ?? null,
    rejection_reason: customer.rejectionReason ?? null,
    home_branch_id: customer.homeBranchId,
    assigned_field_agent_id: customer.assignedFieldAgentId ?? null,
    created_by_field_agent_id: customer.createdByFieldAgentId,
    daily_contribution_amount: customer.dailyContributionAmount,
    meba_daakye: customer.mebaDaakye ?? null,
    status: customer.status
  };
  if (options?.offlineClientId) {
    row.offline_client_id = options.offlineClientId;
  }
  return row;
}



export function updateCustomerSavingsLockInMemory(
  tenantId: string,
  customerId: string,
  patch: Partial<
    Pick<
      Customer,
      | "lockedBalance"
      | "initialDepositAmount"
      | "initialDepositCreditedAt"
      | "initialDepositCashHolder"
      | "initialDepositSettledBatchId"
      | "savingsLockTiming"
      | "savingsLockTargetAmount"
      | "savingsOpeningFeeCollected"
      | "savingsOpeningFeeRecovered"
    >
  >
): void {
  const customers = getTenantCustomers(tenantId);
  const target = customers.find((c) => c.id === customerId);
  if (target) {
    Object.assign(target, patch);
    setTenantCustomers(tenantId, customers);
  }
}

export async function getCustomerWithdrawableBalance(
  tenantId: string,
  customerId: string,
  options?: {
    /** When true, next installment reserve may be used (loan repayment debit). */
    allowLoanReserve?: boolean;
    /** Emergency Meba Daakye payout: skip the child-savings hold (policy still checked by the caller). */
    mebaEmergency?: boolean;
  }
): Promise<number> {
  const customer = await getCustomerById(tenantId, customerId);
  if (!customer) {
    throw new Error("Customer not found");
  }
  const total = await computeCustomerBalance(tenantId, customerId);
  const locked = resolveSavingsEffectiveLockAmount(customer);
  const mebaHold = options?.mebaEmergency ? 0 : resolveMebaWithdrawalHold(customer, total);
  const collateral = customer.loanCollateralLocked ?? 0;
  let loanReserve = 0;
  if (!options?.allowLoanReserve) {
    try {
      const { getCustomerLoanInstallmentReserve } = await import("./loanReserveService.js");
      loanReserve = await getCustomerLoanInstallmentReserve(tenantId, customerId);
    } catch {
      loanReserve = 0;
    }
  }
  return Math.max(0, total - locked - mebaHold - collateral - loanReserve);
}

export async function createCustomer(

  tenantId: string,

  createdByFieldAgentId: string,

  input: unknown

): Promise<Customer> {

  const payload = createCustomerInputSchema.parse(input);
  const homeBranchId = await resolveHomeBranchId(tenantId, undefined, payload.homeBranchId);

  const nextCustomer: Customer = customerSchema.parse({

    id: randomUUID(),

    tenantId,

    fullName: payload.fullName,

    phone: payload.phone,

    homeBranchId,

    assignedFieldAgentId: payload.assignedFieldAgentId,

    createdByFieldAgentId,

    dailyContributionAmount: payload.dailyContributionAmount,

    status: "active"

  });



  const supabase = getSupabaseAdminClient();

  if (supabase) {
    const insertPayload = insertRowFromCustomer(nextCustomer);
    let { error } = await supabase.from("customers").insert(insertPayload);
    if (
      error &&
      (isMissingIdCardTypeColumn(error.message) || isMissingSavingsInitialDepositColumn(error.message))
    ) {
      const retry = await supabase
        .from("customers")
        .insert(stripSavingsInitialDepositColumns(stripKycColumns(insertPayload)));
      error = retry.error;
    }

    if (error) {

      throw new Error(`Failed to create customer: ${error.message}`);

    }

  } else {

    const customers = getTenantCustomers(tenantId);

    setTenantCustomers(tenantId, [...customers, nextCustomer]);

  }



  return enrichCustomerWithAgentNames(tenantId, nextCustomer);

}

/**
 * Directly creates an active customer during an audited tenant data migration.
 * Generates a unique account number, preserves optional locked savings minimum,
 * and skips pending-approval queues and customer SMS/email notifications.
 */
export async function createMigratedActiveCustomer(input: {
  tenantId: string;
  createdByUserId: string;
  fullName: string;
  phone: string;
  homeBranchId: string;
  assignedFieldAgentId: string;
  accountType: "susu" | "savings";
  dailyContributionAmount: number;
  kycTier: "full" | "simplified";
  lockedBalance?: number;
  location?: string;
  houseNumber?: string;
  occupation?: string;
  idCardNumber?: string;
  email?: string;
  nextOfKin?: NextOfKinDetails;
}): Promise<Customer> {
  const accountNumber = await generateCustomerAccountNumber(input.tenantId);
  const locked =
    input.accountType === "savings" && input.lockedBalance && input.lockedBalance > 0
      ? Math.round(input.lockedBalance * 100) / 100
      : 0;

  const nextCustomer: Customer = customerSchema.parse({
    id: randomUUID(),
    tenantId: input.tenantId,
    fullName: input.fullName,
    email: input.email || undefined,
    phone: input.phone,
    location: input.location || undefined,
    houseNumber: input.houseNumber || undefined,
    occupation: input.occupation || undefined,
    accountType: input.accountType,
    idCardNumber: input.idCardNumber || undefined,
    kycTier: input.kycTier,
    accountNumber,
    lockedBalance: locked > 0 ? locked : undefined,
    savingsOpeningFeeCollected: input.accountType === "savings",
    savingsOpeningFeeRecovered: 0,
    nextOfKin: input.nextOfKin,
    homeBranchId: input.homeBranchId,
    assignedFieldAgentId: input.assignedFieldAgentId,
    createdByFieldAgentId: input.createdByUserId,
    dailyContributionAmount:
      input.accountType === "susu" ? Math.round(Math.max(0, input.dailyContributionAmount) * 100) / 100 : 0,
    status: "active"
  });

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const insertPayload: Record<string, unknown> = {
      ...insertRowFromCustomer(nextCustomer),
      last_qualifying_activity_at: new Date().toISOString()
    };
    if (locked > 0) {
      insertPayload.locked_balance = locked;
    }
    let { error } = await supabase.from("customers").insert(insertPayload);
    if (
      error &&
      (isMissingIdCardTypeColumn(error.message) ||
        isMissingSavingsInitialDepositColumn(error.message) ||
        /last_qualifying_activity_at/i.test(error.message))
    ) {
      const stripped = stripSavingsInitialDepositColumns(stripKycColumns(insertPayload));
      delete stripped.last_qualifying_activity_at;
      const retry = await supabase.from("customers").insert(stripped);
      error = retry.error;
    }
    if (error) {
      throw new Error(`Failed to create migrated customer ${input.fullName}: ${error.message}`);
    }
  } else {
    const customers = getTenantCustomers(input.tenantId);
    setTenantCustomers(input.tenantId, [...customers, nextCustomer]);
  }

  return nextCustomer;
}

export async function registerLoanBorrower(
  tenantId: string,
  createdByUserId: string,
  input: unknown
): Promise<Customer> {
  const payload = loanBorrowerRegistrationSchema.parse(input);
  const homeBranchId = await resolveHomeBranchId(tenantId, undefined, payload.homeBranchId);
  if (!homeBranchId) {
    throw new Error("Invalid branch");
  }

  const nextCustomer: Customer = customerSchema.parse({
    id: randomUUID(),
    tenantId,
    fullName: payload.fullName,
    email: payload.email,
    phone: payload.phone,
    location: payload.location,
    houseNumber: payload.houseNumber,
    accountType: "savings",
    idCardNumber: payload.idCardNumber,
    photoUrl: payload.photoUrl,
    idCardPhotoUrl: payload.idCardPhotoUrl,
    savingsOpeningFeeCollected: false,
    savingsOpeningFeeRecovered: 0,
    nextOfKin: payload.nextOfKin,
    homeBranchId,
    assignedFieldAgentId: payload.assignedFieldAgentId ?? createdByUserId,
    createdByFieldAgentId: createdByUserId,
    dailyContributionAmount: 0,
    status: "active"
  });

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const accountNumber = await generateCustomerAccountNumber(tenantId);
    nextCustomer.accountNumber = accountNumber;
    const insertPayload = insertRowFromCustomer(nextCustomer);
    let { error } = await supabase.from("customers").insert(insertPayload);
    if (
      error &&
      (isMissingIdCardTypeColumn(error.message) || isMissingSavingsInitialDepositColumn(error.message))
    ) {
      const retry = await supabase
        .from("customers")
        .insert(stripSavingsInitialDepositColumns(stripKycColumns(insertPayload)));
      error = retry.error;
    }
    if (error) {
      throw new Error(`Failed to register borrower: ${error.message}`);
    }
  } else {
    const customers = getTenantCustomers(tenantId);
    setTenantCustomers(tenantId, [...customers, nextCustomer]);
  }

  return enrichCustomerWithAgentNames(tenantId, nextCustomer);
}

export async function submitCustomerRegistration(

  tenantId: string,

  agentUserId: string,

  agentBranchId: string | undefined,

  input: unknown,

  options?: { offlineClientId?: string }

): Promise<Customer> {

  const payload = customerRegistrationInputSchema.parse(input) as CustomerRegistrationInput;
  const offlineClientId = options?.offlineClientId?.trim() || undefined;
  const formSetup = await getRegistrationFormSetup(tenantId);
  const formIssue = registrationFormIssue(payload, formSetup);
  if (formIssue) {
    throw new Error(formIssue);
  }
  await applyMebaControllerLink(tenantId, payload);
  let resolvedInitialDepositAmount: number | undefined;
  let resolvedSavingsOpeningFeeCollected = false;
  let resolvedSavingsLockTargetAmount: number | undefined;

  if (accountUsesOpeningCharge(payload.accountType)) {
    const lockedTarget = Math.round(formSetup.savingsOpeningFeeGhs * 100) / 100;
    if (payload.initialDepositAmount !== undefined) {
      const initialDeposit = Math.round(payload.initialDepositAmount * 100) / 100;
      if (initialDeposit < lockedTarget) {
        throw new Error(
          `Initial deposit must be at least GHS ${formatAccountAmount(lockedTarget)} (the required locked minimum balance).`
        );
      }
      resolvedInitialDepositAmount = initialDeposit;
      resolvedSavingsOpeningFeeCollected = true;
      resolvedSavingsLockTargetAmount = lockedTarget;
    } else {
      if (lockedTarget > 0) {
        if (
          formSetup.savingsOpeningFeeHandling === "cash_now" &&
          payload.savingsOpeningFeeCollected !== true
        ) {
          throw new Error(
            `This company requires an initial deposit of at least GHS ${formatAccountAmount(lockedTarget)} at registration.`
          );
        }
        if (
          formSetup.savingsOpeningFeeHandling === "deduct_later" &&
          payload.savingsOpeningFeeCollected !== false
        ) {
          throw new Error(
            `This company is configured to defer the GHS ${formatAccountAmount(lockedTarget)} ${payload.accountType === "meba_daakye" ? "Meba Daakye opening charge" : "savings opening fee"} to first deposit(s).`
          );
        }
      }
      resolvedSavingsOpeningFeeCollected = Boolean(payload.savingsOpeningFeeCollected);
      if (resolvedSavingsOpeningFeeCollected) {
        resolvedInitialDepositAmount = lockedTarget;
        resolvedSavingsLockTargetAmount = lockedTarget;
      } else if (lockedTarget > 0 && payload.savingsOpeningFeeCollected === false) {
        resolvedSavingsLockTargetAmount = lockedTarget;
      }
    }
  }
  const normalized = registrationPayloadForSetup(payload, formSetup);
  const homeBranchId = await resolveHomeBranchId(
    tenantId,
    agentBranchId,
    payload.homeBranchId
  );

  const supabase = getSupabaseAdminClient();

  if (supabase && offlineClientId) {
    const { data: existing, error: existingError } = await supabase
      .from("customers")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("offline_client_id", offlineClientId)
      .maybeSingle();
    if (existingError && !/offline_client_id/i.test(existingError.message)) {
      throw new Error(`Failed to check offline registration: ${existingError.message}`);
    }
    if (existing) {
      return enrichCustomerWithAgentNames(tenantId, mapCustomerRow(existing));
    }
  } else if (!supabase && offlineClientId) {
    const existing = getTenantCustomers(tenantId).find(
      (c) => (c as Customer & { offlineClientId?: string }).offlineClientId === offlineClientId
    );
    if (existing) {
      return enrichCustomerWithAgentNames(tenantId, existing);
    }
  }

  if (!payload.allowDuplicateConfirm) {
    const normPhone = normalizePhoneForMatch(payload.phone);
    const normId = normalizeGhanaCardForMatch(normalized.idCardNumber);
    const oneHourAgoIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    let recentCandidates: Array<{
      id: string;
      fullName: string;
      phone: string;
      accountType?: string;
      accountNumber?: string;
      idCardNumber?: string;
      status: string;
      createdAt?: string;
    }> = [];

    if (supabase) {
      const { data: recentRows } = await supabase
        .from("customers")
        .select("id, full_name, phone, account_type, account_number, id_card_number, status, created_at")
        .eq("tenant_id", tenantId)
        .neq("status", "rejected")
        .gte("created_at", oneHourAgoIso)
        .limit(200);
      recentCandidates = (recentRows ?? []).map((r) => ({
        id: String(r.id),
        fullName: String(r.full_name ?? ""),
        phone: String(r.phone ?? ""),
        accountType: r.account_type ? String(r.account_type) : undefined,
        accountNumber: r.account_number ? String(r.account_number) : undefined,
        idCardNumber: r.id_card_number ? String(r.id_card_number) : undefined,
        status: String(r.status ?? ""),
        createdAt: r.created_at ? String(r.created_at) : undefined
      }));
    } else {
      recentCandidates = getTenantCustomers(tenantId)
        .filter((c) => {
          if (c.status === "rejected") return false;
          const ts = memoryCustomerCreatedAt.get(c.id);
          return !ts || ts >= oneHourAgoIso;
        })
        .map((c) => ({
          id: c.id,
          fullName: c.fullName,
          phone: c.phone,
          accountType: c.accountType,
          accountNumber: c.accountNumber,
          idCardNumber: c.idCardNumber,
          status: c.status,
          createdAt: memoryCustomerCreatedAt.get(c.id)
        }));
    }

    const mebaUsesControllerPhone =
      payload.accountType === "meba_daakye" &&
      Boolean(
        mebaControllerPhoneKey(payload.phone) &&
          mebaControllerPhoneKey(payload.phone) ===
            mebaControllerPhoneKey(payload.mebaDaakye?.guardian.phone)
      );

    const matches: RecentDuplicateCustomerMatch[] = [];
    for (const c of recentCandidates) {
      const phoneMatch = Boolean(normPhone && normalizePhoneForMatch(c.phone) === normPhone);
      const idMatch = Boolean(normId && normalizeGhanaCardForMatch(c.idCardNumber) === normId);
      if (mebaUsesControllerPhone && phoneMatch && !idMatch) {
        continue;
      }
      if (phoneMatch || idMatch) {
        matches.push({
          id: c.id,
          fullName: c.fullName,
          phone: c.phone,
          accountType: c.accountType,
          accountNumber: c.accountNumber,
          status: c.status,
          createdAt: c.createdAt,
          matchedBy: phoneMatch && idMatch ? "both" : phoneMatch ? "phone" : "id_card"
        });
      }
    }

    if (matches.length > 0) {
      const first = matches[0]!;
      const label = first.accountNumber
        ? `${first.fullName} (${first.accountType ?? "account"} · ${first.accountNumber})`
        : `${first.fullName} (${first.accountType ?? "account"}, ${first.status})`;
      throw new RecentDuplicateCustomerError(
        `A customer with the same ${first.matchedBy === "both" ? "phone and ID card" : first.matchedBy === "phone" ? "phone number" : "ID card number"} was registered within the last hour: ${label}. Confirm only if you intentionally want a second account.`,
        matches
      );
    }
  }

  const nextCustomer: Customer = customerSchema.parse({

    id: randomUUID(),

    tenantId,

    fullName: payload.fullName,

    email: normalized.email || undefined,

    phone: payload.phone,

    location: payload.location,
    houseNumber: normalized.houseNumber,
    dateOfBirth: normalized.dateOfBirth,
    occupation: normalized.occupation,
    accountType: payload.accountType,
    idCardType: (normalized.idCardType as Customer["idCardType"]) ?? undefined,
    idCardNumber: normalized.idCardNumber,
    kycTier: normalized.idCardType === "no_id_simplified_kyc" ? "simplified" : "full",
    nationality: normalized.nationality,
    kycIntroducer: normalized.kycIntroducer
      ? {
          fullName: normalized.kycIntroducer.fullName,
          phone: normalized.kycIntroducer.phone,
          relationship: normalized.kycIntroducer.relationship,
          ghanaCardNumber: normalized.kycIntroducer.ghanaCardNumber
        }
      : undefined,
    photoUrl: normalized.photoUrl,
    idCardPhotoUrl: normalized.idCardPhotoUrl,
    savingsOpeningFeeCollected: resolvedSavingsOpeningFeeCollected,
    savingsOpeningFeeRecovered: 0,
    initialDepositAmount: resolvedInitialDepositAmount,
    savingsLockTargetAmount: resolvedSavingsLockTargetAmount,
    nextOfKin:
      payload.accountType === "meba_daakye" && payload.mebaDaakye
        ? {
            fullName: payload.mebaDaakye.guardian.fullName,
            phone: payload.mebaDaakye.guardian.phone,
            location: payload.mebaDaakye.guardian.location ?? payload.location,
            houseNumber: payload.mebaDaakye.guardian.houseNumber ?? normalized.houseNumber
          }
        : normalized.nextOfKin?.fullName && normalized.nextOfKin.phone && normalized.nextOfKin.location
        ? {
            fullName: normalized.nextOfKin.fullName,
            phone: normalized.nextOfKin.phone,
            location: normalized.nextOfKin.location,
            houseNumber: normalized.nextOfKin.houseNumber
          }
        : undefined,
    homeBranchId,

    assignedFieldAgentId: payload.assignedFieldAgentId ?? agentUserId,

    createdByFieldAgentId: agentUserId,

    dailyContributionAmount: normalized.dailyContributionAmount ?? 0,

    mebaDaakye:
      payload.accountType === "meba_daakye" && payload.mebaDaakye
        ? snapshotMebaDetailsFromRegistration(payload.mebaDaakye, formSetup.mebaDaakye)
        : undefined,

    status: "pending_activation"

  });

  if (supabase) {
    let insertPayload = insertRowFromCustomer(nextCustomer, { offlineClientId });
    let { error } = await supabase.from("customers").insert(insertPayload);

    if (
      error &&
      (isMissingIdCardTypeColumn(error.message) || isMissingSavingsInitialDepositColumn(error.message))
    ) {
      const missingKyc = isMissingIdCardTypeColumn(error.message);
      const missingSavingsCols = isMissingSavingsInitialDepositColumn(error.message);
      if (missingKyc) {
        insertPayload = stripKycColumns(insertPayload);
      }
      if (missingSavingsCols) {
        insertPayload = stripSavingsInitialDepositColumns(insertPayload);
      }
      const retry = await supabase.from("customers").insert(insertPayload);
      error = retry.error;
      if (error && (isMissingIdCardTypeColumn(error.message) || isMissingSavingsInitialDepositColumn(error.message))) {
        insertPayload = stripSavingsInitialDepositColumns(stripKycColumns(insertPayload));
        const retry2 = await supabase.from("customers").insert(insertPayload);
        error = retry2.error;
      }
      if (!error) {
        if (missingKyc) {
          kycMetadataFallback.set(pendingDailyKey(tenantId, nextCustomer.id), {
            idCardType: nextCustomer.idCardType,
            kycTier: nextCustomer.kycTier,
            nationality: nextCustomer.nationality,
            kycIntroducer: nextCustomer.kycIntroducer,
            kycUpgradedAt: nextCustomer.kycUpgradedAt
          });
        }
        if (missingSavingsCols && accountUsesOpeningCharge(nextCustomer.accountType)) {
          savingsDepositMetadataFallback.set(pendingDailyKey(tenantId, nextCustomer.id), {
            initialDepositAmount: nextCustomer.initialDepositAmount,
            initialDepositCreditedAt: nextCustomer.initialDepositCreditedAt,
            savingsLockTiming: nextCustomer.savingsLockTiming,
            savingsLockTargetAmount: nextCustomer.savingsLockTargetAmount
          });
        }
      }
    }

    if (error && isMissingMebaDaakyeColumn(error.message)) {
      insertPayload = stripMebaDaakyeColumn(insertPayload);
      const retryMeba = await supabase.from("customers").insert(insertPayload);
      error = retryMeba.error;
    }

    if (error) {
      if (offlineClientId && /offline_client_id|duplicate|unique/i.test(error.message)) {
        const { data: raced } = await supabase
          .from("customers")
          .select("*")
          .eq("tenant_id", tenantId)
          .eq("offline_client_id", offlineClientId)
          .maybeSingle();
        if (raced) {
          return enrichCustomerWithAgentNames(tenantId, mapCustomerRow(raced));
        }
      }
      throw new Error(`Failed to submit registration: ${error.message}`);

    }

  } else {

    const customers = getTenantCustomers(tenantId);
    const stored = offlineClientId
      ? ({ ...nextCustomer, offlineClientId } as Customer & { offlineClientId: string })
      : nextCustomer;
    memoryCustomerCreatedAt.set(nextCustomer.id, new Date().toISOString());
    setTenantCustomers(tenantId, [...customers, stored]);

  }

  try {
    await notifyTenantStaff({
      tenantId,
      roles: ["admin", "coordinator"],
      kind: "registration_pending",
      customerId: nextCustomer.id,
      title: "New registration pending",
      body: `${nextCustomer.fullName} (${nextCustomer.phone}) is awaiting coordinator approval.`
    });
  } catch {
    // Non-blocking
  }

  return enrichCustomerWithAgentNames(tenantId, nextCustomer);

}



export async function approveCustomerRegistration(

  tenantId: string,

  customerId: string,

  approvedByUserId: string,

  options?: {
    routeId?: string | null;
    assignedFieldAgentId?: string | null;
    reason?: string;
    initialDepositCashHolder?: "office" | "field_agent";
  }

): Promise<Customer> {

  const existing = await getCustomerById(tenantId, customerId);

  if (!existing) {

    throw new Error("Customer not found");

  }

  if (existing.status !== "pending_activation") {

    throw new Error("Only pending registrations can be approved");

  }

  const { resolveApprovalAssignment, recordCustomerAssignmentHistory } = await import(
    "./routeManagementService.js"
  );
  const resolvedAssignment = await resolveApprovalAssignment(tenantId, existing, options);

  const accountNumber = await generateCustomerAccountNumber(tenantId);

  const supabase = getSupabaseAdminClient();

  if (supabase) {

    const updatePayload: Record<string, unknown> = {
      status: "active",
      account_number: accountNumber,
      rejection_reason: null,
      last_qualifying_activity_at: new Date().toISOString(),
      route_id: resolvedAssignment.routeId,
      assigned_field_agent_id: resolvedAssignment.assignedFieldAgentId
    };

    const { data, error } = await supabase

      .from("customers")

      .update(updatePayload)

      .eq("tenant_id", tenantId)

      .eq("id", customerId)

      .select("*")

      .single();

    if (error || !data) {

      throw new Error(`Failed to approve customer: ${error?.message ?? "unknown"}`);

    }

    const approved = mapCustomerRow(data as Record<string, unknown>);

    if (resolvedAssignment.changeSource) {
      await recordCustomerAssignmentHistory([
        {
          tenantId,
          customerId: approved.id,
          branchId: approved.homeBranchId,
          previousRouteId: existing.routeId ?? null,
          newRouteId: resolvedAssignment.routeId,
          previousFieldAgentId: existing.assignedFieldAgentId ?? null,
          newFieldAgentId: resolvedAssignment.assignedFieldAgentId,
          changedByUserId: approvedByUserId,
          changeSource: resolvedAssignment.changeSource,
          reason: resolvedAssignment.reason
        }
      ]).catch(() => undefined);
    }

    await applySavingsInitialDepositOnApproval(tenantId, approved, approvedByUserId, {
      cashHolder: options?.initialDepositCashHolder
    });

    const withDeposit = (await getCustomerById(tenantId, customerId)) ?? approved;

    await createAgentNotification({

      tenantId,

      userId: withDeposit.createdByFieldAgentId,

      customerId: withDeposit.id,

      kind: "registration_approved",

      title: "Registration approved",

      body:
        accountUsesOpeningCharge(withDeposit.accountType)
          ? (() => {
              const credited = withDeposit.initialDepositAmount ?? withDeposit.lockedBalance ?? 0;
              const lockedNow = withDeposit.lockedBalance ?? 0;
              const deferredLock =
                withDeposit.savingsLockTiming === "withdrawal" && lockedNow === 0
                  ? (withDeposit.savingsLockTargetAmount ?? 0)
                  : 0;
              if (credited <= 0) {
                return `${withDeposit.fullName} is active. Account ${accountNumber}.`;
              }
              if (lockedNow > 0) {
                return `${withDeposit.fullName} is active. Account ${accountNumber}. GHS ${formatAccountAmount(credited)} initial deposit credited (GHS ${formatAccountAmount(lockedNow)} locked non-withdrawable).`;
              }
              if (deferredLock > 0) {
                return `${withDeposit.fullName} is active. Account ${accountNumber}. GHS ${formatAccountAmount(credited)} initial deposit credited (GHS ${formatAccountAmount(deferredLock)} locked balance applies on withdrawal).`;
              }
              return `${withDeposit.fullName} is active. Account ${accountNumber}. GHS ${formatAccountAmount(credited)} initial deposit credited.`;
            })()
          : `${withDeposit.fullName} is active. Account number: ${accountNumber}`

    });

    return enrichCustomerWithAgentNames(tenantId, withDeposit);

  }



  const customers = getTenantCustomers(tenantId);

  const target = customers.find((c) => c.id === customerId);

  if (!target) {

    throw new Error("Customer not found");

  }

  const prevRouteId = existing.routeId ?? null;
  const prevAgentId = existing.assignedFieldAgentId ?? null;

  target.status = "active";

  target.accountNumber = accountNumber;

  target.routeId = resolvedAssignment.routeId ?? undefined;

  target.assignedFieldAgentId = resolvedAssignment.assignedFieldAgentId ?? undefined;

  setTenantCustomers(tenantId, customers);

  if (resolvedAssignment.changeSource) {
    await recordCustomerAssignmentHistory([
      {
        tenantId,
        customerId: target.id,
        branchId: target.homeBranchId,
        previousRouteId: prevRouteId,
        newRouteId: resolvedAssignment.routeId,
        previousFieldAgentId: prevAgentId,
        newFieldAgentId: resolvedAssignment.assignedFieldAgentId,
        changedByUserId: approvedByUserId,
        changeSource: resolvedAssignment.changeSource,
        reason: resolvedAssignment.reason
      }
    ]);
  }

  await applySavingsInitialDepositOnApproval(tenantId, target, approvedByUserId, {
    cashHolder: options?.initialDepositCashHolder
  });

  await createAgentNotification({

    tenantId,

    userId: target.createdByFieldAgentId,

    customerId: target.id,

    kind: "registration_approved",

    title: "Registration approved",

    body:
      accountUsesOpeningCharge(target.accountType)
        ? (() => {
            const credited = target.initialDepositAmount ?? target.lockedBalance ?? 0;
            const lockedNow = target.lockedBalance ?? 0;
            const deferredLock =
              target.savingsLockTiming === "withdrawal" && lockedNow === 0
                ? (target.savingsLockTargetAmount ?? 0)
                : 0;
            if (credited <= 0) {
              return `${target.fullName} is active. Account ${accountNumber}.`;
            }
            if (lockedNow > 0) {
              return `${target.fullName} is active. Account ${accountNumber}. GHS ${formatAccountAmount(credited)} initial deposit credited (GHS ${formatAccountAmount(lockedNow)} locked non-withdrawable).`;
            }
            if (deferredLock > 0) {
              return `${target.fullName} is active. Account ${accountNumber}. GHS ${formatAccountAmount(credited)} initial deposit credited (GHS ${formatAccountAmount(deferredLock)} locked balance applies on withdrawal).`;
            }
            return `${target.fullName} is active. Account ${accountNumber}. GHS ${formatAccountAmount(credited)} initial deposit credited.`;
          })()
        : `${target.fullName} is active. Account number: ${accountNumber}`

  });

  return enrichCustomerWithAgentNames(tenantId, target);

}



export async function rejectCustomerRegistration(

  tenantId: string,

  customerId: string,

  raw: unknown

): Promise<Customer> {

  const parsed = rejectCustomerSchema.safeParse(raw);

  const reason = parsed.success ? parsed.data.reason : undefined;

  const existing = await getCustomerById(tenantId, customerId);

  if (!existing) {

    throw new Error("Customer not found");

  }

  if (existing.status !== "pending_activation") {

    throw new Error("Only pending registrations can be rejected");

  }



  const supabase = getSupabaseAdminClient();

  if (supabase) {

    const { data, error } = await supabase

      .from("customers")

      .update({ status: "rejected", rejection_reason: reason ?? "Rejected by coordinator" })

      .eq("tenant_id", tenantId)

      .eq("id", customerId)

      .select("*")

      .single();

    if (error || !data) {

      throw new Error(`Failed to reject customer: ${error?.message ?? "unknown"}`);

    }

    const rejected = mapCustomerRow(data as Record<string, unknown>);

    await createAgentNotification({

      tenantId,

      userId: rejected.assignedFieldAgentId ?? rejected.createdByFieldAgentId,

      customerId: rejected.id,

      kind: "registration_rejected",

      title: "Registration rejected",

      body: `${rejected.fullName} was not approved.${reason ? ` Reason: ${reason}` : ""} Open Customers to fix details and resubmit.`

    });

    return enrichCustomerWithAgentNames(tenantId, rejected);

  }



  const customers = getTenantCustomers(tenantId);

  const target = customers.find((c) => c.id === customerId);

  if (!target) {

    throw new Error("Customer not found");

  }

  target.status = "rejected";

  target.rejectionReason = reason ?? "Rejected by coordinator";

  setTenantCustomers(tenantId, customers);

  await createAgentNotification({

    tenantId,

    userId: target.assignedFieldAgentId ?? target.createdByFieldAgentId,

    customerId: target.id,

    kind: "registration_rejected",

    title: "Registration rejected",

    body: `${target.fullName} was not approved.${reason ? ` Reason: ${reason}` : ""} Open Customers to fix details and resubmit.`

  });

  return enrichCustomerWithAgentNames(tenantId, target);

}

/**
 * Send an already-rejected registration back to the assigned mobilizer (field agent)
 * with updated correction instructions and a fresh notification so they can fix & resubmit it.
 */
export async function returnRejectedCustomerToAgent(
  tenantId: string,
  customerId: string,
  raw: unknown
): Promise<Customer> {
  const parsed = rejectCustomerSchema.safeParse(raw ?? {});
  const providedReason = parsed.success ? parsed.data.reason?.trim() : undefined;
  const existing = await getCustomerById(tenantId, customerId);

  if (!existing) {
    throw new Error("Customer not found");
  }

  if (existing.status !== "rejected") {
    throw new Error("Only rejected registrations can be sent back to the mobilizer");
  }

  const targetAgentId = existing.assignedFieldAgentId ?? existing.createdByFieldAgentId;
  if (!targetAgentId) {
    throw new Error("This customer has no assigned field agent to send back to");
  }

  const instruction =
    providedReason && providedReason.length > 0
      ? providedReason
      : existing.rejectionReason?.trim() || "Please correct the registration details and resubmit.";

  const supabase = getSupabaseAdminClient();

  if (supabase) {
    const { data, error } = await supabase
      .from("customers")
      .update({ status: "rejected", rejection_reason: instruction })
      .eq("tenant_id", tenantId)
      .eq("id", customerId)
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(`Failed to send registration back to mobilizer: ${error?.message ?? "unknown"}`);
    }

    const updated = mapCustomerRow(data as Record<string, unknown>);
    try {
      await createAgentNotification({
        tenantId,
        userId: targetAgentId,
        customerId: updated.id,
        kind: "registration_rejected",
        title: "Registration sent back for correction",
        body: `${updated.fullName} was sent back by the coordinator: ${instruction}. Open Customers to edit and resubmit.`
      });
    } catch {
      /* non-blocking */
    }
    return enrichCustomerWithAgentNames(tenantId, updated);
  }

  const customers = getTenantCustomers(tenantId);
  const target = customers.find((c) => c.id === customerId);
  if (!target) {
    throw new Error("Customer not found");
  }
  target.rejectionReason = instruction;
  setTenantCustomers(tenantId, customers);

  try {
    await createAgentNotification({
      tenantId,
      userId: targetAgentId,
      customerId: target.id,
      kind: "registration_rejected",
      title: "Registration sent back for correction",
      body: `${target.fullName} was sent back by the coordinator: ${instruction}. Open Customers to edit and resubmit.`
    });
  } catch {
    /* non-blocking */
  }

  return enrichCustomerWithAgentNames(tenantId, target);
}

/**
 * Allows the mobilizer (or coordinator/admin) to update a rejected registration in place
 * and resubmit it into the coordinator approval queue (`pending_activation`).
 */
export async function resubmitCustomerRegistration(
  tenantId: string,
  actorUserId: string,
  actorRole: string,
  customerId: string,
  input: unknown
): Promise<Customer> {
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }
  if (existing.status !== "rejected") {
    throw new Error("Only rejected registrations can be edited and resubmitted");
  }
  const isOwner =
    existing.createdByFieldAgentId === actorUserId ||
    existing.assignedFieldAgentId === actorUserId;
  const isStaff =
    actorRole === "admin" || actorRole === "super_admin" || actorRole === "coordinator";
  if (actorRole === "field_agent" && !isOwner) {
    throw new Error("You can only resubmit registrations assigned to you");
  }
  if (!isOwner && !isStaff) {
    throw new Error("Not allowed to resubmit this registration");
  }

  const payload = customerRegistrationInputSchema.parse(input) as CustomerRegistrationInput;
  const formSetup = await getRegistrationFormSetup(tenantId);
  const formIssue = registrationFormIssue(payload, formSetup);
  if (formIssue) {
    throw new Error(formIssue);
  }
  await applyMebaControllerLink(tenantId, payload);

  let resolvedInitialDepositAmount: number | undefined;
  let resolvedSavingsOpeningFeeCollected = false;
  let resolvedSavingsLockTargetAmount: number | undefined;

  if (accountUsesOpeningCharge(payload.accountType)) {
    const lockedTarget = Math.round(formSetup.savingsOpeningFeeGhs * 100) / 100;
    if (payload.initialDepositAmount !== undefined) {
      const initialDeposit = Math.round(payload.initialDepositAmount * 100) / 100;
      if (initialDeposit < lockedTarget) {
        throw new Error(
          `Initial deposit must be at least GHS ${formatAccountAmount(lockedTarget)} (the required locked minimum balance).`
        );
      }
      resolvedInitialDepositAmount = initialDeposit;
      resolvedSavingsOpeningFeeCollected = true;
      resolvedSavingsLockTargetAmount = lockedTarget;
    } else {
      if (lockedTarget > 0) {
        if (
          formSetup.savingsOpeningFeeHandling === "cash_now" &&
          payload.savingsOpeningFeeCollected !== true
        ) {
          throw new Error(
            `This company requires an initial deposit of at least GHS ${formatAccountAmount(lockedTarget)} at registration.`
          );
        }
        if (
          formSetup.savingsOpeningFeeHandling === "deduct_later" &&
          payload.savingsOpeningFeeCollected !== false
        ) {
          throw new Error(
            `This company is configured to defer the GHS ${formatAccountAmount(lockedTarget)} ${payload.accountType === "meba_daakye" ? "Meba Daakye opening charge" : "savings opening fee"} to first deposit(s).`
          );
        }
      }
      resolvedSavingsOpeningFeeCollected = Boolean(payload.savingsOpeningFeeCollected);
      if (resolvedSavingsOpeningFeeCollected) {
        resolvedInitialDepositAmount = lockedTarget;
        resolvedSavingsLockTargetAmount = lockedTarget;
      } else if (lockedTarget > 0 && payload.savingsOpeningFeeCollected === false) {
        resolvedSavingsLockTargetAmount = lockedTarget;
      }
    }
  }

  const normalized = registrationPayloadForSetup(payload, formSetup);
  const homeBranchId = payload.homeBranchId
    ? await resolveHomeBranchId(tenantId, existing.homeBranchId, payload.homeBranchId)
    : existing.homeBranchId;

  const updatedCustomer: Customer = customerSchema.parse({
    ...existing,
    fullName: payload.fullName,
    email: normalized.email || undefined,
    phone: payload.phone,
    location: payload.location,
    houseNumber: normalized.houseNumber,
    dateOfBirth: normalized.dateOfBirth,
    occupation: normalized.occupation,
    accountType: payload.accountType,
    idCardType: (normalized.idCardType as Customer["idCardType"]) ?? undefined,
    idCardNumber: normalized.idCardNumber,
    kycTier: normalized.idCardType === "no_id_simplified_kyc" ? "simplified" : "full",
    nationality: normalized.nationality,
    kycIntroducer: normalized.kycIntroducer
      ? {
          fullName: normalized.kycIntroducer.fullName,
          phone: normalized.kycIntroducer.phone,
          relationship: normalized.kycIntroducer.relationship,
          ghanaCardNumber: normalized.kycIntroducer.ghanaCardNumber
        }
      : undefined,
    photoUrl: normalized.photoUrl,
    idCardPhotoUrl: normalized.idCardPhotoUrl,
    savingsOpeningFeeCollected: resolvedSavingsOpeningFeeCollected,
    savingsOpeningFeeRecovered: 0,
    initialDepositAmount: resolvedInitialDepositAmount,
    savingsLockTargetAmount: resolvedSavingsLockTargetAmount,
    nextOfKin:
      normalized.nextOfKin?.fullName && normalized.nextOfKin.phone && normalized.nextOfKin.location
        ? {
            fullName: normalized.nextOfKin.fullName,
            phone: normalized.nextOfKin.phone,
            location: normalized.nextOfKin.location,
            houseNumber: normalized.nextOfKin.houseNumber
          }
        : undefined,
    homeBranchId,
    assignedFieldAgentId:
      isStaff && payload.assignedFieldAgentId
        ? payload.assignedFieldAgentId
        : existing.assignedFieldAgentId,
    dailyContributionAmount: normalized.dailyContributionAmount ?? 0,
    mebaDaakye:
      payload.accountType === "meba_daakye" && payload.mebaDaakye
        ? snapshotMebaDetailsFromRegistration(payload.mebaDaakye, formSetup.mebaDaakye)
        : existing.mebaDaakye,
    rejectionReason: undefined,
    status: "pending_activation"
  });

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const fullRow = insertRowFromCustomer(updatedCustomer);
    delete fullRow.id;
    delete fullRow.tenant_id;
    delete fullRow.created_by_field_agent_id;
    delete fullRow.account_number;
    fullRow.rejection_reason = null;

    let patch = fullRow;
    let { data, error } = await supabase
      .from("customers")
      .update(patch)
      .eq("tenant_id", tenantId)
      .eq("id", customerId)
      .select("*")
      .single();

    if (
      error &&
      (isMissingIdCardTypeColumn(error.message) || isMissingSavingsInitialDepositColumn(error.message))
    ) {
      const missingKyc = isMissingIdCardTypeColumn(error.message);
      const missingSavingsCols = isMissingSavingsInitialDepositColumn(error.message);
      if (missingKyc) {
        patch = stripKycColumns(patch);
      }
      if (missingSavingsCols) {
        patch = stripSavingsInitialDepositColumns(patch);
      }
      const retry = await supabase
        .from("customers")
        .update(patch)
        .eq("tenant_id", tenantId)
        .eq("id", customerId)
        .select("*")
        .single();
      data = retry.data;
      error = retry.error;
      if (!error) {
        if (missingKyc) {
          kycMetadataFallback.set(pendingDailyKey(tenantId, updatedCustomer.id), {
            idCardType: updatedCustomer.idCardType,
            kycTier: updatedCustomer.kycTier,
            nationality: updatedCustomer.nationality,
            kycIntroducer: updatedCustomer.kycIntroducer,
            kycUpgradedAt: updatedCustomer.kycUpgradedAt
          });
        }
        if (missingSavingsCols && accountUsesOpeningCharge(updatedCustomer.accountType)) {
          savingsDepositMetadataFallback.set(pendingDailyKey(tenantId, updatedCustomer.id), {
            initialDepositAmount: updatedCustomer.initialDepositAmount,
            initialDepositCreditedAt: updatedCustomer.initialDepositCreditedAt,
            savingsLockTiming: updatedCustomer.savingsLockTiming,
            savingsLockTargetAmount: updatedCustomer.savingsLockTargetAmount
          });
        }
      }
    }

    if (error || !data) {
      throw new Error(`Failed to resubmit registration: ${error?.message ?? "unknown"}`);
    }

    const mapped = mapCustomerRow(data as Record<string, unknown>);
    try {
      await notifyTenantStaff({
        tenantId,
        roles: ["admin", "coordinator"],
        kind: "registration_pending",
        customerId: mapped.id,
        title: "Registration corrected & resubmitted",
        body: `${mapped.fullName} (${mapped.phone}) was corrected and resubmitted for coordinator approval.`
      });
    } catch {
      /* non-blocking */
    }
    return enrichCustomerWithAgentNames(tenantId, mapped);
  }

  const customers = getTenantCustomers(tenantId);
  const idx = customers.findIndex((c) => c.id === customerId);
  if (idx < 0) {
    throw new Error("Customer not found");
  }
  const nextList = customers.map((c, i) => (i === idx ? updatedCustomer : c));
  setTenantCustomers(tenantId, nextList);

  try {
    await notifyTenantStaff({
      tenantId,
      roles: ["admin", "coordinator"],
      kind: "registration_pending",
      customerId: updatedCustomer.id,
      title: "Registration corrected & resubmitted",
      body: `${updatedCustomer.fullName} (${updatedCustomer.phone}) was corrected and resubmitted for coordinator approval.`
    });
  } catch {
    /* non-blocking */
  }

  return enrichCustomerWithAgentNames(tenantId, updatedCustomer);
}

/**
 * Allows the owning field agent (or coordinator/admin) to permanently discard
 * an unapproved, rejected registration that has no account number and zero ledger activity,
 * so incomplete rejected forms do not hang on the system forever.
 */
export async function discardRejectedRegistration(
  tenantId: string,
  actorUserId: string,
  actorRole: string,
  customerId: string
): Promise<Customer> {
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }
  if (existing.status !== "rejected") {
    throw new Error("Only rejected registrations can be discarded");
  }
  if (existing.accountNumber) {
    throw new Error("Cannot discard a customer with an assigned account number");
  }

  const isOwner =
    existing.createdByFieldAgentId === actorUserId ||
    existing.assignedFieldAgentId === actorUserId;
  const isStaff =
    actorRole === "admin" || actorRole === "super_admin" || actorRole === "coordinator";
  if (actorRole === "field_agent" && !isOwner) {
    throw new Error("You can only delete rejected registrations assigned to you");
  }
  if (!isOwner && !isStaff) {
    throw new Error("Not allowed to delete this rejected registration");
  }

  // Defensive accounting guard: never discard a record that has any ledger/transaction history.
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const [txCheck, ledgerCheck] = await Promise.all([
      supabase
        .from("customer_transactions")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("customer_id", customerId)
        .limit(1),
      supabase
        .from("ledger_entries")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("customer_id", customerId)
        .limit(1)
    ]);
    if (txCheck.error) {
      throw new Error(`Failed to verify customer transactions: ${txCheck.error.message}`);
    }
    if (ledgerCheck.error) {
      throw new Error(`Failed to verify customer ledger: ${ledgerCheck.error.message}`);
    }
    if ((txCheck.data?.length ?? 0) > 0 || (ledgerCheck.data?.length ?? 0) > 0) {
      throw new Error("Cannot delete a customer record that already has financial transactions");
    }
  } else {
    const balance = await computeCustomerBalance(tenantId, customerId);
    if (balance !== 0) {
      throw new Error("Cannot delete a customer record that already has a non-zero balance");
    }
  }

  await deleteCustomer(tenantId, customerId);
  return existing;
}



async function enrichCustomersWithAccountBalances(
  tenantId: string,
  customers: Customer[]
): Promise<Customer[]> {
  const eligible = customers.filter(
    (c) => c.status !== "pending_activation" && c.status !== "rejected"
  );
  if (eligible.length === 0) {
    return customers;
  }

  const totals = new Map<string, number>();
  const supabase = getSupabaseAdminClient();

  if (supabase) {
    const eligibleIds = eligible.map((c) => c.id);
    const CHUNK_SIZE = 100;
    const PAGE_SIZE = 1000;

    for (let i = 0; i < eligibleIds.length; i += CHUNK_SIZE) {
      const idChunk = eligibleIds.slice(i, i + CHUNK_SIZE);
      let offset = 0;
      while (true) {
        const { data, error } = await supabase
          .from("ledger_entries")
          .select("customer_id, entry_type, amount")
          .eq("tenant_id", tenantId)
          .in("customer_id", idChunk)
          .order("id", { ascending: true })
          .range(offset, offset + PAGE_SIZE - 1);

        if (error) {
          if (isMissingSupabaseResource(error.message)) {
            return customers;
          }
          throw new Error(`Failed to load customer balances: ${error.message}`);
        }

        const rows = data ?? [];
        for (const row of rows) {
          const customerId = String(row.customer_id);
          const amount = Number(row.amount);
          const delta = row.entry_type === "credit" ? amount : -amount;
          totals.set(customerId, (totals.get(customerId) ?? 0) + delta);
        }

        if (rows.length < PAGE_SIZE) {
          break;
        }
        offset += PAGE_SIZE;
      }
    }
  } else {
    for (const customer of eligible) {
      totals.set(customer.id, await computeCustomerBalance(tenantId, customer.id));
    }
  }

  let reservesByCustomer = new Map<string, number>();
  try {
    const { getLoanInstallmentReservesByCustomer } = await import("./loanReserveService.js");
    reservesByCustomer = await getLoanInstallmentReservesByCustomer(
      tenantId,
      eligible.map((c) => c.id)
    );
  } catch {
    reservesByCustomer = new Map();
  }

  const withBalances = customers.map((customer) => {
    if (customer.status === "pending_activation" || customer.status === "rejected") {
      return customer;
    }
    const accountBalance = Math.round((totals.get(customer.id) ?? 0) * 100) / 100;
    const locked = resolveSavingsEffectiveLockAmount(customer);
    const mebaHold = resolveMebaWithdrawalHold(customer, accountBalance);
    const collateral = customer.loanCollateralLocked ?? 0;
    const loanReserveAmount = reservesByCustomer.get(customer.id) ?? 0;
    return customerSchema.parse({
      ...customer,
      accountBalance,
      loanCollateralLocked: collateral > 0 ? collateral : undefined,
      loanReserveAmount: loanReserveAmount > 0 ? loanReserveAmount : undefined,
      loanQualificationSuggestedMaxGhs: undefined,
      withdrawableBalance:
        Math.round(
          Math.max(0, accountBalance - locked - mebaHold - collateral - loanReserveAmount) * 100
        ) / 100
    });
  });
  return withBalances;
}

/** List columns without heavy photo payloads — used by desks and live refresh. */
const LIGHT_CUSTOMER_COLUMNS = [
  "id",
  "tenant_id",
  "full_name",
  "email",
  "phone",
  "location",
  "house_number",
  "date_of_birth",
  "occupation",
  "account_type",
  "id_card_type",
  "id_card_number",
  "kyc_tier",
  "nationality",
  "kyc_introducer_name",
  "kyc_introducer_phone",
  "kyc_introducer_relationship",
  "kyc_introducer_ghana_card",
  "kyc_upgraded_at",
  "savings_opening_fee_collected",
  "savings_opening_fee_recovered",
  "initial_deposit_amount",
  "initial_deposit_credited_at",
  "initial_deposit_cash_holder",
  "initial_deposit_settled_batch_id",
  "savings_lock_timing",
  "savings_lock_target_amount",
  "next_of_kin_name",
  "next_of_kin_phone",
  "next_of_kin_location",
  "next_of_kin_house_number",
  "account_number",
  "rejection_reason",
  "home_branch_id",
  "assigned_field_agent_id",
  "created_by_field_agent_id",
  "daily_contribution_amount",
  "meba_daakye",
  "pending_daily_contribution_amount",
  "pending_daily_contribution_set_at",
  "locked_balance",
  "loan_collateral_locked",
  "loan_qualified_at",
  "loan_qualification_badge",
  "route_id",
  "sms_alerts_enabled",
  "status",
  "created_at"
].join(",");

export async function listCustomerCreations(
  tenantId: string
): Promise<Array<{ id: string; homeBranchId: string; createdAt: string }>> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return getTenantCustomers(tenantId).map((customer) => ({
      id: customer.id,
      homeBranchId: customer.homeBranchId,
      createdAt: memoryCustomerCreatedAt.get(customer.id) ?? ""
    }));
  }

  const rows: Array<{ id: string; homeBranchId: string; createdAt: string }> = [];
  let offset = 0;
  const pageSize = 1000;
  for (;;) {
    const { data, error } = await supabase
      .from("customers")
      .select("id, home_branch_id, created_at")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) {
      throw new Error(error.message);
    }
    const batch = data ?? [];
    for (const row of batch) {
      rows.push({
        id: String(row.id),
        homeBranchId: String(row.home_branch_id ?? ""),
        createdAt: row.created_at ? String(row.created_at) : ""
      });
    }
    if (batch.length < pageSize) {
      break;
    }
    offset += pageSize;
  }
  return rows;
}

export async function listCustomers(
  tenantId: string,
  options?: {
    agentId?: string;
    status?: string;
    /** Skip balance enrichment (used by desks/metadata lookups). Photos are excluded by default unless includePhotos is true. */
    light?: boolean;
    /** Include base64 photo_url / id_card_photo_url in list rows (default false to prevent high database egress). */
    includePhotos?: boolean;
    /** Explicitly include/exclude ledger account balance enrichment (defaults to !(light || agentId)). */
    includeBalances?: boolean;
    branchId?: string;
  }
): Promise<Customer[]> {
  const supabase = getSupabaseAdminClient();
  const branchId = options?.branchId?.trim() || undefined;
  const includePhotos = options?.includePhotos === true;
  const includeBalances = options?.includeBalances ?? !(options?.light || options?.agentId);

  if (!supabase) {
    let rows = getTenantCustomers(tenantId);

    if (options?.agentId) {
      rows = rows.filter(
        (c) => c.createdByFieldAgentId === options.agentId || c.assignedFieldAgentId === options.agentId
      );
    }

    if (branchId) {
      rows = rows.filter((c) => c.homeBranchId === branchId);
    }

    if (options?.status) {
      rows = rows.filter((c) => c.status === options.status);
    }

    const sanitized = includePhotos
      ? rows
      : rows.map((row) => ({
          ...row,
          photoUrl: undefined,
          idCardPhotoUrl: undefined
        }));

    const named = await enrichCustomersWithAgentNames(tenantId, sanitized);
    if (!includeBalances) {
      return named;
    }
    return enrichCustomersWithAccountBalances(tenantId, named);
  }

  const loadCustomerPages = async (selectCols: string) => {
    const PAGE_SIZE = 1000;
    const rows: Record<string, unknown>[] = [];
    let offset = 0;
    for (;;) {
      let q = supabase
        .from("customers")
        .select(selectCols)
        .eq("tenant_id", tenantId);

      if (options?.agentId) {
        q = q.or(
          `created_by_field_agent_id.eq.${options.agentId},assigned_field_agent_id.eq.${options.agentId}`
        );
      }

      if (branchId) {
        q = q.eq("home_branch_id", branchId);
      }

      if (options?.status) {
        q = q.eq("status", options.status);
      }

      const { data, error } = await q
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) {
        return { data: null, error };
      }
      const batch = (data ?? []) as unknown as Record<string, unknown>[];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) {
        break;
      }
      offset += PAGE_SIZE;
    }
    return { data: rows, error: null };
  };

  let { data, error } = await loadCustomerPages(includePhotos ? "*" : LIGHT_CUSTOMER_COLUMNS);

  if (
    error &&
    !includePhotos &&
    (isMissingPendingDailyColumn(error.message) ||
      isMissingIdCardTypeColumn(error.message) ||
      isMissingSavingsInitialDepositColumn(error.message) ||
      isMissingSmsAlertsColumn(error.message))
  ) {
    const kycCols = new Set<string>(SIMPLIFIED_KYC_COLUMNS);
    const savingsCols = new Set<string>(SAVINGS_INITIAL_DEPOSIT_COLUMNS);
    const fallbackCols = LIGHT_CUSTOMER_COLUMNS.split(",")
      .filter(
        (col) =>
          !col.startsWith("pending_daily_contribution_") &&
          !kycCols.has(col) &&
          !savingsCols.has(col) &&
          col !== "sms_alerts_enabled"
      )
      .join(",");
    const retry = await loadCustomerPages(fallbackCols);
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    throw new Error(`Failed to list customers: ${error.message}`);
  }

  const customers = (data ?? []).map((row) =>
    mapCustomerRow(row as unknown as Record<string, unknown>)
  );
  const named = await enrichCustomersWithAgentNames(tenantId, customers);
  if (!includeBalances) {
    return named;
  }
  return enrichCustomersWithAccountBalances(tenantId, named);
}



export async function searchActiveCustomers(

  tenantId: string,

  queryText: string,

  agentId?: string

): Promise<Customer[]> {

  const q = queryText.trim().toLowerCase();

  if (!q) {

    return [];

  }

  const all = await listCustomers(tenantId, { agentId, status: "active", light: true });

  return all.filter(

    (c) =>

      c.fullName.toLowerCase().includes(q) ||

      (c.accountNumber?.toLowerCase().includes(q) ?? false) ||

      c.phone.includes(q)

  );

}



export async function getCustomersByIdsLite(
  tenantId: string,
  customerIds: string[]
): Promise<Map<string, Customer>> {
  const uniqueIds = [...new Set(customerIds.filter((id) => Boolean(id && id.trim())))];
  const result = new Map<string, Customer>();
  if (uniqueIds.length === 0) {
    return result;
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const idSet = new Set(uniqueIds);
    for (const customer of getTenantCustomers(tenantId)) {
      if (idSet.has(customer.id)) {
        result.set(customer.id, {
          ...customer,
          photoUrl: undefined,
          idCardPhotoUrl: undefined
        });
      }
    }
    return result;
  }

  const CHUNK = 100;
  let useFallbackCols = false;
  const kycCols = new Set<string>(SIMPLIFIED_KYC_COLUMNS);
  const savingsCols = new Set<string>(SAVINGS_INITIAL_DEPOSIT_COLUMNS);
  const fallbackCols = LIGHT_CUSTOMER_COLUMNS.split(",")
    .filter(
      (col) =>
        !col.startsWith("pending_daily_contribution_") &&
        !kycCols.has(col) &&
        !savingsCols.has(col) &&
        col !== "sms_alerts_enabled"
    )
    .join(",");

  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const slice = uniqueIds.slice(i, i + CHUNK);
    let { data, error } = await supabase
      .from("customers")
      .select(useFallbackCols ? fallbackCols : LIGHT_CUSTOMER_COLUMNS)
      .eq("tenant_id", tenantId)
      .in("id", slice);

    if (
      error &&
      !useFallbackCols &&
      (isMissingPendingDailyColumn(error.message) ||
        isMissingIdCardTypeColumn(error.message) ||
        isMissingSavingsInitialDepositColumn(error.message) ||
        isMissingSmsAlertsColumn(error.message))
    ) {
      useFallbackCols = true;
      const retry = await supabase
        .from("customers")
        .select(fallbackCols)
        .eq("tenant_id", tenantId)
        .in("id", slice);
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      throw new Error(`Failed to bulk fetch customers: ${error.message}`);
    }

    for (const row of data ?? []) {
      const mapped = mapCustomerRow(row as unknown as Record<string, unknown>);
      result.set(mapped.id, mapped);
    }
  }

  return result;
}

export async function getCustomerById(tenantId: string, customerId: string): Promise<Customer | undefined> {

  const supabase = getSupabaseAdminClient();

  if (!supabase) {
    const found = getTenantCustomers(tenantId).find((customer) => customer.id === customerId);
    if (!found) {
      return undefined;
    }
    const [withBalances] = await enrichCustomersWithAccountBalances(tenantId, [found]);
    return withBalances ?? found;
  }



  const { data, error } = await supabase

    .from("customers")

    .select("*")

    .eq("tenant_id", tenantId)

    .eq("id", customerId)

    .maybeSingle();



  if (error) {

    throw new Error(`Failed to fetch customer: ${error.message}`);

  }



  if (!data) {

    return undefined;

  }



  const named = await enrichCustomerWithAgentNames(
    tenantId,
    mapCustomerRow(data as Record<string, unknown>)
  );
  const [withBalances] = await enrichCustomersWithAccountBalances(tenantId, [named]);
  return withBalances ?? named;

}

export async function patchCustomerKycPhotos(
  tenantId: string,
  customerId: string,
  photos: { photoUrl?: string; idCardPhotoUrl?: string }
): Promise<Customer> {
  const customer = await getCustomerById(tenantId, customerId);
  if (!customer) {
    throw new Error("Customer not found");
  }
  const updated = customerSchema.parse({
    ...customer,
    photoUrl: photos.photoUrl ?? customer.photoUrl,
    idCardPhotoUrl: photos.idCardPhotoUrl ?? customer.idCardPhotoUrl
  });

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({
        photo_url: updated.photoUrl ?? null,
        id_card_photo_url: updated.idCardPhotoUrl ?? null
      })
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error) {
      throw new Error(`Failed to update customer photos: ${error.message}`);
    }
  } else {
    const customers = getTenantCustomers(tenantId);
    const idx = customers.findIndex((c) => c.id === customerId);
    if (idx < 0) {
      throw new Error("Customer not found");
    }
    customers[idx] = updated;
    setTenantCustomers(tenantId, customers);
  }

  return enrichCustomerWithAgentNames(tenantId, updated);
}

async function resolveAssignmentRouteId(
  tenantId: string,
  customer: Customer,
  assignedFieldAgentId: string | null,
  explicitRouteId: string | null | undefined
): Promise<string | null> {
  if (explicitRouteId !== undefined) {
    if (explicitRouteId === null) {
      return null;
    }
    const routes = await listFieldRoutes(tenantId);
    const route = routes.find((r) => r.id === explicitRouteId);
    if (!route) {
      throw new Error("Target route not found");
    }
    if (route.branchId !== customer.homeBranchId) {
      throw new Error("Route branch must match the customer's home branch");
    }
    if (route.status !== "active") {
      throw new Error("Target route is inactive");
    }
    if (
      assignedFieldAgentId &&
      route.assignedFieldAgentId &&
      route.assignedFieldAgentId !== assignedFieldAgentId
    ) {
      throw new Error("Target route is assigned to a different field agent");
    }
    return explicitRouteId;
  }

  if (!assignedFieldAgentId) {
    return null;
  }

  const { getTenantRouteSettings } = await import("./routeManagementService.js");
  const settings = await getTenantRouteSettings(tenantId);
  // In manual strategy, omitting routeId preserves the customer's current route without auto-switching.
  if (settings.strategy === "manual") {
    return customer.routeId ?? null;
  }

  const routes = await listFieldRoutes(tenantId);
  const matches = routes.filter(
    (r) =>
      r.status === "active" &&
      r.branchId === customer.homeBranchId &&
      r.assignedFieldAgentId === assignedFieldAgentId
  );
  if (matches.length === 1) {
    return matches[0]!.id;
  }
  if (matches.length === 0) {
    return null;
  }
  // Ambiguous: keep current route only if the new agent owns it; otherwise clear.
  if (customer.routeId && matches.some((r) => r.id === customer.routeId)) {
    return customer.routeId;
  }
  return null;
}

/**
 * Low-level operational assignment updater used by bulk Route Reorganization and route sync.
 * Strictly updates ONLY `assigned_field_agent_id` and `route_id` — NEVER alters
 * `created_by_field_agent_id` or any financial / ledger fields.
 */
export async function setCustomerAssignmentDirect(
  tenantId: string,
  customerId: string,
  assignedFieldAgentId: string | null,
  routeId: string | null
): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({
        assigned_field_agent_id: assignedFieldAgentId,
        route_id: routeId
      })
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error) {
      throw new Error(`Failed to update customer assignment: ${error.message}`);
    }
    return;
  }

  const customers = getTenantCustomers(tenantId);
  const idx = customers.findIndex((c) => c.id === customerId);
  if (idx < 0) {
    throw new Error("Customer not found");
  }
  customers[idx] = customerSchema.parse({
    ...customers[idx]!,
    assignedFieldAgentId: assignedFieldAgentId ?? undefined,
    routeId: routeId ?? undefined
  });
  setTenantCustomers(tenantId, customers);
}

export function clearMemoryCustomers(tenantId?: string): void {
  if (tenantId) {
    setTenantCustomers(tenantId, []);
  }
}

export async function assignCustomerFieldAgent(
  tenantId: string,
  customerId: string,
  input: unknown,
  actorUserId?: string
): Promise<Customer> {
  const { assignedFieldAgentId, routeId: explicitRouteId, reason } =
    assignCustomerFieldAgentSchema.parse(input);

  const customer = await getCustomerById(tenantId, customerId);
  if (!customer) {
    throw new Error("Customer not found");
  }

  if (assignedFieldAgentId) {
    const agents = await listTenantFieldAgents(tenantId);
    const target = agents.find(
      (agent) => agent.userId === assignedFieldAgentId && agent.status === "active"
    );
    if (!target) {
      throw new Error("Target field agent not found or is inactive");
    }
  }

  const nextRouteId = await resolveAssignmentRouteId(
    tenantId,
    customer,
    assignedFieldAgentId,
    explicitRouteId
  );

  const updated = customerSchema.parse({
    ...customer,
    assignedFieldAgentId: assignedFieldAgentId ?? undefined,
    routeId: nextRouteId ?? undefined
  });

  await setCustomerAssignmentDirect(tenantId, customerId, assignedFieldAgentId, nextRouteId);

  const { recordCustomerAssignmentHistory } = await import("./routeManagementService.js");
  await recordCustomerAssignmentHistory([
    {
      tenantId,
      customerId,
      branchId: customer.homeBranchId,
      previousRouteId: customer.routeId ?? null,
      newRouteId: nextRouteId,
      previousFieldAgentId: customer.assignedFieldAgentId ?? null,
      newFieldAgentId: assignedFieldAgentId ?? null,
      changedByUserId: actorUserId ?? "system",
      changeSource: "transfer",
      reason: reason?.trim() || "Customer reassigned"
    }
  ]).catch(() => undefined);

  return enrichCustomerWithAgentNames(tenantId, updated);
}

async function clearCustomerFinancialHistory(tenantId: string, customerId: string): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return;
  }

  // Capture affected collection batch IDs before deleting this customer's lines so parent
  // batch totals stay accurate (and empty draft/pending headers do not linger as ghost batches).
  const { data: affectedLineRows } = await supabase
    .from("field_agent_collection_batch_lines")
    .select("batch_id")
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId);
  const affectedBatchIds = Array.from(
    new Set((affectedLineRows ?? []).map((r) => String(r.batch_id)).filter(Boolean))
  );

  // Delete child rows that hold FK references to customer_transactions(id) first.
  const { error: batchLinesError } = await supabase
    .from("field_agent_collection_batch_lines")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId);
  if (batchLinesError && !isMissingSupabaseResource(batchLinesError.message)) {
    throw new Error(`Failed to clear call-over batch lines: ${batchLinesError.message}`);
  }

  // Recompute remaining totals on each affected batch; remove empty unposted batch headers.
  for (const batchId of affectedBatchIds) {
    const { data: remainingLines } = await supabase
      .from("field_agent_collection_batch_lines")
      .select("amount")
      .eq("batch_id", batchId);
    const remainingCount = remainingLines?.length ?? 0;
    if (remainingCount === 0) {
      await supabase
        .from("field_agent_collection_batches")
        .delete()
        .eq("tenant_id", tenantId)
        .eq("id", batchId)
        .in("status", ["draft", "pending_approval", "rejected"]);
    } else {
      const remainingTotal =
        Math.round(
          (remainingLines ?? []).reduce((sum, row) => sum + Number(row.amount ?? 0), 0) * 100
        ) / 100;
      await supabase
        .from("field_agent_collection_batches")
        .update({
          total_amount: remainingTotal,
          line_count: remainingCount,
          updated_at: new Date().toISOString()
        })
        .eq("tenant_id", tenantId)
        .eq("id", batchId);
    }
  }

  const { error: disclosuresError } = await supabase
    .from("customer_balance_disclosures")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId);
  if (disclosuresError && !isMissingSupabaseResource(disclosuresError.message)) {
    throw new Error(`Failed to clear balance/withdrawal disclosures: ${disclosuresError.message}`);
  }

  const { error: ledgerError } = await supabase
    .from("ledger_entries")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId);
  if (ledgerError) {
    throw new Error(`Failed to clear ledger: ${ledgerError.message}`);
  }

  // Break self-referencing reversal FKs before deleting customer_transactions.
  const { error: unlinkReversalsError } = await supabase
    .from("customer_transactions")
    .update({ reverses_transaction_id: null })
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId)
    .not("reverses_transaction_id", "is", null);
  if (unlinkReversalsError && !isMissingSupabaseResource(unlinkReversalsError.message)) {
    throw new Error(`Failed to unlink reversed transactions: ${unlinkReversalsError.message}`);
  }

  const { error: txError } = await supabase
    .from("customer_transactions")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId);
  if (txError) {
    throw new Error(`Failed to clear transactions: ${txError.message}`);
  }

  // Also clear Susu cycle history so a reset customer starts cleanly on Card #1.
  const { error: unlinkCyclesError } = await supabase
    .from("susu_customer_cycles")
    .update({ rolled_from_cycle_id: null })
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId)
    .not("rolled_from_cycle_id", "is", null);
  if (unlinkCyclesError && !isMissingSupabaseResource(unlinkCyclesError.message)) {
    throw new Error(`Failed to unlink Susu cycles: ${unlinkCyclesError.message}`);
  }

  const { error: cyclesError } = await supabase
    .from("susu_customer_cycles")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId);
  if (cyclesError && !isMissingSupabaseResource(cyclesError.message)) {
    throw new Error(`Failed to clear Susu cycles: ${cyclesError.message}`);
  }
}

const QUALIFYING_TX_TYPES = new Set(["daily_susu", "deposit", "withdrawal"]);

/** Record last qualifying financial activity for inactivity automation. */
export async function touchCustomerQualifyingActivity(
  tenantId: string,
  customerId: string,
  at: Date = new Date()
): Promise<void> {
  const iso = at.toISOString();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({ last_qualifying_activity_at: iso })
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error && !isMissingSupabaseResource(error.message)) {
      console.warn("[customers] failed to touch last activity:", error.message);
    }
    return;
  }
  // In-memory store keeps status only; inactivity job reads transactions there.
}

export async function updateCustomerStatus(
  tenantId: string,
  customerId: string,
  input: unknown
): Promise<Customer> {
  const payload = updateCustomerStatusSchema.parse(input);
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }
  if (
    existing.status === "pending_activation" ||
    existing.status === "rejected"
  ) {
    throw new Error("Use approve/reject for registration status. Status management applies to activated accounts.");
  }

  const nextStatus: AdminManagedCustomerStatus = payload.status;
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const patch: Record<string, unknown> = { status: nextStatus };
    if (nextStatus === "active") {
      patch.last_qualifying_activity_at = new Date().toISOString();
      patch.rejection_reason = null;
    } else if (payload.reason) {
      patch.rejection_reason = payload.reason;
    }
    const { data, error } = await supabase
      .from("customers")
      .update(patch)
      .eq("tenant_id", tenantId)
      .eq("id", customerId)
      .select("*")
      .single();
    if (error || !data) {
      throw new Error(`Failed to update customer status: ${error?.message ?? "unknown"}`);
    }
    return mapCustomerRow(data as Record<string, unknown>);
  }

  const customers = getTenantCustomers(tenantId);
  const idx = customers.findIndex((c) => c.id === customerId);
  if (idx < 0) {
    throw new Error("Customer not found");
  }
  customers[idx] = { ...customers[idx]!, status: nextStatus };
  setTenantCustomers(tenantId, customers);
  return customers[idx]!;
}

/** Turns customer SMS and the monthly SMS fee on or off. Does not post a ledger entry. */
export async function setCustomerSmsAlerts(
  tenantId: string,
  customerId: string,
  input: unknown
): Promise<Customer> {
  const payload = setCustomerSmsAlertsSchema.parse(input);
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }
  if ((existing.smsAlertsEnabled !== false) === payload.enabled) {
    return existing;
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("customers")
      .update({ sms_alerts_enabled: payload.enabled })
      .eq("tenant_id", tenantId)
      .eq("id", customerId)
      .select("*")
      .single();
    if (error || !data) {
      if (error && isMissingSmsAlertsColumn(error.message)) {
        throw new Error("SMS alerts are not available until the latest database migration is applied.");
      }
      throw new Error(`Failed to update SMS alerts: ${error?.message ?? "unknown"}`);
    }
    return enrichCustomerWithAgentNames(tenantId, mapCustomerRow(data as Record<string, unknown>));
  }

  const customers = getTenantCustomers(tenantId);
  const idx = customers.findIndex((c) => c.id === customerId);
  if (idx < 0) {
    throw new Error("Customer not found");
  }
  customers[idx] = { ...customers[idx]!, smsAlertsEnabled: payload.enabled };
  setTenantCustomers(tenantId, customers);
  return customers[idx]!;
}

/**
 * Updates editable customer profile details after creation (personal details, contact info,
 * KYC identity & photos, next of kin, branch, and assigned field agent).
 * Preserves immutable accounting fields (accountNumber, accountType, lockedBalance, status, balances).
 */
export async function updateCustomerDetails(
  tenantId: string,
  customerId: string,
  input: unknown
): Promise<Customer> {
  const payload = updateCustomerDetailsSchema.parse(input);
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }

  const cleanOptional = (val: string | null | undefined, current: string | undefined) => {
    if (val === undefined) return current;
    if (val === null) return undefined;
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  };

  const nextHomeBranchId =
    payload.homeBranchId && payload.homeBranchId !== existing.homeBranchId
      ? await resolveHomeBranchId(tenantId, undefined, payload.homeBranchId)
      : existing.homeBranchId;

  const nextIdCardType =
    payload.idCardType !== undefined ? payload.idCardType : existing.idCardType;
  const nextIdCardNumber = cleanOptional(payload.idCardNumber, existing.idCardNumber);
  const nextKycTier: Customer["kycTier"] =
    nextIdCardType === "no_id_simplified_kyc"
      ? "simplified"
      : nextIdCardType || nextIdCardNumber
        ? "full"
        : existing.kycTier;

  let nextMeba = existing.mebaDaakye;
  if (existing.accountType === "meba_daakye" && payload.mebaDaakye) {
    const merged = mebaDaakyeDetailsSchema.parse({
      ...existing.mebaDaakye,
      ...payload.mebaDaakye,
      guardian: {
        ...existing.mebaDaakye?.guardian,
        ...payload.mebaDaakye.guardian
      }
    });
    const linked = await lookupMebaControllerCustomer(
      tenantId,
      merged.guardian.phone,
      merged.guardian.ghanaCardNumber
    );
    nextMeba = linked
      ? {
          ...merged,
          guardian: {
            ...merged.guardian,
            controllerCustomerId: linked.id,
            fullName: merged.guardian.fullName || linked.fullName
          }
        }
      : merged;
  }

  const nextOfKin =
    existing.accountType === "meba_daakye" && nextMeba
      ? {
          fullName: nextMeba.guardian.fullName,
          phone: nextMeba.guardian.phone,
          location: nextMeba.guardian.location ?? existing.location,
          houseNumber: nextMeba.guardian.houseNumber
        }
      : payload.nextOfKin === undefined
        ? existing.nextOfKin
        : payload.nextOfKin === null
          ? undefined
          : payload.nextOfKin.fullName?.trim() &&
              payload.nextOfKin.phone?.trim() &&
              payload.nextOfKin.location?.trim()
            ? {
                fullName: payload.nextOfKin.fullName.trim(),
                phone: payload.nextOfKin.phone.trim(),
                location: payload.nextOfKin.location.trim(),
                houseNumber: payload.nextOfKin.houseNumber?.trim() || undefined
              }
            : undefined;

  const nextAssignedAgentId =
    payload.assignedFieldAgentId === undefined
      ? existing.assignedFieldAgentId
      : payload.assignedFieldAgentId === null
        ? undefined
        : payload.assignedFieldAgentId;

  const nextCustomer: Customer = customerSchema.parse({
    ...existing,
    fullName: payload.fullName !== undefined ? payload.fullName.trim() : existing.fullName,
    phone: payload.phone !== undefined ? payload.phone.trim() : existing.phone,
    email: cleanOptional(payload.email, existing.email),
    location: payload.location !== undefined ? payload.location.trim() : existing.location,
    houseNumber: cleanOptional(payload.houseNumber, existing.houseNumber),
    dateOfBirth: cleanOptional(payload.dateOfBirth, existing.dateOfBirth),
    occupation: cleanOptional(payload.occupation, existing.occupation),
    nationality: cleanOptional(payload.nationality, existing.nationality),
    idCardType: nextIdCardType,
    idCardNumber: nextIdCardNumber,
    kycTier: nextKycTier,
    photoUrl:
      payload.photoUrl === undefined
        ? existing.photoUrl
        : payload.photoUrl || undefined,
    idCardPhotoUrl:
      payload.idCardPhotoUrl === undefined
        ? existing.idCardPhotoUrl
        : payload.idCardPhotoUrl || undefined,
    nextOfKin,
    mebaDaakye: nextMeba,
    homeBranchId: nextHomeBranchId,
    assignedFieldAgentId: nextAssignedAgentId
  });

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    let dbPatch: Record<string, unknown> = {
      full_name: nextCustomer.fullName,
      phone: nextCustomer.phone,
      email: nextCustomer.email ?? null,
      location: nextCustomer.location ?? null,
      house_number: nextCustomer.houseNumber ?? null,
      date_of_birth: nextCustomer.dateOfBirth ?? null,
      occupation: nextCustomer.occupation ?? null,
      nationality: nextCustomer.nationality ?? null,
      id_card_type: nextCustomer.idCardType ?? null,
      id_card_number: nextCustomer.idCardNumber ?? null,
      kyc_tier: nextCustomer.kycTier ?? "full",
      photo_url: nextCustomer.photoUrl ?? null,
      id_card_photo_url: nextCustomer.idCardPhotoUrl ?? null,
      next_of_kin_name: nextCustomer.nextOfKin?.fullName ?? null,
      next_of_kin_phone: nextCustomer.nextOfKin?.phone ?? null,
      next_of_kin_location: nextCustomer.nextOfKin?.location ?? null,
      next_of_kin_house_number: nextCustomer.nextOfKin?.houseNumber ?? null,
      next_of_kin: kinSummary(nextCustomer.nextOfKin),
      home_branch_id: nextCustomer.homeBranchId,
      assigned_field_agent_id: nextCustomer.assignedFieldAgentId ?? null,
      meba_daakye: nextCustomer.mebaDaakye ?? null
    };

    let { data, error } = await supabase
      .from("customers")
      .update(dbPatch)
      .eq("tenant_id", tenantId)
      .eq("id", customerId)
      .select("*")
      .single();

    if (error && isMissingMebaDaakyeColumn(error.message)) {
      dbPatch = stripMebaDaakyeColumn(dbPatch);
      const retryMeba = await supabase
        .from("customers")
        .update(dbPatch)
        .eq("tenant_id", tenantId)
        .eq("id", customerId)
        .select("*")
        .single();
      data = retryMeba.data;
      error = retryMeba.error;
    }

    if (error && isMissingIdCardTypeColumn(error.message)) {
      dbPatch = stripKycColumns(dbPatch);
      const retry = await supabase
        .from("customers")
        .update(dbPatch)
        .eq("tenant_id", tenantId)
        .eq("id", customerId)
        .select("*")
        .single();
      data = retry.data;
      error = retry.error;
      if (!error) {
        kycMetadataFallback.set(pendingDailyKey(tenantId, customerId), {
          idCardType: nextCustomer.idCardType,
          kycTier: nextCustomer.kycTier,
          nationality: nextCustomer.nationality,
          kycIntroducer: nextCustomer.kycIntroducer,
          kycUpgradedAt: nextCustomer.kycUpgradedAt
        });
      }
    }

    if (error || !data) {
      throw new Error(`Failed to update customer details: ${error?.message ?? "unknown"}`);
    }

    return enrichCustomerWithAgentNames(tenantId, mapCustomerRow(data as Record<string, unknown>));
  }

  const customers = getTenantCustomers(tenantId);
  const idx = customers.findIndex((c) => c.id === customerId);
  if (idx < 0) {
    throw new Error("Customer not found");
  }
  customers[idx] = { ...customers[idx]!, ...nextCustomer };
  setTenantCustomers(tenantId, customers);
  return enrichCustomerWithAgentNames(tenantId, customers[idx]!);
}

function monthsAgoIso(months: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return d.toISOString();
}

/**
 * Apply 12-month INACTIVE / 24-month DORMANT rules from last qualifying activity.
 * Does not override closed, rejected, pending, or suspended accounts.
 * 24-month dormant overrides inactive.
 */
export async function applyCustomerInactivityRules(): Promise<{
  markedInactive: number;
  markedDormant: number;
}> {
  const dormantCutoff = monthsAgoIso(CUSTOMER_DORMANT_AFTER_MONTHS);
  const inactiveCutoff = monthsAgoIso(CUSTOMER_INACTIVE_AFTER_MONTHS);
  const supabase = getSupabaseAdminClient();

  if (!supabase) {
    return { markedInactive: 0, markedDormant: 0 };
  }

  let markedDormant = 0;
  let markedInactive = 0;

  const { data: dormantRows, error: dormantError } = await supabase
    .from("customers")
    .update({ status: "dormant" })
    .in("status", ["active", "inactive"])
    .lt("last_qualifying_activity_at", dormantCutoff)
    .not("last_qualifying_activity_at", "is", null)
    .select("id");

  if (dormantError) {
    if (!isMissingSupabaseResource(dormantError.message)) {
      console.warn("[customers] dormant rule failed:", dormantError.message);
    }
  } else {
    markedDormant = dormantRows?.length ?? 0;
  }

  const { data: inactiveRows, error: inactiveError } = await supabase
    .from("customers")
    .update({ status: "inactive" })
    .eq("status", "active")
    .lt("last_qualifying_activity_at", inactiveCutoff)
    .gte("last_qualifying_activity_at", dormantCutoff)
    .not("last_qualifying_activity_at", "is", null)
    .select("id");

  if (inactiveError) {
    if (!isMissingSupabaseResource(inactiveError.message)) {
      console.warn("[customers] inactive rule failed:", inactiveError.message);
    }
  } else {
    markedInactive = inactiveRows?.length ?? 0;
  }

  return { markedInactive, markedDormant };
}

/** Wipe balances/ledger for trial reuse while keeping the customer profile. */
export async function resetCustomerAccount(tenantId: string, customerId: string): Promise<Customer> {
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }

  await clearCustomerFinancialHistory(tenantId, customerId);

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({
        locked_balance: 0,
        savings_opening_fee_collected: false,
        savings_opening_fee_recovered: 0,
        last_qualifying_activity_at: new Date().toISOString()
      })
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error) {
      throw new Error(`Failed to reset customer: ${error.message}`);
    }
  } else {
    const customers = getTenantCustomers(tenantId);
    const idx = customers.findIndex((c) => c.id === customerId);
    if (idx >= 0) {
      customers[idx] = {
        ...customers[idx]!,
        lockedBalance: 0,
        savingsOpeningFeeCollected: false,
        savingsOpeningFeeRecovered: 0
      };
      setTenantCustomers(tenantId, customers);
    }
  }

  const refreshed = await getCustomerById(tenantId, customerId);
  if (!refreshed) {
    throw new Error("Customer not found after reset");
  }
  return refreshed;
}

/** Permanently delete a customer and related financial history (trial cleanup). */
export async function deleteCustomer(tenantId: string, customerId: string): Promise<void> {
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }

  await clearCustomerFinancialHistory(tenantId, customerId);

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .delete()
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error) {
      throw new Error(`Failed to delete customer: ${error.message}`);
    }
    return;
  }

  setTenantCustomers(
    tenantId,
    getTenantCustomers(tenantId).filter((c) => c.id !== customerId)
  );
}

export async function getPendingDailyContribution(
  tenantId: string,
  customerId: string
): Promise<number | null> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("customers")
      .select("pending_daily_contribution_amount")
      .eq("tenant_id", tenantId)
      .eq("id", customerId)
      .maybeSingle();
    if (!error) {
      const amount = Number(data?.pending_daily_contribution_amount ?? 0);
      return amount > 0 ? Math.round(amount * 100) / 100 : null;
    }
    if (!isMissingPendingDailyColumn(error.message)) {
      throw new Error(`Failed to load scheduled daily Susu rate: ${error.message}`);
    }
  }
  const fallback = pendingDailyContributionFallback.get(pendingDailyKey(tenantId, customerId));
  if (fallback && fallback.amount > 0) {
    return Math.round(fallback.amount * 100) / 100;
  }
  const mem = getTenantCustomers(tenantId).find((c) => c.id === customerId);
  if (mem?.pendingDailyContributionAmount && mem.pendingDailyContributionAmount > 0) {
    return Math.round(mem.pendingDailyContributionAmount * 100) / 100;
  }
  return null;
}

export async function promotePendingDailyContributionToActive(
  tenantId: string,
  customerId: string,
  nextAmount: number
): Promise<void> {
  const rounded = Math.round(Math.max(0, nextAmount) * 100) / 100;
  if (rounded <= 0) {
    return;
  }
  pendingDailyContributionFallback.delete(pendingDailyKey(tenantId, customerId));
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("customers")
      .update({
        daily_contribution_amount: rounded,
        pending_daily_contribution_amount: null,
        pending_daily_contribution_set_at: null,
        pending_daily_contribution_set_by: null
      })
      .eq("tenant_id", tenantId)
      .eq("id", customerId);
    if (error && isMissingPendingDailyColumn(error.message)) {
      await supabase
        .from("customers")
        .update({ daily_contribution_amount: rounded })
        .eq("tenant_id", tenantId)
        .eq("id", customerId);
    } else if (error) {
      throw new Error(`Failed to activate next-card daily Susu rate: ${error.message}`);
    }
    return;
  }

  const customers = getTenantCustomers(tenantId);
  const idx = customers.findIndex((c) => c.id === customerId);
  if (idx >= 0) {
    customers[idx] = {
      ...customers[idx]!,
      dailyContributionAmount: rounded,
      pendingDailyContributionAmount: undefined,
      pendingDailyContributionSetAt: undefined
    };
    setTenantCustomers(tenantId, customers);
  }
}

export type ScheduleNextCardDailySusuResult = {
  customer: Customer;
  appliedImmediately: boolean;
  cancelled: boolean;
  effectiveCardNumber: number;
};

/**
 * Office-side daily Susu rate change (active and pending-approval Susu customers).
 * - If the customer's current Susu card already has contributions recorded, schedules the new
 *   amount on `pending_daily_contribution_amount` so it starts automatically on the next new card
 *   without causing conflicts on the current card.
 * - If the current card has no contributions yet (including never-collected / pending approval),
 *   applies the new amount immediately so the first or upcoming card starts with it.
 */
export async function scheduleNextCardDailySusu(
  tenantId: string,
  customerId: string,
  actorUserId: string,
  input: unknown
): Promise<ScheduleNextCardDailySusuResult> {
  const payload = scheduleNextCardDailySusuSchema.parse(input);
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }
  if (existing.accountType !== "susu") {
    throw new Error("Daily Susu rate changes only apply to Susu accounts");
  }
  if (existing.status !== "active" && existing.status !== "pending_activation") {
    throw new Error(
      "Daily Susu amount can only be changed for active or pending-approval Susu customers"
    );
  }

  const {
    getCustomerSusuCycleSummary,
    lockCurrentOpenCycleRateIfNeeded,
    updateEmptyOpenCycleDailyRate
  } = await import("./susuCycleCommissionService.js");
  const summary = await getCustomerSusuCycleSummary(tenantId, customerId);
  const cards = summary.passbook.cards;
  const activeCard =
    cards.find((c) => c.cycleNumber === summary.passbook.activeCardNumber) ??
    cards[cards.length - 1] ??
    null;

  const hasContributionsOnOpenCard = Boolean(
    activeCard && activeCard.status === "open" && activeCard.grossContributions > 0.005
  );
  const currentCardNumber = activeCard?.cycleNumber ?? 1;
  const nextCardNumber =
    activeCard && (activeCard.status === "matured" || activeCard.status === "closed" || hasContributionsOnOpenCard)
      ? currentCardNumber + 1
      : currentCardNumber;

  const supabase = getSupabaseAdminClient();
  const clearPendingInStore = async () => {
    pendingDailyContributionFallback.delete(pendingDailyKey(tenantId, customerId));
    if (supabase) {
      const { error } = await supabase
        .from("customers")
        .update({
          pending_daily_contribution_amount: null,
          pending_daily_contribution_set_at: null,
          pending_daily_contribution_set_by: null
        })
        .eq("tenant_id", tenantId)
        .eq("id", customerId);
      if (error && !isMissingPendingDailyColumn(error.message)) {
        throw new Error(`Failed to clear scheduled daily Susu change: ${error.message}`);
      }
      return;
    }
    const customers = getTenantCustomers(tenantId);
    const idx = customers.findIndex((c) => c.id === customerId);
    if (idx >= 0) {
      customers[idx] = {
        ...customers[idx]!,
        pendingDailyContributionAmount: undefined,
        pendingDailyContributionSetAt: undefined
      };
      setTenantCustomers(tenantId, customers);
    }
  };

  if (payload.dailyContributionAmount === null) {
    await clearPendingInStore();
    const updated = (await getCustomerById(tenantId, customerId)) ?? existing;
    return {
      customer: updated,
      appliedImmediately: false,
      cancelled: true,
      effectiveCardNumber: nextCardNumber
    };
  }

  const nextAmount = Math.round(payload.dailyContributionAmount * 100) / 100;
  if (Math.abs(nextAmount - existing.dailyContributionAmount) < 0.005) {
    await clearPendingInStore();
    const updated = (await getCustomerById(tenantId, customerId)) ?? existing;
    return {
      customer: updated,
      appliedImmediately: false,
      cancelled: true,
      effectiveCardNumber: nextCardNumber
    };
  }

  if (hasContributionsOnOpenCard) {
    // Lock the current in-progress card's rate on a persisted cycle row if none exists yet
    // so historical Page #1 boxes never shift once the next card promotes the new rate.
    await lockCurrentOpenCycleRateIfNeeded({
      context: { userId: actorUserId, tenantId, role: "admin" },
      customerId,
      branchId: existing.homeBranchId,
      dailyContributionAmount: existing.dailyContributionAmount,
      activeCard: activeCard!
    });

    const now = new Date().toISOString();
    if (supabase) {
      const { error } = await supabase
        .from("customers")
        .update({
          pending_daily_contribution_amount: nextAmount,
          pending_daily_contribution_set_at: now,
          pending_daily_contribution_set_by: actorUserId
        })
        .eq("tenant_id", tenantId)
        .eq("id", customerId);
      if (error) {
        if (isMissingPendingDailyColumn(error.message)) {
          pendingDailyContributionFallback.set(pendingDailyKey(tenantId, customerId), {
            amount: nextAmount,
            setAt: now
          });
        } else {
          throw new Error(`Failed to schedule next-card daily Susu rate: ${error.message}`);
        }
      }
    } else {
      pendingDailyContributionFallback.set(pendingDailyKey(tenantId, customerId), {
        amount: nextAmount,
        setAt: now
      });
      const customers = getTenantCustomers(tenantId);
      const idx = customers.findIndex((c) => c.id === customerId);
      if (idx >= 0) {
        customers[idx] = {
          ...customers[idx]!,
          pendingDailyContributionAmount: nextAmount,
          pendingDailyContributionSetAt: now
        };
        setTenantCustomers(tenantId, customers);
      }
    }

    const updated = (await getCustomerById(tenantId, customerId)) ?? {
      ...existing,
      pendingDailyContributionAmount: nextAmount,
      pendingDailyContributionSetAt: now
    };
    return {
      customer: updated,
      appliedImmediately: false,
      cancelled: false,
      effectiveCardNumber: currentCardNumber + 1
    };
  }

  // No collections recorded on the active card yet (or previous card is already completed/closed):
  // apply immediately so the upcoming card opens at the new amount with zero conflict.
  await promotePendingDailyContributionToActive(tenantId, customerId, nextAmount);
  await updateEmptyOpenCycleDailyRate(tenantId, customerId, nextAmount);
  const updated = (await getCustomerById(tenantId, customerId)) ?? {
    ...existing,
    dailyContributionAmount: nextAmount,
    pendingDailyContributionAmount: undefined,
    pendingDailyContributionSetAt: undefined
  };
  return {
    customer: updated,
    appliedImmediately: true,
    cancelled: false,
    effectiveCardNumber: nextCardNumber
  };
}

/** Upgrade a Tier 1 Simplified KYC customer to Full KYC once they provide a valid national/foreign ID. */
export async function upgradeCustomerToFullKyc(
  tenantId: string,
  customerId: string,
  input: unknown
): Promise<Customer> {
  const payload = upgradeCustomerKycSchema.parse(input);
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }

  const now = new Date().toISOString();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const updatePatch: Record<string, unknown> = {
      id_card_type: payload.idCardType,
      id_card_number: payload.idCardNumber.trim(),
      kyc_tier: "full",
      kyc_upgraded_at: now,
      ...(payload.idCardPhotoUrl ? { id_card_photo_url: payload.idCardPhotoUrl } : {})
    };
    let { error } = await supabase
      .from("customers")
      .update(updatePatch)
      .eq("tenant_id", tenantId)
      .eq("id", customerId);

    if (error && isMissingIdCardTypeColumn(error.message)) {
      const minimalPatch: Record<string, unknown> = {
        id_card_number: payload.idCardNumber.trim(),
        ...(payload.idCardPhotoUrl ? { id_card_photo_url: payload.idCardPhotoUrl } : {})
      };
      const retry = await supabase
        .from("customers")
        .update(minimalPatch)
        .eq("tenant_id", tenantId)
        .eq("id", customerId);
      error = retry.error;
      if (!error) {
        kycMetadataFallback.set(pendingDailyKey(tenantId, customerId), {
          idCardType: payload.idCardType,
          kycTier: "full",
          nationality: existing.nationality,
          kycIntroducer: existing.kycIntroducer,
          kycUpgradedAt: now
        });
      }
    }
    if (error) {
      throw new Error(`Failed to upgrade customer KYC: ${error.message}`);
    }
  } else {
    const customers = getTenantCustomers(tenantId);
    const idx = customers.findIndex((c) => c.id === customerId);
    if (idx >= 0) {
      customers[idx] = {
        ...customers[idx]!,
        idCardType: payload.idCardType,
        idCardNumber: payload.idCardNumber.trim(),
        kycTier: "full",
        kycUpgradedAt: now,
        ...(payload.idCardPhotoUrl ? { idCardPhotoUrl: payload.idCardPhotoUrl } : {})
      };
      setTenantCustomers(tenantId, customers);
    }
  }

  const updated = (await getCustomerById(tenantId, customerId)) ?? {
    ...existing,
    idCardType: payload.idCardType,
    idCardNumber: payload.idCardNumber.trim(),
    kycTier: "full" as const,
    kycUpgradedAt: now,
    ...(payload.idCardPhotoUrl ? { idCardPhotoUrl: payload.idCardPhotoUrl } : {})
  };
  return updated;
}

export async function transitionMebaDaakyeToAdult(
  tenantId: string,
  customerId: string,
  actorUserId: string
): Promise<Customer> {
  const existing = await getCustomerById(tenantId, customerId);
  if (!existing) {
    throw new Error("Customer not found");
  }
  if (!isMebaDaakyeAccount(existing.accountType) || !existing.mebaDaakye) {
    throw new Error("This is not a Meba Daakye account.");
  }
  if (existing.mebaDaakye.transitionedAt) {
    return existing;
  }
  if (isMebaMinor(existing.dateOfBirth)) {
    throw new Error(
      `Meba Daakye stays locked until the child is ${MEBA_DAAKYE_ADULT_AGE}. Record an emergency withdrawal if policy allows an earlier payout.`
    );
  }
  const nextDetails: MebaDaakyeDetails = {
    ...existing.mebaDaakye,
    transitionedAt: new Date().toISOString(),
    transitionedByUserId: actorUserId
  };
  await persistMebaDaakyeDetails(tenantId, customerId, nextDetails);
  return (await getCustomerById(tenantId, customerId)) ?? { ...existing, mebaDaakye: nextDetails };
}

export async function prepareMebaEmergencyWithdrawal(
  tenantId: string,
  customerId: string,
  amount: number
): Promise<{ customer: Customer; maxAmount: number }> {
  const customer = await getCustomerById(tenantId, customerId);
  if (!customer) {
    throw new Error("Customer not found");
  }
  if (!isMebaDaakyeAccount(customer.accountType) || !customer.mebaDaakye) {
    throw new Error("Emergency withdrawals are only for Meba Daakye accounts.");
  }
  const policy = resolveMebaPolicyFromDetails(customer.mebaDaakye);
  if (!policy.emergencyWithdrawalsEnabled) {
    throw new Error("Emergency withdrawals are turned off for this company's Meba Daakye policy.");
  }
  const ledger = await computeCustomerBalance(tenantId, customerId);
  const maxAmount = Math.round(((Math.max(0, ledger) * policy.emergencyMaxPercent) / 100) * 100) / 100;
  if (amount > maxAmount + 0.001) {
    throw new Error(
      `Emergency payout cannot exceed GHS ${formatAccountAmount(maxAmount)} (${policy.emergencyMaxPercent}% of the child account).`
    );
  }
  return { customer, maxAmount };
}

export { QUALIFYING_TX_TYPES };


