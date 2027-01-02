import {
  CUSTOMER_ACCOUNT_AMOUNTS_UNLOCK_MS,
  CUSTOMER_ACCOUNT_BALANCE_UNLOCK_MS,
  CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS,
  CUSTOMER_ACCOUNT_SECURITY_MAX_ATTEMPTS,
  customerAccountSecurityQuestionLabel,
  normalizeCustomerAccountSecurityAnswer,
  normalizeGhanaPhone,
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
import { getCustomerById } from "./customerService.js";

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

function pinKey(tenantId: string, phone: string): string {
  return `${tenantId}:${phone}`;
}

function phoneKey(raw: string): string {
  return normalizeGhanaPhone(raw) ?? raw;
}

async function resolvePhone(tenantId: string, customerId: string, phone: string): Promise<string> {
  if (phone) {
    return phoneKey(phone);
  }
  const customer = await getCustomerById(tenantId, customerId);
  return customer?.phone ? phoneKey(customer.phone) : "";
}

function pickCanonicalPin(rows: PinRecord[]): PinRecord | null {
  if (rows.length === 0) {
    return null;
  }
  return (
    rows.find((row) => pinIsLocked(row)) ??
    rows.find((row) => row.securityQuestion && row.securityAnswerHash) ??
    rows[0] ??
    null
  );
}

function migrationError(message: string): Error {
  return new Error(
    /does not exist|schema cache|could not find the (table|column)/i.test(message)
      ? "Customer PIN storage is not ready. Apply migrations 133 to 138 in Supabase, then try again."
      : message
  );
}

function phonePinAlreadySet(message: string): boolean {
  return /customer_account_pins_phone_uidx|duplicate key value violates unique constraint/i.test(message);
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
  const resolvedPhone = await resolvePhone(tenantId, customerId, phone);
  if (resolvedPhone) {
    return pickCanonicalPin(await loadPinsForPhone(tenantId, resolvedPhone));
  }
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return [...memoryPins.values()].find((row) => row.tenantId === tenantId && row.customerId === customerId) ?? null;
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
  const normalized = phoneKey(phone);
  if (!supabase) {
    return [...memoryPins.values()].filter((row) => row.tenantId === tenantId && phoneKey(row.phone) === normalized);
  }
  const first = await supabase
    .from("customer_account_pins")
    .select(`customer_id, ${PIN_SELECT_RECOVERY}`)
    .eq("tenant_id", tenantId)
    .eq("phone_normalized", normalized);
  const loaded =
    first.error && missingRecoveryColumns(first.error.message)
      ? await supabase
          .from("customer_account_pins")
          .select(`customer_id, ${PIN_SELECT_BASE}`)
          .eq("tenant_id", tenantId)
          .eq("phone_normalized", normalized)
      : first;
  if (loaded.error) {
    throw migrationError(`Failed to load account PINs: ${loaded.error.message}`);
  }
  return (loaded.data ?? []).map((row) =>
    mapPinRow(tenantId, String(row.customer_id), String(row.phone_normalized ?? phone), row)
  );
}

async function savePin(record: PinRecord): Promise<void> {
  const phone = phoneKey(record.phone);
  const next = { ...record, phone };
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memoryPins.set(pinKey(next.tenantId, phone), next);
    return;
  }
  const extras = (await loadPinsForPhone(next.tenantId, phone)).filter(
    (row) => row.customerId !== next.customerId
  );
  if (extras.length > 0) {
    const { error: deleteError } = await supabase
      .from("customer_account_pins")
      .delete()
      .eq("tenant_id", next.tenantId)
      .eq("phone_normalized", phone)
      .neq("customer_id", next.customerId);
    if (deleteError) {
      throw migrationError(`Failed to save account PIN: ${deleteError.message}`);
    }
  }
  const { error } = await supabase.from("customer_account_pins").upsert(
    {
      tenant_id: next.tenantId,
      customer_id: next.customerId,
      phone_normalized: phone,
      pin_hash: next.pinHash,
      failed_attempts: next.failedAttempts,
      locked_until: next.lockedUntil ? new Date(next.lockedUntil).toISOString() : null,
      locked: next.locked,
      security_question: next.securityQuestion,
      security_answer_hash: next.securityAnswerHash,
      security_failed_attempts: next.securityFailedAttempts,
      updated_at: new Date().toISOString()
    },
    { onConflict: "tenant_id,customer_id" }
  );
  if (error) {
    if (phonePinAlreadySet(error.message)) {
      throw new Error("A PIN is already set for this phone. Sign in with that PIN.");
    }
    throw migrationError(`Failed to save account PIN: ${error.message}`);
  }
}

