import {
  CUSTOMER_ACCOUNT_AMOUNTS_UNLOCK_MS,
  CUSTOMER_ACCOUNT_BALANCE_UNLOCK_MS,
  CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS,
  CUSTOMER_ACCOUNT_SECURITY_MAX_ATTEMPTS,
  customerAccountSecurityQuestionLabel,
  normalizeCustomerAccountSecurityAnswer,
  validateCustomerAccountPinFormat,
  type CustomerAccountSecurityQuestionId
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { hashPassword, verifyPassword } from "./password.js";
import {
  customerAccountUnlockActive,
  updateCustomerAccountSessionUnlock,
  type CustomerAccountSession
} from "./customerAccountService.js";

type PinRecord = {
  tenantId: string;
  customerId: string;
  phone: string;
  pinHash: string;
  failedAttempts: number;
  lockedUntil: number | null;
  locked: boolean;
  securityQuestion: string | null;
  securityAnswerHash: string | null;
  securityFailedAttempts: number;
};

const memoryPins = new Map<string, PinRecord>();

function pinKey(tenantId: string, customerId: string): string {
  return `${tenantId}:${customerId}`;
}

function migrationError(message: string): Error {
  return new Error(
    /customer_account_pins|customer_id|security_question|security_answer_hash|security_failed_attempts|does not exist|schema cache/i.test(
      message
    )
      ? "Customer PIN storage is not ready. Apply migrations 133, 134, and 135 in Supabase, then try again."
      : message
  );
}

function missingRecoveryColumns(message: string): boolean {
  return /security_question|security_answer_hash|security_failed_attempts|\blocked\b/i.test(message);
}

const PIN_SELECT_BASE = "pin_hash, failed_attempts, locked_until, phone_normalized";
const PIN_SELECT_RECOVERY =
  "pin_hash, failed_attempts, locked_until, locked, phone_normalized, security_question, security_answer_hash, security_failed_attempts";

function mapPinRow(
  tenantId: string,
  customerId: string,
  phone: string,
  data: {
    pin_hash?: unknown;
    failed_attempts?: unknown;
    locked_until?: unknown;
    locked?: unknown;
    security_question?: unknown;
    security_answer_hash?: unknown;
    security_failed_attempts?: unknown;
  }
): PinRecord {
  return {
    tenantId,
    customerId,
    phone,
    pinHash: String(data.pin_hash),
    failedAttempts: Number(data.failed_attempts ?? 0),
    lockedUntil: data.locked_until ? new Date(String(data.locked_until)).getTime() : null,
    locked: Boolean(data.locked),
    securityQuestion: data.security_question ? String(data.security_question) : null,
    securityAnswerHash: data.security_answer_hash ? String(data.security_answer_hash) : null,
    securityFailedAttempts: Number(data.security_failed_attempts ?? 0)
  };
}

async function loadPin(tenantId: string, customerId: string, phone: string): Promise<PinRecord | null> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return memoryPins.get(pinKey(tenantId, customerId)) ?? null;
  }
  const first = await supabase
    .from("customer_account_pins")
    .select(PIN_SELECT_RECOVERY)
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId)
    .maybeSingle();
  const loaded =
    first.error && missingRecoveryColumns(first.error.message)
      ? await supabase
          .from("customer_account_pins")
          .select(PIN_SELECT_BASE)
          .eq("tenant_id", tenantId)
          .eq("customer_id", customerId)
          .maybeSingle()
      : first;
  if (loaded.error) {
    throw migrationError(`Failed to load account PIN: ${loaded.error.message}`);
  }
  if (!loaded.data) {
    return null;
  }
  return mapPinRow(tenantId, customerId, String(loaded.data.phone_normalized ?? phone), loaded.data);
}

