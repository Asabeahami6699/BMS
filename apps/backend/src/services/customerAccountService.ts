import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  customerAccountActivityLabel,
  ledgerDisplayReason,
  normalizeGhanaPhone,
  type CustomerAccountChoice,
  type CustomerAccountHome,
  type CustomerAccountLoginStartResult,
  type CustomerAccountPublicStatus,
  type CustomerAccountStatementLine,
  type SusuCustomerCycleSummary
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { env, hasArkeselSmsConfig } from "../config/env.js";
import { sendArkeselSms } from "./arkeselSmsProvider.js";
import { listBranches } from "./branchService.js";
import { getCustomerById, getCustomerWithdrawableBalance, listCustomers } from "./customerService.js";
import { computeCustomerBalance, getCustomerLedger } from "./ledgerService.js";
import { getCustomerSusuCycleSummary } from "./susuCycleCommissionService.js";
import { getCompanyProfile } from "./tenantProfileService.js";
import { findTenantBySubdomain } from "./tenantHostService.js";
import { getTenantSmsSettings } from "./tenantSmsSettingsService.js";

const OTP_TTL_MS = 5 * 60_000;
const CHOICE_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 12 * 60 * 60_000;
const MAX_OTP_ATTEMPTS = 3;
const GENERIC_OTP_MESSAGE = "If this phone is registered, a code was sent.";

type MemoryOtp = {
  tenantId: string;
  phone: string;
  codeHash: string;
  attempts: number;
  expiresAt: number;
  consumedAt?: number;
};

type MemoryChoice = {
  tenantId: string;
  phone: string;
  tokenHash: string;
  customerIds: string[];
  expiresAt: number;
  consumedAt?: number;
};

type MemorySession = {
  tenantId: string;
  customerId: string;
  phone: string;
  tokenHash: string;
  expiresAt: number;
  createdAt: number;
  revokedAt?: number;
  balanceUnlockedUntil?: number;
  amountsUnlockedUntil?: number;
};

const memoryOtps: MemoryOtp[] = [];
const memoryChoices: MemoryChoice[] = [];
const memorySessions: MemorySession[] = [];
const memoryEnabled = new Map<string, boolean>();

export type CustomerAccountSession = {
  tenantId: string;
  customerId: string;
  phone: string;
  tokenHash: string;
  balanceUnlockedUntil: number | null;
  amountsUnlockedUntil: number | null;
};

export function customerAccountUnlockActive(until: number | null | undefined): boolean {
  return Boolean(until && until > Date.now());
}

function sessionSecret(): string {
  return env.SUPABASE_JWT_SECRET || env.PASSWORD_REF_ENCRYPTION_KEY || "dev-customer-account-secret";
}

function hashValue(value: string): string {
  return createHash("sha256").update(`${sessionSecret()}:${value}`).digest("hex");
}

