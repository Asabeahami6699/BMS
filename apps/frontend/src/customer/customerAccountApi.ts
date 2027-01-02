import type {
  CustomerAccountChoice,
  CustomerAccountHome,
  CustomerAccountLoanPortal,
  CustomerAccountLoanRequest,
  CustomerAccountLoanSummary,
  CustomerAccountLoginStartResult,
  CustomerAccountMomoLookupResult,
  CustomerAccountMomoNetwork,
  CustomerAccountNotification,
  CustomerAccountPublicStatus,
  CustomerAccountSecurityQuestionId,
  CustomerAccountStatementLine,
  CustomerAccountWithdrawal,
  SusuCustomerCycleSummary
} from "@bms/shared";
import { API_BASE_URL } from "../app/api";
import { toUserFacingError } from "../lib/networkError";

const TOKEN_KEY = "bms.customer-account.token";
const SUBDOMAIN_KEY = "bms.customer-account.subdomain";

export function readCustomerAccountToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function writeCustomerAccountToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_KEY, token);
    } else {
      sessionStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

export function readCustomerAccountSubdomain(): string | null {
  try {
    return sessionStorage.getItem(SUBDOMAIN_KEY);
  } catch {
    return null;
  }
}

export function writeCustomerAccountSubdomain(subdomain: string | null): void {
  try {
    if (subdomain) {
      sessionStorage.setItem(SUBDOMAIN_KEY, subdomain);
    } else {
      sessionStorage.removeItem(SUBDOMAIN_KEY);
    }
  } catch {
    // ignore storage failures
  }
}

async function customerFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = readCustomerAccountToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {})
    }
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) {
    throw new Error(toUserFacingError(new Error(body.error ?? `Request failed (${response.status})`), "Request failed"));
  }
  return body;
}

export async function getCustomerAccountStatus(subdomain: string): Promise<CustomerAccountPublicStatus> {
  return customerFetch(`/api/v1/public/customer-account/status?subdomain=${encodeURIComponent(subdomain)}`);
}

export async function startCustomerAccountLogin(
  subdomain: string,
  phone: string
): Promise<CustomerAccountLoginStartResult> {
  return customerFetch("/api/v1/public/customer-account/login/start", {
    method: "POST",
    body: JSON.stringify({ subdomain, phone })
  });
}

export async function loginCustomerAccountWithPin(
  subdomain: string,
  phone: string,
  pin: string,
  customerId?: string
): Promise<{ token: string; customer: CustomerAccountHome }> {
  return customerFetch("/api/v1/public/customer-account/login/pin", {
    method: "POST",
    body: JSON.stringify({ subdomain, phone, pin, customerId })
  });
}

export async function startCustomerAccountPinRecoveryLogin(
  subdomain: string,
  phone: string,
  customerId: string
): Promise<{ question: string; pinLocked: boolean; securityLocked: boolean }> {
  return customerFetch("/api/v1/public/customer-account/login/recover/start", {
    method: "POST",
    body: JSON.stringify({ subdomain, phone, customerId })
  });
}