async function loadPinsForPhone(tenantId: string, phone: string): Promise<PinRecord[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return [...memoryPins.values()].filter((row) => row.tenantId === tenantId && row.phone === phone);
  }
  const first = await supabase
    .from("customer_account_pins")
    .select(`customer_id, ${PIN_SELECT_RECOVERY}`)
    .eq("tenant_id", tenantId)
    .eq("phone_normalized", phone);
  const loaded =
    first.error && missingRecoveryColumns(first.error.message)
      ? await supabase
          .from("customer_account_pins")
          .select(`customer_id, ${PIN_SELECT_BASE}`)
          .eq("tenant_id", tenantId)
          .eq("phone_normalized", phone)
      : first;
  if (loaded.error) {
    throw migrationError(`Failed to load account PINs: ${loaded.error.message}`);
  }
  return (loaded.data ?? []).map((row) =>
    mapPinRow(tenantId, String(row.customer_id), String(row.phone_normalized ?? phone), row)
  );
}

async function savePin(record: PinRecord): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memoryPins.set(pinKey(record.tenantId, record.customerId), record);
    return;
  }
  const { error } = await supabase.from("customer_account_pins").upsert({
    tenant_id: record.tenantId,
    customer_id: record.customerId,
    phone_normalized: record.phone,
    pin_hash: record.pinHash,
    failed_attempts: record.failedAttempts,
    locked_until: record.lockedUntil ? new Date(record.lockedUntil).toISOString() : null,
    locked: record.locked,
    security_question: record.securityQuestion,
    security_answer_hash: record.securityAnswerHash,
    security_failed_attempts: record.securityFailedAttempts,
    updated_at: new Date().toISOString()
  });
  if (error) {
    throw migrationError(`Failed to save account PIN: ${error.message}`);
  }
}

async function deletePin(tenantId: string, customerId: string): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memoryPins.delete(pinKey(tenantId, customerId));
    return;
  }
  const { error } = await supabase
    .from("customer_account_pins")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("customer_id", customerId);
  if (error) {
    throw migrationError(`Failed to reset account PIN: ${error.message}`);
  }
}

async function assertPinUniqueOnPhone(session: CustomerAccountSession, pin: string): Promise<void> {
  const others = (await loadPinsForPhone(session.tenantId, session.phone)).filter(
    (row) => row.customerId !== session.customerId
  );
  if (others.some((row) => verifyPassword(pin, row.pinHash))) {
    throw new Error("Use a different PIN for this account.");
  }
}

function assertPinFormat(pin: string): void {
  const formatError = validateCustomerAccountPinFormat(pin);
  if (formatError) {
    throw new Error(formatError);
  }
}

function assertNewPinDifferent(record: PinRecord, pin: string): void {
  if (verifyPassword(pin, record.pinHash)) {
    throw new Error("Choose a different PIN. The old PIN cannot be used.");
  }
}

function pinIsLocked(record: PinRecord | null): boolean {
  return Boolean(record?.locked || (record?.lockedUntil && record.lockedUntil > Date.now()));
}

function securityIsLocked(record: PinRecord | null): boolean {
  return Boolean(record && record.securityFailedAttempts >= CUSTOMER_ACCOUNT_SECURITY_MAX_ATTEMPTS);
}

function hashSecurityAnswer(answer: string): string {
  return hashPassword(normalizeCustomerAccountSecurityAnswer(answer));
}

function attemptsMessage(remaining: number): string {
  if (remaining <= 0) {
    return "PIN is locked after 3 wrong tries. Answer your security question or visit the office.";
  }
  return remaining === 1 ? "Incorrect PIN. 1 attempt left." : `Incorrect PIN. ${remaining} attempts left.`;
}

export async function getCustomerAccountPinStatus(session: CustomerAccountSession): Promise<{
  pinSet: boolean;
  pinLocked: boolean;
  securityQuestionSet: boolean;
  securityQuestion?: string;
  securityLocked: boolean;
  pinAttemptsRemaining: number;
}> {
  const record = await loadPin(session.tenantId, session.customerId, session.phone);
  return {
    pinSet: Boolean(record),
    pinLocked: pinIsLocked(record),
    securityQuestionSet: Boolean(record?.securityQuestion && record.securityAnswerHash),
    securityQuestion: customerAccountSecurityQuestionLabel(record?.securityQuestion ?? undefined),
    securityLocked: securityIsLocked(record),
    pinAttemptsRemaining: Math.max(0, CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS - (record?.failedAttempts ?? 0))
  };
}