function hashesMatch(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function randomToken(): string {
  return randomBytes(32).toString("hex");
}

function randomOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

function isTestRuntime(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === "test";
}

function isDevOtpRevealAllowed(): boolean {
  return isTestRuntime() || (process.env.NODE_ENV !== "production" && !hasArkeselSmsConfig());
}

function shouldSendOtpSms(): boolean {
  return hasArkeselSmsConfig() && !isTestRuntime();
}

const memoryWithdrawalEnabled = new Map<string, boolean>();

export function setCustomerAccountEnabledForTests(tenantId: string, enabled: boolean): void {
  memoryEnabled.set(tenantId, enabled);
}

export function setCustomerWithdrawalEnabledForTests(tenantId: string, enabled: boolean): void {
  memoryWithdrawalEnabled.set(tenantId, enabled);
}

export async function isCustomerWithdrawalEnabled(tenantId: string): Promise<boolean> {
  if (!(await isCustomerAccountEnabled(tenantId))) {
    return false;
  }
  if (memoryWithdrawalEnabled.has(tenantId)) {
    return Boolean(memoryWithdrawalEnabled.get(tenantId));
  }
  const profile = await getCompanyProfile(tenantId);
  return Boolean(profile.customerWithdrawalEnabled);
}

export async function isCustomerAccountEnabled(tenantId: string): Promise<boolean> {
  if (memoryEnabled.has(tenantId)) {
    return Boolean(memoryEnabled.get(tenantId));
  }
  const profile = await getCompanyProfile(tenantId);
  return Boolean(profile.customerAccountEnabled);
}

async function resolveEnabledTenant(subdomain: string) {
  const tenant = await findTenantBySubdomain(subdomain);
  if (!tenant || tenant.subscriptionStatus === "inactive") {
    throw new Error("This company address is not set up yet.");
  }
  const enabled = await isCustomerAccountEnabled(tenant.id);
  if (!enabled) {
    throw new Error("Customer account access is not enabled for this company.");
  }
  return tenant;
}

export async function getCustomerAccountPublicStatus(
  subdomain: string
): Promise<CustomerAccountPublicStatus> {
  const tenant = await findTenantBySubdomain(subdomain);
  if (!tenant) {
    throw new Error("This company address is not set up yet.");
  }
  const enabled =
    tenant.subscriptionStatus !== "inactive" && (await isCustomerAccountEnabled(tenant.id));
  let officePhone: string | undefined;
  let officeAddress: string | undefined;
  try {
    const profile = await getCompanyProfile(tenant.id);
    officePhone = profile.phone || profile.ownerAlertPhone;
    officeAddress = profile.address;
  } catch {
    officePhone = undefined;
    officeAddress = undefined;
  }
  return {
    enabled,
    withdrawalEnabled: enabled && (await isCustomerWithdrawalEnabled(tenant.id)),
    name: tenant.name,
    subdomain: tenant.subdomain,
    logoUrl: tenant.logoUrl,
    brandColor: tenant.brandColor,
    tenantId: tenant.id,
    officePhone,
    officeAddress
  };
}

function phoneKey(raw: string): string {
  const normalized = normalizeGhanaPhone(raw);
  if (!normalized) {
    throw new Error("Enter a valid Ghana phone number.");
  }
  return normalized;
}

function phonesMatch(stored: string | undefined, normalized: string): boolean {
  const other = stored ? normalizeGhanaPhone(stored) : null;
  return Boolean(other && other === normalized);
}

async function findAccountsForPhone(tenantId: string, phone: string): Promise<CustomerAccountChoice[]> {
  const last9 = phone.slice(-9);
  const supabase = getSupabaseAdminClient();
  let rows: Array<{
    id: string;
    fullName: string;
    phone: string;
    accountNumber?: string;
    accountType?: string;
    status: string;
  }> = [];

  if (supabase) {
    const { data, error } = await supabase
      .from("customers")
      .select("id, full_name, phone, account_number, account_type, status")
      .eq("tenant_id", tenantId)
      .ilike("phone", `%${last9}`);
    if (error) {
      throw new Error(`Failed to look up customer phone: ${error.message}`);
    }
    rows = (data ?? []).map((row) => ({
      id: String(row.id),
      fullName: String(row.full_name ?? ""),
      phone: String(row.phone ?? ""),
      accountNumber: row.account_number ? String(row.account_number) : undefined,
      accountType: row.account_type ? String(row.account_type) : undefined,
      status: String(row.status ?? "")
    }));
  } else {
    const customers = await listCustomers(tenantId, { light: true, includeBalances: false });
    rows = customers.map((customer) => ({
      id: customer.id,
      fullName: customer.fullName,
      phone: customer.phone,
      accountNumber: customer.accountNumber,
      accountType: customer.accountType,
      status: customer.status
    }));
  }

  return rows
    .filter(
      (row) =>
        phonesMatch(row.phone, phone) && (row.status === "active" || row.status === "dormant")
    )
    .map((row) => ({
      id: row.id,
      fullName: row.fullName,
      accountNumber: row.accountNumber,
      accountType: row.accountType
    }));
}

async function storeOtp(tenantId: string, phone: string, codeHash: string, expiresAt: Date): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memoryOtps.push({
      tenantId,
      phone,
      codeHash,
      attempts: 0,
      expiresAt: expiresAt.getTime()
    });
    return;
  }
  const { error } = await supabase.from("customer_account_otps").insert({
    tenant_id: tenantId,
    phone_normalized: phone,
    code_hash: codeHash,
    expires_at: expiresAt.toISOString()
  });
  if (error) {
    throw new Error(
      /customer_account_otps|does not exist|schema cache/i.test(error.message)
        ? "Customer account storage is not ready. Apply migration 132_customer_account_portal.sql in Supabase, then try again."
        : `Failed to save sign-in code: ${error.message}`
    );
  }
}

async function loadLatestOtp(tenantId: string, phone: string) {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return [...memoryOtps]
      .reverse()
      .find((row) => row.tenantId === tenantId && row.phone === phone && !row.consumedAt);
  }
  const { data, error } = await supabase
    .from("customer_account_otps")
    .select("id, code_hash, attempts, expires_at, consumed_at")
    .eq("tenant_id", tenantId)
    .eq("phone_normalized", phone)
    .is("consumed_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error(`Failed to load sign-in code: ${error.message}`);
  }
  return data;
}