async function deletePin(tenantId: string, customerId: string, phone: string): Promise<void> {
  const resolvedPhone = await resolvePhone(tenantId, customerId, phone);
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    if (resolvedPhone) {
      memoryPins.delete(pinKey(tenantId, resolvedPhone));
    }
    for (const [key, row] of memoryPins) {
      if (row.tenantId === tenantId && row.customerId === customerId) {
        memoryPins.delete(key);
      }
    }
    return;
  }
  let query = supabase.from("customer_account_pins").delete().eq("tenant_id", tenantId);
  query = resolvedPhone ? query.eq("phone_normalized", resolvedPhone) : query.eq("customer_id", customerId);
  const { error } = await query;
  if (error) {
    throw migrationError(`Failed to reset account PIN: ${error.message}`);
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
  const record = pickCanonicalPin(rows);
  if (!record) {
    return [];
  }
  return [
    {
      customerId: record.customerId,
      pinSet: true,
      pinLocked: rows.some((row) => pinIsLocked(row))
    }
  ];
}

export async function getCustomerAccountPhonePinStatus(
  tenantId: string,
  phone: string
): Promise<{ pinSet: boolean; pinLocked: boolean }> {
  const rows = await loadPinsForPhone(tenantId, phone);
  return {
    pinSet: rows.length > 0,
    pinLocked: rows.some((row) => pinIsLocked(row))
  };
}

async function unlockSession(session: CustomerAccountSession, scope: "balance" | "amounts"): Promise<void> {
  const now = Date.now();
  await updateCustomerAccountSessionUnlock(session.tokenHash, {
    amountsUnlockedUntil: now + CUSTOMER_ACCOUNT_AMOUNTS_UNLOCK_MS,
    ...(scope === "balance" ? { balanceUnlockedUntil: now + CUSTOMER_ACCOUNT_BALANCE_UNLOCK_MS } : {})
  });
}

async function verifyPin(session: CustomerAccountSession, pin: string): Promise<PinRecord> {
  const rows = await loadPinsForPhone(session.tenantId, session.phone);
  const record = pickCanonicalPin(rows);
  if (!record) {
    throw new Error("Set a 6-digit PIN before viewing balances.");
  }
  if (rows.some((row) => pinIsLocked(row)) || pinIsLocked(record)) {
    throw new Error("PIN is locked after 3 wrong tries. Answer your security question or visit the office.");
  }
  const matched = rows.find((row) => verifyPassword(pin, row.pinHash));
  if (!matched) {
    const failedAttempts = record.failedAttempts + 1;
    const locked = failedAttempts >= CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS;
    await savePin({ ...record, failedAttempts, locked, lockedUntil: null });
    throw new Error(attemptsMessage(CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS - failedAttempts));
  }
  const consolidated = {
    ...record,
    customerId: matched.customerId,
    pinHash: matched.pinHash,
    securityQuestion: record.securityQuestion ?? matched.securityQuestion,
    securityAnswerHash: record.securityAnswerHash ?? matched.securityAnswerHash,
    failedAttempts: 0,
    lockedUntil: null,
    locked: false
  };
  if (
    rows.length > 1 ||
    record.failedAttempts > 0 ||
    record.lockedUntil ||
    record.locked ||
    record.pinHash !== matched.pinHash
  ) {
    await savePin(consolidated);
  }
  return consolidated;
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

export async function verifyCustomerAccountPin(
  session: CustomerAccountSession,
  pin: string
): Promise<void> {
  await verifyPin(session, pin);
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
  assertNewPinDifferent(record, pin);
  await savePin({
    ...record,
    pinHash: hashPassword(pin),
    failedAttempts: 0,
    lockedUntil: null,
    locked: false,
    securityFailedAttempts: 0
  });
}

export async function getCustomerAccountPinStaffStatus(
  tenantId: string,
  customerId: string
): Promise<{
  pinSet: boolean;
  pinLocked: boolean;
  securityLocked: boolean;
  failedAttempts: number;
}> {
  const record = await loadPin(tenantId, customerId, "");
  return {
    pinSet: Boolean(record),
    pinLocked: pinIsLocked(record),
    securityLocked: securityIsLocked(record),
    failedAttempts: record?.failedAttempts ?? 0
  };
}

export async function resetCustomerAccountPinByStaff(tenantId: string, customerId: string): Promise<void> {
  await deletePin(tenantId, customerId, "");
}

export function customerAccountBalanceIsVisible(session: CustomerAccountSession, pinSet: boolean): boolean {
  return pinSet && customerAccountUnlockActive(session.balanceUnlockedUntil);
}