export async function listCustomerAccountPinFlags(
  tenantId: string,
  phone: string
): Promise<Array<{ customerId: string; pinSet: boolean; pinLocked: boolean }>> {
  const rows = await loadPinsForPhone(tenantId, phone);
  return rows.map((row) => ({
    customerId: row.customerId,
    pinSet: true,
    pinLocked: pinIsLocked(row)
  }));
}

async function unlockSession(session: CustomerAccountSession, scope: "balance" | "amounts"): Promise<void> {
  const now = Date.now();
  await updateCustomerAccountSessionUnlock(session.tokenHash, {
    amountsUnlockedUntil: now + CUSTOMER_ACCOUNT_AMOUNTS_UNLOCK_MS,
    ...(scope === "balance" ? { balanceUnlockedUntil: now + CUSTOMER_ACCOUNT_BALANCE_UNLOCK_MS } : {})
  });
}

async function verifyPin(session: CustomerAccountSession, pin: string): Promise<PinRecord> {
  const record = await loadPin(session.tenantId, session.customerId, session.phone);
  if (!record) {
    throw new Error("Set a 6-digit PIN before viewing balances.");
  }
  if (pinIsLocked(record)) {
    throw new Error("PIN is locked after 3 wrong tries. Answer your security question or visit the office.");
  }
  if (!verifyPassword(pin, record.pinHash)) {
    const failedAttempts = record.failedAttempts + 1;
    const locked = failedAttempts >= CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS;
    await savePin({ ...record, failedAttempts, locked, lockedUntil: null });
    throw new Error(attemptsMessage(CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS - failedAttempts));
  }
  if (record.failedAttempts > 0 || record.lockedUntil || record.locked) {
    await savePin({ ...record, failedAttempts: 0, lockedUntil: null, locked: false });
  }
  return record;
}

export async function setupCustomerAccountPin(
  session: CustomerAccountSession,
  pin: string,
  confirmPin: string,
  securityQuestion: CustomerAccountSecurityQuestionId,
  securityAnswer: string
): Promise<void> {
  if (pin !== confirmPin) {
    throw new Error("PIN confirmation does not match");
  }
  assertPinFormat(pin);
  const existing = await loadPin(session.tenantId, session.customerId, session.phone);
  if (existing) {
    throw new Error("A PIN is already set. Change it from the account menu.");
  }
  await assertPinUniqueOnPhone(session, pin);
  await savePin({
    tenantId: session.tenantId,
    customerId: session.customerId,
    phone: session.phone,
    pinHash: hashPassword(pin),
    failedAttempts: 0,
    lockedUntil: null,
    locked: false,
    securityQuestion,
    securityAnswerHash: hashSecurityAnswer(securityAnswer),
    securityFailedAttempts: 0
  });
  await unlockSession(session, "balance");
}

export async function setupCustomerAccountSecurityQuestion(
  session: CustomerAccountSession,
  securityQuestion: CustomerAccountSecurityQuestionId,
  securityAnswer: string
): Promise<void> {
  const existing = await loadPin(session.tenantId, session.customerId, session.phone);
  if (!existing) {
    throw new Error("Set a 6-digit PIN first.");
  }
  if (existing.securityQuestion && existing.securityAnswerHash) {
    throw new Error("A security question is already set.");
  }
  await savePin({
    ...existing,
    securityQuestion,
    securityAnswerHash: hashSecurityAnswer(securityAnswer),
    securityFailedAttempts: 0
  });
}

export async function unlockCustomerAccountPin(
  session: CustomerAccountSession,
  pin: string,
  scope: "balance" | "amounts"
): Promise<void> {
  await verifyPin(session, pin);
  await unlockSession(session, scope);
}

export async function verifyCustomerAccountPinForLogin(
  tenantId: string,
  customerId: string,
  phone: string,
  pin: string
): Promise<void> {
  await verifyPin(
    {
      tenantId,
      customerId,
      phone,
      tokenHash: "",
      balanceUnlockedUntil: null,
      amountsUnlockedUntil: null
    },
    pin
  );
}

export async function lockCustomerAccountBalance(session: CustomerAccountSession): Promise<void> {
  await updateCustomerAccountSessionUnlock(session.tokenHash, {
    balanceUnlockedUntil: null
  });
}