async function bumpOtpAttempt(otp: { id?: string; attempts: number }, memory?: MemoryOtp): Promise<void> {
  if (memory) {
    memory.attempts += 1;
    return;
  }
  const supabase = getSupabaseAdminClient();
  if (!supabase || !otp.id) {
    return;
  }
  await supabase
    .from("customer_account_otps")
    .update({ attempts: otp.attempts + 1 })
    .eq("id", otp.id);
}

async function consumeOtp(otp: { id?: string }, memory?: MemoryOtp): Promise<void> {
  if (memory) {
    memory.consumedAt = Date.now();
    return;
  }
  const supabase = getSupabaseAdminClient();
  if (!supabase || !otp.id) {
    return;
  }
  await supabase
    .from("customer_account_otps")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", otp.id);
}

async function issueSession(tenantId: string, customerId: string, phone: string): Promise<string> {
  const token = randomToken();
  const tokenHash = hashValue(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memorySessions.push({
      tenantId,
      customerId,
      phone,
      tokenHash,
      expiresAt: expiresAt.getTime(),
      createdAt: Date.now()
    });
    return token;
  }
  const { error } = await supabase.from("customer_account_sessions").insert({
    tenant_id: tenantId,
    customer_id: customerId,
    phone_normalized: phone,
    token_hash: tokenHash,
    expires_at: expiresAt.toISOString()
  });
  if (error) {
    throw new Error(`Failed to start customer session: ${error.message}`);
  }
  return token;
}

async function issueChoice(
  tenantId: string,
  phone: string,
  customerIds: string[]
): Promise<string> {
  const token = randomToken();
  const tokenHash = hashValue(token);
  const expiresAt = new Date(Date.now() + CHOICE_TTL_MS);
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memoryChoices.push({
      tenantId,
      phone,
      tokenHash,
      customerIds,
      expiresAt: expiresAt.getTime()
    });
    return token;
  }
  const { error } = await supabase.from("customer_account_choices").insert({
    tenant_id: tenantId,
    phone_normalized: phone,
    token_hash: tokenHash,
    customer_ids: customerIds,
    expires_at: expiresAt.toISOString()
  });
  if (error) {
    throw new Error(`Failed to start account choice: ${error.message}`);
  }
  return token;
}

export async function requestCustomerAccountOtp(input: {
  subdomain: string;
  phone: string;
}): Promise<{ message: string; devCode?: string }> {
  const tenant = await resolveEnabledTenant(input.subdomain);
  const phone = phoneKey(input.phone);
  const accounts = await findAccountsForPhone(tenant.id, phone);
  const code = randomOtp();
  if (accounts.length > 0) {
    await storeOtp(tenant.id, phone, hashValue(code), new Date(Date.now() + OTP_TTL_MS));
    if (shouldSendOtpSms()) {
      const smsSettings = await getTenantSmsSettings(tenant.id);
      const senderId = smsSettings.senderId?.trim();
      if (!senderId) {
        throw new Error(
          "Set a Sender ID under Settings → Notification Settings. That name is what customers see on the SMS."
        );
      }
      await sendArkeselSms({
        to: phone,
        from: senderId,
        content: `${tenant.name}: your account code is ${code}. It expires in 5 minutes.`
      });
    } else if (!isDevOtpRevealAllowed()) {
      throw new Error("SMS is not configured, so a sign-in code cannot be sent.");
    }
  }
  return {
    message: GENERIC_OTP_MESSAGE,
    ...(accounts.length > 0 && isDevOtpRevealAllowed() ? { devCode: code } : {})
  };
}

export async function consumeCustomerAccountOtp(tenantId: string, phone: string, code: string): Promise<void> {
  const otp = await loadLatestOtp(tenantId, phone);
  if (!otp) {
    throw new Error("Invalid or expired code.");
  }
  const memory = "codeHash" in otp ? (otp as MemoryOtp) : undefined;
  const attempts = Number(memory?.attempts ?? (otp as { attempts?: number }).attempts ?? 0);
  const expiresAt = memory
    ? memory.expiresAt
    : new Date(String((otp as { expires_at: string }).expires_at)).getTime();
  if (expiresAt <= Date.now() || attempts >= MAX_OTP_ATTEMPTS) {
    throw new Error("Invalid or expired code.");
  }
  const codeHash = memory?.codeHash ?? String((otp as { code_hash: string }).code_hash);
  if (!hashesMatch(codeHash, hashValue(code.trim()))) {
    await bumpOtpAttempt(
      { id: (otp as { id?: string }).id, attempts },
      memory
    );
    throw new Error("Invalid or expired code.");
  }
  await consumeOtp({ id: (otp as { id?: string }).id }, memory);
}

