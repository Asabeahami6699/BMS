import {
  CUSTOMER_APP_REQUESTER_ID,
  customerAccountLoanRequestSchema,
  type CustomerAccountLoanPortal,
  type CustomerAccountLoanSummary
} from "@bms/shared";
import { getCustomerById } from "./customerService.js";
import type { CustomerAccountSession } from "./customerAccountService.js";
import { isCustomerAccountEnabled } from "./customerAccountService.js";
import { evaluateCustomerLoanQualification } from "./loanQualificationService.js";
import {
  createLoanApplication,
  listLoanApplications,
  listLoanProducts
} from "./loanService.js";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { isSusuLoanBridgeActive } from "./susuLoanBridgeService.js";
import { notifyCustomerAccount } from "./customerAccountWithdrawalService.js";
import { notifyTenantStaff } from "./notificationService.js";
import { verifyCustomerAccountPin } from "./customerAccountPinService.js";

function toSummary(row: {
  id: string;
  productName?: string;
  principalAmount: number;
  status: string;
  appliedAt: string;
  rejectionReason?: string;
  outstandingPrincipal?: number;
}): CustomerAccountLoanSummary {
  return {
    id: row.id,
    productName: row.productName,
    principalAmount: row.principalAmount,
    status: row.status,
    appliedAt: row.appliedAt,
    rejectionReason: row.rejectionReason,
    outstandingPrincipal: row.outstandingPrincipal
  };
}

function openLoan(status: string): boolean {
  return status === "pending_approval" || status === "approved" || status === "disbursed";
}

async function listCustomerLoanSummaries(
  tenantId: string,
  customerId: string
): Promise<CustomerAccountLoanSummary[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return (await listLoanApplications(tenantId))
      .filter((row) => row.customerId === customerId)
      .map(toSummary);
  }
  const { data, error } = await supabase
    .from("loan_applications")
    .select("id, principal_amount, status, applied_at, rejection_reason, outstanding_principal, product_id")
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId)
    .order("applied_at", { ascending: false });
  if (error) {
    return (await listLoanApplications(tenantId))
      .filter((row) => row.customerId === customerId)
      .map(toSummary);
  }
  const products = await listLoanProducts(tenantId).catch(() => []);
  const productNames = new Map(products.map((product) => [product.id, product.name]));
  return (data ?? []).map((row) =>
    toSummary({
      id: String(row.id),
      productName: productNames.get(String(row.product_id)),
      principalAmount: Number(row.principal_amount ?? 0),
      status: String(row.status ?? ""),
      appliedAt: String(row.applied_at ?? ""),
      rejectionReason: row.rejection_reason != null ? String(row.rejection_reason) : undefined,
      outstandingPrincipal: Number(row.outstanding_principal ?? 0)
    })
  );
}

export async function getCustomerAccountLoanHomeBits(
  tenantId: string,
  customerId: string
): Promise<{
  loanRequestEnabled: boolean;
  loanQualified: boolean;
  loanSuggestedMaxGhs: number | null;
  pendingLoan: CustomerAccountLoanSummary | null;
}> {
  const enabled = (await isCustomerAccountEnabled(tenantId)) && (await isSusuLoanBridgeActive(tenantId));
  if (!enabled) {
    return {
      loanRequestEnabled: false,
      loanQualified: false,
      loanSuggestedMaxGhs: null,
      pendingLoan: null
    };
  }
  const [qualification, applications] = await Promise.all([
    evaluateCustomerLoanQualification(tenantId, customerId),
    listCustomerLoanSummaries(tenantId, customerId)
  ]);
  const pending = applications.find((row) => openLoan(row.status)) ?? null;
  return {
    loanRequestEnabled: qualification.qualified || Boolean(pending),
    loanQualified: qualification.qualified,
    loanSuggestedMaxGhs: qualification.qualified ? qualification.suggestedMaxLoanGhs : null,
    pendingLoan: pending
  };
}