export async function recoverCustomerAccountPinLogin(input: {
  subdomain: string;
  phone: string;
  customerId: string;
  securityAnswer: string;
  pin: string;
  confirmPin: string;
}): Promise<{ token: string; customer: CustomerAccountHome }> {
  return customerFetch("/api/v1/public/customer-account/login/recover", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function requestCustomerAccountOtp(subdomain: string, phone: string): Promise<{
  message: string;
  devCode?: string;
}> {
  return customerFetch("/api/v1/public/customer-account/otp/request", {
    method: "POST",
    body: JSON.stringify({ subdomain, phone })
  });
}

export async function verifyCustomerAccountOtp(
  subdomain: string,
  phone: string,
  code: string
): Promise<
  | { token: string; customer: CustomerAccountHome }
  | { needsAccountChoice: true; choiceToken: string; accounts: CustomerAccountChoice[] }
> {
  return customerFetch("/api/v1/public/customer-account/otp/verify", {
    method: "POST",
    body: JSON.stringify({ subdomain, phone, code })
  });
}

export async function selectCustomerAccount(
  choiceToken: string,
  customerId: string
): Promise<{ token: string; customer: CustomerAccountHome }> {
  return customerFetch("/api/v1/public/customer-account/select", {
    method: "POST",
    body: JSON.stringify({ choiceToken, customerId })
  });
}

export async function switchCustomerAccount(customerId: string): Promise<CustomerAccountHome> {
  return customerFetch("/api/v1/public/customer-account/switch", {
    method: "POST",
    body: JSON.stringify({ customerId })
  });
}

export async function logoutCustomerAccount(): Promise<void> {
  try {
    await customerFetch("/api/v1/public/customer-account/logout", { method: "POST" });
  } catch {
    // still clear local session
  }
  writeCustomerAccountToken(null);
}

export async function getCustomerAccountHome(): Promise<CustomerAccountHome> {
  return customerFetch("/api/v1/public/customer-account/me");
}

export async function getCustomerAccountStatement(): Promise<CustomerAccountStatementLine[]> {
  return customerFetch("/api/v1/public/customer-account/statement");
}

export async function getCustomerAccountPassbook(): Promise<{
  accountType?: string;
  susu?: SusuCustomerCycleSummary;
  statement: CustomerAccountStatementLine[];
  amountsVisible?: boolean;
}> {
  return customerFetch("/api/v1/public/customer-account/passbook");
}

export async function setupCustomerAccountPin(
  pin: string,
  confirmPin: string,
  securityQuestion: CustomerAccountSecurityQuestionId,
  securityAnswer: string
): Promise<CustomerAccountHome> {
  return customerFetch("/api/v1/public/customer-account/pin/setup", {
    method: "POST",
    body: JSON.stringify({ pin, confirmPin, securityQuestion, securityAnswer })
  });
}

export async function setupCustomerAccountSecurityQuestion(
  securityQuestion: CustomerAccountSecurityQuestionId,
  securityAnswer: string
): Promise<CustomerAccountHome> {
  return customerFetch("/api/v1/public/customer-account/pin/security", {
    method: "POST",
    body: JSON.stringify({ securityQuestion, securityAnswer })
  });
}

export async function unlockCustomerAccountPin(
  pin: string,
  scope: "balance" | "amounts"
): Promise<CustomerAccountHome> {
  return customerFetch("/api/v1/public/customer-account/pin/unlock", {
    method: "POST",
    body: JSON.stringify({ pin, scope })
  });
}

export async function lockCustomerAccountBalance(): Promise<CustomerAccountHome> {
  return customerFetch("/api/v1/public/customer-account/pin/lock-balance", {
    method: "POST"
  });
}

export async function changeCustomerAccountPin(
  currentPin: string,
  pin: string,
  confirmPin: string
): Promise<void> {
  await customerFetch("/api/v1/public/customer-account/pin/change", {
    method: "POST",
    body: JSON.stringify({ currentPin, pin, confirmPin })
  });
}

export async function startCustomerAccountPinRecovery(): Promise<{
  question: string;
  pinLocked: boolean;
  securityLocked: boolean;
}> {
  return customerFetch("/api/v1/public/customer-account/pin/recover/start", { method: "POST" });
}

export async function recoverCustomerAccountPin(
  securityAnswer: string,
  pin: string,
  confirmPin: string
): Promise<CustomerAccountHome> {
  return customerFetch("/api/v1/public/customer-account/pin/recover", {
    method: "POST",
    body: JSON.stringify({ securityAnswer, pin, confirmPin })
  });
}

export async function listCustomerAccountWithdrawals(): Promise<CustomerAccountWithdrawal[]> {
  return customerFetch("/api/v1/public/customer-account/withdrawals");
}

export async function requestCustomerAccountWithdrawal(input: {
  pin: string;
  amount: number;
  fulfillmentMode: "next_day_cash" | "momo";
  momoNumber?: string;
  momoNetwork?: CustomerAccountMomoNetwork;
  momoAccountName?: string;
}): Promise<CustomerAccountWithdrawal> {
  return customerFetch("/api/v1/public/customer-account/withdrawals", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function cancelCustomerAccountWithdrawal(
  id: string,
  pin: string
): Promise<CustomerAccountWithdrawal> {
  return customerFetch(`/api/v1/public/customer-account/withdrawals/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ pin })
  });
}

export async function lookupCustomerAccountMomo(
  phone: string,
  network: CustomerAccountMomoNetwork
): Promise<CustomerAccountMomoLookupResult> {
  return customerFetch("/api/v1/public/customer-account/momo-lookup", {
    method: "POST",
    body: JSON.stringify({ phone, network })
  });
}

export async function getCustomerAccountLoanPortal(): Promise<CustomerAccountLoanPortal> {
  return customerFetch("/api/v1/public/customer-account/loans");
}

export async function requestCustomerAccountLoan(
  input: CustomerAccountLoanRequest
): Promise<CustomerAccountLoanSummary> {
  return customerFetch("/api/v1/public/customer-account/loans", {
    method: "POST",
    body: JSON.stringify(input)
  });
}

export async function listCustomerAccountNotifications(): Promise<CustomerAccountNotification[]> {
  return customerFetch("/api/v1/public/customer-account/notifications");
}

export async function markCustomerAccountNotificationsRead(
  id?: string
): Promise<CustomerAccountNotification[]> {
  return customerFetch("/api/v1/public/customer-account/notifications/read", {
    method: "POST",
    body: JSON.stringify(id ? { id } : {})
  });
}