export async function startCustomerAccountLogin(input: {
  subdomain: string;
  phone: string;
}): Promise<CustomerAccountLoginStartResult> {
  const tenant = await resolveEnabledTenant(input.subdomain);
  const phone = phoneKey(input.phone);
  const accounts = await findAccountsForPhone(tenant.id, phone);
  if (accounts.length === 0) {
    return { method: "otp", accounts: [], smsAvailable: true };
  }
  const { getCustomerAccountPhonePinStatus } = await import("./customerAccountPinService.js");
  const phonePin = await getCustomerAccountPhonePinStatus(tenant.id, phone);
  if (!phonePin.pinSet) {
    return { method: "otp", accounts, smsAvailable: true };
  }
  return {
    method: "pin",
    accounts: accounts.map((account) => ({
      ...account,
      pinLocked: phonePin.pinLocked
    })),
    smsAvailable: false
  };
}

function defaultCustomerAccountId(
  accounts: Array<{ id: string; accountType?: string }>
): string | undefined {
  return (
    accounts.find((account) => (account.accountType ?? "susu") === "susu")?.id ??
    accounts.find((account) => account.accountType === "savings")?.id ??
    accounts.find((account) => account.accountType !== "meba_daakye")?.id ??
    accounts[0]?.id
  );
}

export async function loginCustomerAccountWithPin(input: {
  subdomain: string;
  phone: string;
  pin: string;
  customerId?: string;
}): Promise<{ token: string; customer: CustomerAccountHome }> {
  const tenant = await resolveEnabledTenant(input.subdomain);
  const phone = phoneKey(input.phone);
  const accounts = await findAccountsForPhone(tenant.id, phone);
  if (accounts.length === 0) {
    throw new Error("Incorrect phone or PIN.");
  }
  const { getCustomerAccountPhonePinStatus, verifyCustomerAccountPinForLogin } = await import(
    "./customerAccountPinService.js"
  );
  const phonePin = await getCustomerAccountPhonePinStatus(tenant.id, phone);
  if (!phonePin.pinSet) {
    throw new Error("Incorrect phone or PIN.");
  }
  const targetId =
    input.customerId && accounts.some((account) => account.id === input.customerId)
      ? input.customerId
      : defaultCustomerAccountId(accounts);
  if (!targetId) {
    throw new Error("Incorrect phone or PIN.");
  }
  await verifyCustomerAccountPinForLogin(tenant.id, targetId, phone, input.pin);
  const token = await issueSession(tenant.id, targetId, phone);
  return { token, customer: await loadCustomerAccountHomeForLogin(tenant.id, targetId, phone) };
}

export async function recoverCustomerAccountPinLogin(input: {
  subdomain: string;
  phone: string;
  customerId: string;
  securityAnswer: string;
  pin: string;
  confirmPin: string;
}): Promise<{ token: string; customer: CustomerAccountHome }> {
  const tenant = await resolveEnabledTenant(input.subdomain);
  const phone = phoneKey(input.phone);
  const accounts = await findAccountsForPhone(tenant.id, phone);
  if (!accounts.some((account) => account.id === input.customerId)) {
    throw new Error("Choose one of the accounts on this phone.");
  }
  const { recoverCustomerAccountPin } = await import("./customerAccountPinService.js");
  await recoverCustomerAccountPin(
    tenant.id,
    input.customerId,
    phone,
    input.securityAnswer,
    input.pin,
    input.confirmPin
  );
  const token = await issueSession(tenant.id, input.customerId, phone);
  return { token, customer: await loadCustomerAccountHomeForLogin(tenant.id, input.customerId, phone) };
}

export async function startCustomerAccountPinRecovery(input: {
  subdomain: string;
  phone: string;
  customerId: string;
}): Promise<{ question: string; pinLocked: boolean; securityLocked: boolean }> {
  const tenant = await resolveEnabledTenant(input.subdomain);
  const phone = phoneKey(input.phone);
  const accounts = await findAccountsForPhone(tenant.id, phone);
  if (!accounts.some((account) => account.id === input.customerId)) {
    throw new Error("Choose one of the accounts on this phone.");
  }
  const { getCustomerAccountRecoveryQuestion } = await import("./customerAccountPinService.js");
  return getCustomerAccountRecoveryQuestion(tenant.id, input.customerId, phone);
}