export async function getCustomerAccountLoanPortal(
  session: CustomerAccountSession
): Promise<CustomerAccountLoanPortal> {
  const bits = await getCustomerAccountLoanHomeBits(session.tenantId, session.customerId);
  const customer = await getCustomerById(session.tenantId, session.customerId);
  const qualification = bits.loanRequestEnabled
    ? await evaluateCustomerLoanQualification(session.tenantId, session.customerId)
    : null;
  const products = bits.loanRequestEnabled
    ? (await listLoanProducts(session.tenantId)).filter(
        (product) => product.status === "active" && (product.loanType ?? "individual") === "individual"
      )
    : [];
  const applications = bits.loanRequestEnabled
    ? await listCustomerLoanSummaries(session.tenantId, session.customerId)
    : [];
  return {
    enabled: bits.loanRequestEnabled,
    qualified: bits.loanQualified,
    kycReady: customer?.kycTier !== "simplified",
    suggestedMaxLoanGhs: qualification?.suggestedMaxLoanGhs ?? 0,
    reasons: qualification?.reasons ?? [],
    products: products.map((product) => ({
      id: product.id,
      name: product.name,
      minAmount: product.minAmount,
      maxAmount: product.maxAmount,
      interestRatePercent: product.interestRatePercent,
      termMonths: product.termMonths,
      repaymentFrequency: product.repaymentFrequency
    })),
    applications
  };
}

export async function requestCustomerAccountLoan(
  session: CustomerAccountSession,
  input: unknown
): Promise<CustomerAccountLoanSummary> {
  const payload = customerAccountLoanRequestSchema.parse(input);
  await verifyCustomerAccountPin(session, payload.pin);
  const bits = await getCustomerAccountLoanHomeBits(session.tenantId, session.customerId);
  if (!bits.loanQualified) {
    throw new Error("This account does not qualify for a loan yet.");
  }
  if (bits.pendingLoan) {
    throw new Error("You already have a loan request in progress.");
  }
  const customer = await getCustomerById(session.tenantId, session.customerId);
  if (!customer || customer.status !== "active") {
    throw new Error("Account is not available.");
  }
  if (customer.kycTier === "simplified") {
    throw new Error("Loans need Full KYC. Visit the office to upgrade this account.");
  }
  if (!customer.homeBranchId) {
    throw new Error("This account has no home branch. Visit the office to apply.");
  }
  if (bits.loanSuggestedMaxGhs != null && payload.principalAmount > bits.loanSuggestedMaxGhs) {
    throw new Error(`Amount cannot exceed GHS ${bits.loanSuggestedMaxGhs.toFixed(2)} for this account.`);
  }
  const created = await createLoanApplication(
    {
      tenantId: session.tenantId,
      userId: CUSTOMER_APP_REQUESTER_ID,
      role: "admin",
      scopeType: "head_office"
    },
    {
      customerId: session.customerId,
      productId: payload.productId,
      branchId: customer.homeBranchId,
      principalAmount: payload.principalAmount,
      loanPurpose: payload.loanPurpose,
      loanPurposeOther: payload.loanPurposeOther,
      sourceOfIncome: payload.sourceOfIncome,
      sourceOfIncomeOther: payload.sourceOfIncomeOther,
      occupation: payload.occupation,
      monthlyIncome: payload.monthlyIncome,
      guarantor: payload.guarantor,
      applicationNotes: "Requested from the customer app"
    }
  );
  await notifyCustomerAccount({
    tenantId: session.tenantId,
    customerId: session.customerId,
    kind: "loan_submitted",
    title: "Loan request received",
    body: `Your loan request for GHS ${created.principalAmount.toFixed(2)} is waiting for office review.`
  });
  await notifyTenantStaff({
    tenantId: session.tenantId,
    roles: ["admin", "coordinator"],
    kind: "loan_application_pending",
    title: "Customer loan request",
    body: `${customer.fullName} requested GHS ${created.principalAmount.toFixed(2)} from the customer app.`,
    customerId: customer.id
  }).catch(() => undefined);
  return toSummary(created);
}

export async function notifyCustomerLoanProgress(input: {
  tenantId: string;
  customerId: string;
  kind: string;
  title: string;
  body: string;
}): Promise<void> {
  if (!(await isCustomerAccountEnabled(input.tenantId))) {
    return;
  }
  await notifyCustomerAccount(input).catch(() => undefined);
}