export async function changeCustomerAccountPin(
  session: CustomerAccountSession,
  currentPin: string,
  pin: string,
  confirmPin: string
): Promise<void> {
  if (pin !== confirmPin) {
    throw new Error("PIN confirmation does not match");
  }
  assertPinFormat(pin);
  await verifyPin(session, currentPin);
  const existing = await loadPin(session.tenantId, session.customerId, session.phone);
  if (!existing) {
    throw new Error("Set a 6-digit PIN first.");
  }
  assertNewPinDifferent(existing, pin);
  await assertPinUniqueOnPhone(session, pin);
  await savePin({
    tenantId: session.tenantId,
    customerId: session.customerId,
    phone: session.phone,
    pinHash: hashPassword(pin),
    failedAttempts: 0,
    lockedUntil: null,
    locked: false,
    securityQuestion: existing?.securityQuestion ?? null,
    securityAnswerHash: existing?.securityAnswerHash ?? null,
    securityFailedAttempts: existing?.securityFailedAttempts ?? 0
  });
}

export async function getCustomerAccountRecoveryQuestion(
  tenantId: string,
  customerId: string,
  phone: string
): Promise<{ question: string; pinLocked: boolean; securityLocked: boolean }> {
  const record = await loadPin(tenantId, customerId, phone);
  if (!record) {
    throw new Error("This account does not have a PIN yet. Sign in with an SMS code.");
  }
  if (!record.securityQuestion || !record.securityAnswerHash) {
    throw new Error("No security question is set. Visit the office to reset this PIN.");
  }
  if (securityIsLocked(record)) {
    throw new Error("Security question is locked. Visit the office to reset this PIN.");
  }
  return {
    question: customerAccountSecurityQuestionLabel(record.securityQuestion) ?? "Security question",
    pinLocked: pinIsLocked(record),
    securityLocked: false
  };
}

export async function recoverCustomerAccountPin(
  tenantId: string,
  customerId: string,
  phone: string,
  securityAnswer: string,
  pin: string,
  confirmPin: string
): Promise<void> {
  if (pin !== confirmPin) {
    throw new Error("PIN confirmation does not match");
  }
  assertPinFormat(pin);
  const record = await loadPin(tenantId, customerId, phone);
  if (!record) {
    throw new Error("This account does not have a PIN yet. Sign in with an SMS code.");
  }
  if (!record.securityQuestion || !record.securityAnswerHash) {
    throw new Error("No security question is set. Visit the office to reset this PIN.");
  }
  if (securityIsLocked(record)) {
    throw new Error("Security question is locked. Visit the office to reset this PIN.");
  }
  if (!verifyPassword(normalizeCustomerAccountSecurityAnswer(securityAnswer), record.securityAnswerHash)) {
    const securityFailedAttempts = record.securityFailedAttempts + 1;
    await savePin({ ...record, securityFailedAttempts });
    if (securityFailedAttempts >= CUSTOMER_ACCOUNT_SECURITY_MAX_ATTEMPTS) {
      throw new Error("Security question is locked. Visit the office to reset this PIN.");
    }
    const remaining = CUSTOMER_ACCOUNT_SECURITY_MAX_ATTEMPTS - securityFailedAttempts;
    throw new Error(
      remaining === 1
        ? "Incorrect answer. 1 attempt left."
        : `Incorrect answer. ${remaining} attempts left.`
    );
  }
  const session: CustomerAccountSession = {
    tenantId,
    customerId,
    phone,
    tokenHash: "",
    balanceUnlockedUntil: null,
    amountsUnlockedUntil: null
  };
  assertNewPinDifferent(record, pin);
  await assertPinUniqueOnPhone(session, pin);
  await savePin({
    ...record,
    pinHash: hashPassword(pin),
    failedAttempts: 0,
    lockedUntil: null,
    locked: false,
    securityFailedAttempts: 0
  });
}

export async function resetCustomerAccountPinByStaff(tenantId: string, customerId: string): Promise<void> {
  await deletePin(tenantId, customerId);
}

export function customerAccountBalanceIsVisible(session: CustomerAccountSession, pinSet: boolean): boolean {
  return pinSet && customerAccountUnlockActive(session.balanceUnlockedUntil);
}