export async function verifyCustomerAccountOtp(input: {
  subdomain: string;
  phone: string;
  code: string;
}): Promise<
  | { token: string; customer: CustomerAccountHome }
  | { needsAccountChoice: true; choiceToken: string; accounts: CustomerAccountChoice[] }
> {
  const tenant = await resolveEnabledTenant(input.subdomain);
  const phone = phoneKey(input.phone);
  await consumeCustomerAccountOtp(tenant.id, phone, input.code);

  const accounts = await findAccountsForPhone(tenant.id, phone);
  if (accounts.length === 0) {
    throw new Error("No active account was found for this phone.");
  }
  const customerId = defaultCustomerAccountId(accounts);
  if (!customerId) {
    throw new Error("No active account was found for this phone.");
  }
  const token = await issueSession(tenant.id, customerId, phone);
  return { token, customer: await loadCustomerAccountHomeForLogin(tenant.id, customerId, phone) };
}

export async function selectCustomerAccount(input: {
  choiceToken: string;
  customerId: string;
}): Promise<{ token: string; customer: CustomerAccountHome }> {
  const tokenHash = hashValue(input.choiceToken.trim());
  const supabase = getSupabaseAdminClient();
  let tenantId = "";
  let phone = "";
  let customerIds: string[] = [];

  if (!supabase) {
    const choice = memoryChoices.find((row) => row.tokenHash === tokenHash && !row.consumedAt);
    if (!choice || choice.expiresAt <= Date.now()) {
      throw new Error("Account choice expired. Sign in again.");
    }
    choice.consumedAt = Date.now();
    tenantId = choice.tenantId;
    phone = choice.phone;
    customerIds = choice.customerIds;
  } else {
    const { data, error } = await supabase
      .from("customer_account_choices")
      .select("id, tenant_id, phone_normalized, customer_ids, expires_at, consumed_at")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error || !data || data.consumed_at || new Date(String(data.expires_at)).getTime() <= Date.now()) {
      throw new Error("Account choice expired. Sign in again.");
    }
    await supabase
      .from("customer_account_choices")
      .update({ consumed_at: new Date().toISOString() })
      .eq("id", data.id);
    tenantId = String(data.tenant_id);
    phone = String(data.phone_normalized);
    customerIds = Array.isArray(data.customer_ids) ? data.customer_ids.map(String) : [];
  }

  if (!(await isCustomerAccountEnabled(tenantId))) {
    throw new Error("Customer account access is not enabled for this company.");
  }
  if (!customerIds.includes(input.customerId)) {
    throw new Error("Choose one of the accounts on this phone.");
  }
  const token = await issueSession(tenantId, input.customerId, phone);
  return { token, customer: await loadCustomerAccountHomeForLogin(tenantId, input.customerId, phone) };
}

export async function resolveCustomerAccountSession(
  token: string | undefined
): Promise<CustomerAccountSession | null> {
  const raw = token?.trim();
  if (!raw) {
    return null;
  }
  const tokenHash = hashValue(raw);
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const session = memorySessions.find((row) => row.tokenHash === tokenHash && !row.revokedAt);
    if (!session || session.expiresAt <= Date.now()) {
      return null;
    }
    if (!(await isCustomerAccountEnabled(session.tenantId))) {
      return null;
    }
    return {
      tenantId: session.tenantId,
      customerId: session.customerId,
      phone: session.phone,
      tokenHash,
      balanceUnlockedUntil: session.balanceUnlockedUntil ?? null,
      amountsUnlockedUntil: session.amountsUnlockedUntil ?? null
    };
  }
  let { data, error } = await supabase
    .from("customer_account_sessions")
    .select(
      "tenant_id, customer_id, phone_normalized, expires_at, revoked_at, balance_unlocked_until, amounts_unlocked_until"
    )
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error && /balance_unlocked_until|amounts_unlocked_until|schema cache/i.test(error.message)) {
    const fallback = await supabase
      .from("customer_account_sessions")
      .select("tenant_id, customer_id, phone_normalized, expires_at, revoked_at")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    data = fallback.data
      ? { ...fallback.data, balance_unlocked_until: null, amounts_unlocked_until: null }
      : null;
    error = fallback.error;
  }
  if (error || !data || data.revoked_at) {
    return null;
  }
  if (new Date(String(data.expires_at)).getTime() <= Date.now()) {
    return null;
  }
  const tenantId = String(data.tenant_id);
  if (!(await isCustomerAccountEnabled(tenantId))) {
    return null;
  }
  return {
    tenantId,
    customerId: String(data.customer_id),
    phone: String(data.phone_normalized),
    tokenHash,
    balanceUnlockedUntil: data.balance_unlocked_until
      ? new Date(String(data.balance_unlocked_until)).getTime()
      : null,
    amountsUnlockedUntil: data.amounts_unlocked_until
      ? new Date(String(data.amounts_unlocked_until)).getTime()
      : null
  };
}

export async function updateCustomerAccountSessionUnlock(
  tokenHash: string,
  input: { balanceUnlockedUntil?: number | null; amountsUnlockedUntil?: number | null }
): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const session = memorySessions.find((row) => row.tokenHash === tokenHash && !row.revokedAt);
    if (!session) {
      return;
    }
    if (input.balanceUnlockedUntil !== undefined) {
      session.balanceUnlockedUntil = input.balanceUnlockedUntil ?? undefined;
    }
    if (input.amountsUnlockedUntil !== undefined) {
      session.amountsUnlockedUntil = input.amountsUnlockedUntil ?? undefined;
    }
    return;
  }
  const patch: Record<string, string | null> = {};
  if (input.balanceUnlockedUntil !== undefined) {
    patch.balance_unlocked_until = input.balanceUnlockedUntil
      ? new Date(input.balanceUnlockedUntil).toISOString()
      : null;
  }
  if (input.amountsUnlockedUntil !== undefined) {
    patch.amounts_unlocked_until = input.amountsUnlockedUntil
      ? new Date(input.amountsUnlockedUntil).toISOString()
      : null;
  }
  const { error } = await supabase.from("customer_account_sessions").update(patch).eq("token_hash", tokenHash);
  if (error) {
    throw new Error(
      /balance_unlocked_until|amounts_unlocked_until|does not exist|schema cache/i.test(error.message)
        ? "Customer PIN storage is not ready. Apply migrations 133 to 138 in Supabase, then try again."
        : `Failed to update account unlock: ${error.message}`
    );
  }
}

export async function listLinkedCustomerAccounts(
  session: CustomerAccountSession
): Promise<CustomerAccountChoice[]> {
  return findAccountsForPhone(session.tenantId, session.phone);
}

export async function switchCustomerAccount(
  session: CustomerAccountSession,
  customerId: string
): Promise<CustomerAccountHome> {
  const accounts = await findAccountsForPhone(session.tenantId, session.phone);
  if (!accounts.some((account) => account.id === customerId)) {
    throw new Error("Choose one of the accounts on this phone.");
  }
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const memory = memorySessions.find((row) => row.tokenHash === session.tokenHash && !row.revokedAt);
    if (!memory) {
      throw new Error("Sign in to view this account.");
    }
    memory.customerId = customerId;
    memory.balanceUnlockedUntil = undefined;
    memory.amountsUnlockedUntil = undefined;
  } else {
    const { error } = await supabase
      .from("customer_account_sessions")
      .update({
        customer_id: customerId,
        balance_unlocked_until: null,
        amounts_unlocked_until: null
      })
      .eq("token_hash", session.tokenHash);
    if (error) {
      throw new Error(`Failed to switch account: ${error.message}`);
    }
  }
  return getCustomerAccountHome({
    ...session,
    customerId,
    balanceUnlockedUntil: null,
    amountsUnlockedUntil: null
  });
}

export async function logoutCustomerAccount(token: string | undefined): Promise<void> {
  const raw = token?.trim();
  if (!raw) {
    return;
  }
  const tokenHash = hashValue(raw);
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const session = memorySessions.find((row) => row.tokenHash === tokenHash);
    if (session) {
      session.revokedAt = Date.now();
    }
    return;
  }
  await supabase
    .from("customer_account_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("token_hash", tokenHash);
}

async function loadHome(tenantId: string, customerId: string): Promise<CustomerAccountHome> {
  const customer = await getCustomerById(tenantId, customerId);
  if (!customer || (customer.status !== "active" && customer.status !== "dormant")) {
    throw new Error("Account is not available.");
  }
  const accountBalance =
    customer.accountBalance ?? (await computeCustomerBalance(tenantId, customerId));
  const withdrawableBalance =
    customer.withdrawableBalance ?? (await getCustomerWithdrawableBalance(tenantId, customerId));
  return {
    id: customer.id,
    fullName: customer.fullName,
    accountNumber: customer.accountNumber,
    accountType: customer.accountType,
    status: customer.status,
    phone: customer.phone,
    pinSet: false,
    pinLocked: false,
    securityQuestionSet: false,
    securityLocked: false,
    balanceVisible: true,
    amountsVisible: true,
    accountBalance,
    withdrawableBalance,
    lockedBalance: customer.lockedBalance,
    loanCollateralLocked: customer.loanCollateralLocked,
    loanReserveAmount: customer.loanReserveAmount,
    dailyContributionAmount: customer.dailyContributionAmount
  };
}

function maskHome(home: CustomerAccountHome, session: CustomerAccountSession, pin: {
  pinSet: boolean;
  pinLocked: boolean;
  securityQuestionSet: boolean;
  securityQuestion?: string;
  securityLocked: boolean;
  pinAttemptsRemaining: number;
}): CustomerAccountHome {
  const balanceVisible = pin.pinSet && customerAccountUnlockActive(session.balanceUnlockedUntil);
  const amountsVisible = pin.pinSet && customerAccountUnlockActive(session.amountsUnlockedUntil);
  return {
    ...home,
    pinSet: pin.pinSet,
    pinLocked: pin.pinLocked,
    securityQuestionSet: pin.securityQuestionSet,
    securityQuestion: pin.securityQuestion,
    securityLocked: pin.securityLocked,
    pinAttemptsRemaining: pin.pinAttemptsRemaining,
    balanceVisible,
    amountsVisible,
    balanceUnlockExpiresAt: balanceVisible && session.balanceUnlockedUntil
      ? new Date(session.balanceUnlockedUntil).toISOString()
      : null,
    amountsUnlockExpiresAt: amountsVisible && session.amountsUnlockedUntil
      ? new Date(session.amountsUnlockedUntil).toISOString()
      : null,
    accountBalance: balanceVisible ? home.accountBalance : null,
    withdrawableBalance: balanceVisible ? home.withdrawableBalance : null,
    lockedBalance: balanceVisible ? home.lockedBalance ?? null : null,
    loanCollateralLocked: balanceVisible ? home.loanCollateralLocked ?? null : null,
    loanReserveAmount: balanceVisible ? home.loanReserveAmount ?? null : null,
    dailyContributionAmount: amountsVisible ? home.dailyContributionAmount ?? null : null
  };
}

function maskStatement(
  lines: CustomerAccountStatementLine[],
  amountsVisible: boolean
): CustomerAccountStatementLine[] {
  if (amountsVisible) {
    return lines;
  }
  return lines.map((line) => ({
    ...line,
    amount: null,
    balanceAfter: null
  }));
}

export async function getCustomerAccountHome(
  session: CustomerAccountSession
): Promise<CustomerAccountHome> {
  const { getCustomerAccountPinStatus } = await import("./customerAccountPinService.js");
  const pin = await getCustomerAccountPinStatus(session);
  const home = maskHome(await loadHome(session.tenantId, session.customerId), session, pin);
  const withdrawalEnabled = await isCustomerWithdrawalEnabled(session.tenantId);
  let pendingWithdrawal = null;
  let unreadNotificationCount = 0;
  try {
    const { getCustomerAccountWithdrawalHomeBits } = await import(
      "./customerAccountWithdrawalService.js"
    );
    const bits = await getCustomerAccountWithdrawalHomeBits(session.tenantId, session.customerId);
    pendingWithdrawal = bits.pendingWithdrawal;
    unreadNotificationCount = bits.unreadNotificationCount;
  } catch {
    pendingWithdrawal = null;
    unreadNotificationCount = 0;
  }
  const customer = await getCustomerById(session.tenantId, session.customerId);
  const branches = await listBranches(session.tenantId).catch(() => []);
  const branch = branches.find((item) => item.id === customer?.homeBranchId);
  let officeAddress: string | undefined;
  try {
    officeAddress = (await getCompanyProfile(session.tenantId)).address;
  } catch {
    officeAddress = undefined;
  }
  let loanRequestEnabled = false;
  let loanQualified = false;
  let loanSuggestedMaxGhs: number | null = null;
  let pendingLoan = null;
  try {
    const { getCustomerAccountLoanHomeBits } = await import("./customerAccountLoanService.js");
    const loanBits = await getCustomerAccountLoanHomeBits(session.tenantId, session.customerId);
    loanRequestEnabled = loanBits.loanRequestEnabled;
    loanQualified = loanBits.loanQualified;
    loanSuggestedMaxGhs = loanBits.loanSuggestedMaxGhs;
    pendingLoan = loanBits.pendingLoan;
  } catch (error) {
    console.warn(
      "[customer-account] loan home bits failed:",
      error instanceof Error ? error.message : error
    );
    loanRequestEnabled = false;
  }
  return {
    ...home,
    withdrawalEnabled,
    pendingWithdrawal,
    loanRequestEnabled,
    loanQualified,
    loanSuggestedMaxGhs,
    pendingLoan,
    unreadNotificationCount,
    linkedAccounts: await findAccountsForPhone(session.tenantId, session.phone),
    branchName: branch?.name,
    branchCode: branch?.code,
    officeAddress,
    lastSignedInAt: await loadPreviousCustomerSignIn(session)
  };
}

async function loadPreviousCustomerSignIn(session: CustomerAccountSession): Promise<string | null> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const previous = memorySessions
      .filter(
        (row) =>
          row.tenantId === session.tenantId &&
          row.phone === session.phone &&
          row.tokenHash !== session.tokenHash
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    return previous ? new Date(previous.createdAt).toISOString() : null;
  }
  const { data } = await supabase
    .from("customer_account_sessions")
    .select("created_at, token_hash")
    .eq("tenant_id", session.tenantId)
    .eq("phone_normalized", session.phone)
    .neq("token_hash", session.tokenHash)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.created_at ? String(data.created_at) : null;
}

export async function getCustomerAccountStatement(
  session: CustomerAccountSession
): Promise<CustomerAccountStatementLine[]> {
  const ledger = await getCustomerLedger(session.tenantId, session.customerId);
  const { isCustomerAppDisclosure, listCustomerAccountWithdrawalRows } = await import(
    "./balanceDisclosureService.js"
  );
  const customerAppDisclosureIds = new Set(
    (await listCustomerAccountWithdrawalRows(session.tenantId, session.customerId).catch(() => []))
      .filter((row) => isCustomerAppDisclosure(row))
      .map((row) => row.id)
  );
  const lines = ledger
    .slice()
    .reverse()
    .map((entry) => {
      const disclosureId = String(entry.notes ?? "").match(/disclosure:([0-9a-f-]+)/i)?.[1];
      const customerAppWithdrawal = Boolean(disclosureId && customerAppDisclosureIds.has(disclosureId));
      return {
        id: entry.id,
        createdAt: entry.createdAt,
        entryType: entry.entryType,
        amount: entry.amount,
        balanceAfter: entry.balanceAfter,
        reason: customerAccountActivityLabel(
          customerAppWithdrawal
            ? "Customer app withdrawal"
            : (entry.reason ?? ledgerDisplayReason(entry.notes)),
          entry.entryType
        ),
        reversalStatus: entry.reversalStatus
      };
    });
  const { getCustomerAccountPinStatus } = await import("./customerAccountPinService.js");
  const pin = await getCustomerAccountPinStatus(session);
  return maskStatement(lines, pin.pinSet && customerAccountUnlockActive(session.amountsUnlockedUntil));
}

export async function getCustomerAccountPassbook(session: CustomerAccountSession): Promise<{
  accountType?: string;
  susu?: SusuCustomerCycleSummary;
  statement: CustomerAccountStatementLine[];
  amountsVisible: boolean;
}> {
  const home = await loadHome(session.tenantId, session.customerId);
  const statement = await getCustomerAccountStatement(session);
  const { getCustomerAccountPinStatus } = await import("./customerAccountPinService.js");
  const pin = await getCustomerAccountPinStatus(session);
  const amountsVisible = pin.pinSet && customerAccountUnlockActive(session.amountsUnlockedUntil);
  if (home.accountType === "susu" || !home.accountType) {
    return {
      accountType: home.accountType ?? "susu",
      susu: await getCustomerSusuCycleSummary(session.tenantId, session.customerId),
      statement,
      amountsVisible
    };
  }
  return { accountType: home.accountType, statement, amountsVisible };
}

export async function findCustomerAccountsForPhone(
  tenantId: string,
  phone: string
): Promise<CustomerAccountChoice[]> {
  return findAccountsForPhone(tenantId, phone);
}

export async function loadCustomerAccountHomeForLogin(
  tenantId: string,
  customerId: string,
  phone: string
): Promise<CustomerAccountHome> {
  const session: CustomerAccountSession = {
    tenantId,
    customerId,
    phone,
    tokenHash: "",
    balanceUnlockedUntil: null,
    amountsUnlockedUntil: null
  };
  return getCustomerAccountHome(session);
}
