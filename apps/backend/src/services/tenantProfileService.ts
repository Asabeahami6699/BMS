import {
  assertCompanyLogo,
  companyProfileSchema,
  updateCompanyProfileSchema,
  type CompanyProfile,
  type UpdateCompanyProfileInput
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { getTenantFromStore, upsertTenantInStore } from "./authStore.js";
import { invalidateAuthContextCache } from "./authContextCache.js";
import { invalidateTenantHostCache } from "./tenantHostService.js";

const PROFILE_COLUMNS_BASE = "id, name, phone, email, address, tax_id, logo_url, brand_color";
const PROFILE_COLUMNS = `${PROFILE_COLUMNS_BASE}, font_size_step`;
const PROFILE_COLUMNS_WITH_FEE = `${PROFILE_COLUMNS}, savings_opening_fee_ghs`;
const PROFILE_COLUMNS_WITH_BRIDGE = `${PROFILE_COLUMNS_WITH_FEE}, susu_loan_bridge_enabled`;
const PROFILE_COLUMNS_FULL = `${PROFILE_COLUMNS_WITH_BRIDGE}, owner_alert_phone, customer_account_enabled, customer_withdrawal_enabled`;

const memoryProfiles = new Map<string, CompanyProfile>();
const memoryProfileFetchedAt = new Map<string, number>();
const profileFetchInFlight = new Map<string, Promise<CompanyProfile>>();
const bridgeEnabledCache = new Map<string, { enabled: boolean; expiresAt: number }>();
const PROFILE_CACHE_TTL_MS = 5 * 60_000;

function optionalText(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function fontSizeStepFrom(value: unknown): number {
  const step = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(step) || step < 0 || step > 3) {
    return 0;
  }
  return step;
}

function savingsOpeningFeeFrom(value: unknown): number {
  const amount = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    return 20;
  }
  return Math.round(amount * 100) / 100;
}

function susuLoanBridgeFrom(value: unknown): boolean {
  return value === true || value === "true" || value === 1;
}

function customerAccountEnabledFrom(value: unknown): boolean {
  return value === true || value === "true" || value === 1;
}

function customerWithdrawalEnabledFrom(value: unknown): boolean {
  return value === true || value === "true" || value === 1;
}

function mapRow(tenantId: string, row: Record<string, unknown>, fallbackName?: string): CompanyProfile {
  const email = optionalText(row.email);
  const brandColor = optionalText(row.brand_color);
  const logoUrl = optionalText(row.logo_url);
  return companyProfileSchema.parse({
    tenantId,
    name: optionalText(row.name) ?? fallbackName ?? tenantId,
    phone: optionalText(row.phone),
    ownerAlertPhone: optionalText(row.owner_alert_phone),
    email: email && email.includes("@") ? email : undefined,
    address: optionalText(row.address),
    taxId: optionalText(row.tax_id),
    logoUrl: logoUrl && logoUrl.startsWith("data:image/") ? logoUrl : undefined,
    brandColor: brandColor && /^#[0-9A-Fa-f]{6}$/.test(brandColor) ? brandColor : undefined,
    fontSizeStep: fontSizeStepFrom(row.font_size_step),
    savingsOpeningFeeGhs: savingsOpeningFeeFrom(row.savings_opening_fee_ghs),
    susuLoanBridgeEnabled: susuLoanBridgeFrom(row.susu_loan_bridge_enabled),
    customerAccountEnabled: customerAccountEnabledFrom(row.customer_account_enabled),
    customerWithdrawalEnabled: customerWithdrawalEnabledFrom(row.customer_withdrawal_enabled)
  });
}

function remember(profile: CompanyProfile): CompanyProfile {
  const now = Date.now();
  memoryProfiles.set(profile.tenantId, profile);
  memoryProfileFetchedAt.set(profile.tenantId, now);
  bridgeEnabledCache.set(profile.tenantId, {
    enabled: Boolean(profile.susuLoanBridgeEnabled),
    expiresAt: now + PROFILE_CACHE_TTL_MS
  });
  const existing = getTenantFromStore(profile.tenantId);
  if (existing) {
    upsertTenantInStore({ ...existing, name: profile.name });
  }
  return profile;
}

export function invalidateCompanyProfileCache(tenantId?: string): void {
  if (!tenantId) {
    memoryProfileFetchedAt.clear();
    bridgeEnabledCache.clear();
    return;
  }
  memoryProfileFetchedAt.delete(tenantId);
  bridgeEnabledCache.delete(tenantId);
}

export async function getCompanyProfile(
  tenantId: string,
  options?: { force?: boolean }
): Promise<CompanyProfile> {
  const cached = memoryProfiles.get(tenantId);
  const stored = getTenantFromStore(tenantId);
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return (
      cached ??
      companyProfileSchema.parse({
        tenantId,
        name: stored?.name ?? tenantId
      })
    );
  }

  const fetchedAt = memoryProfileFetchedAt.get(tenantId) ?? 0;
  if (!options?.force && cached && Date.now() - fetchedAt < PROFILE_CACHE_TTL_MS) {
    return cached;
  }

  const inFlight = profileFetchInFlight.get(tenantId);
  if (inFlight && !options?.force) {
    return inFlight;
  }

  const job = (async () => {
    try {
      const selected = await supabase.from("tenants").select(PROFILE_COLUMNS_FULL).eq("id", tenantId).maybeSingle();
      let data = selected.data as Record<string, unknown> | null;
      let error = selected.error;
      if (error && /customer_withdrawal_enabled/i.test(error.message)) {
        const retry = await supabase
          .from("tenants")
          .select(`${PROFILE_COLUMNS_WITH_BRIDGE}, owner_alert_phone, customer_account_enabled`)
          .eq("id", tenantId)
          .maybeSingle();
        data = retry.data as Record<string, unknown> | null;
        error = retry.error;
      }
      if (error && /customer_account_enabled/i.test(error.message)) {
        const retry = await supabase
          .from("tenants")
          .select(`${PROFILE_COLUMNS_WITH_BRIDGE}, owner_alert_phone`)
          .eq("id", tenantId)
          .maybeSingle();
        data = retry.data as Record<string, unknown> | null;
        error = retry.error;
      }
      if (error && /owner_alert_phone/i.test(error.message)) {
        const retry = await supabase.from("tenants").select(PROFILE_COLUMNS_WITH_BRIDGE).eq("id", tenantId).maybeSingle();
        data = retry.data;
        error = retry.error;
      }
      if (error && /susu_loan_bridge_enabled/i.test(error.message)) {
        const retry = await supabase.from("tenants").select(PROFILE_COLUMNS_WITH_FEE).eq("id", tenantId).maybeSingle();
        data = retry.data;
        error = retry.error;
      }
      if (error && /savings_opening_fee_ghs/i.test(error.message)) {
        const retry = await supabase.from("tenants").select(PROFILE_COLUMNS).eq("id", tenantId).maybeSingle();
        data = retry.data;
        error = retry.error;
      }
      if (error && /font_size_step/i.test(error.message)) {
        const retry = await supabase.from("tenants").select(PROFILE_COLUMNS_BASE).eq("id", tenantId).maybeSingle();
        data = retry.data;
        error = retry.error;
      }
      if (error) {
        if (/phone|email|address|tax_id|logo_url|brand_color|column/i.test(error.message) && stored) {
          return cached ?? companyProfileSchema.parse({ tenantId, name: stored.name });
        }
        throw new Error(`Failed to load company profile: ${error.message}`);
      }
      if (!data) {
        return cached ?? companyProfileSchema.parse({ tenantId, name: stored?.name ?? tenantId });
      }
      return remember(mapRow(tenantId, data, stored?.name));
    } finally {
      profileFetchInFlight.delete(tenantId);
    }
  })();

  profileFetchInFlight.set(tenantId, job);
  return job;
}

export async function updateCompanyProfile(
  tenantId: string,
  input: UpdateCompanyProfileInput,
  options?: { allowOwnerAlertPhone?: boolean }
): Promise<CompanyProfile> {
  const parsedResult = updateCompanyProfileSchema.safeParse(input);
  if (!parsedResult.success) {
    throw new Error(parsedResult.error.issues[0]?.message ?? "Invalid company profile");
  }
  const parsed = parsedResult.data;
  assertCompanyLogo(parsed.logoUrl);
  const current = await getCompanyProfile(tenantId);
  const nextOwnerAlertPhone = options?.allowOwnerAlertPhone
    ? parsed.ownerAlertPhone === null
      ? undefined
      : (parsed.ownerAlertPhone ?? current.ownerAlertPhone)
    : current.ownerAlertPhone;
  const next = companyProfileSchema.parse({
    tenantId,
    name: parsed.name.trim(),
    phone: parsed.phone === null ? undefined : (parsed.phone ?? current.phone),
    ownerAlertPhone: nextOwnerAlertPhone,
    email: parsed.email === null ? undefined : (parsed.email ?? current.email),
    address: parsed.address === null ? undefined : (parsed.address ?? current.address),
    taxId: parsed.taxId === null ? undefined : (parsed.taxId ?? current.taxId),
    logoUrl: parsed.logoUrl === null ? undefined : (parsed.logoUrl ?? current.logoUrl),
    brandColor: parsed.brandColor === null ? undefined : (parsed.brandColor ?? current.brandColor),
    fontSizeStep: parsed.fontSizeStep ?? current.fontSizeStep,
    savingsOpeningFeeGhs: parsed.savingsOpeningFeeGhs ?? current.savingsOpeningFeeGhs,
    susuLoanBridgeEnabled: parsed.susuLoanBridgeEnabled ?? current.susuLoanBridgeEnabled,
    customerAccountEnabled: parsed.customerAccountEnabled ?? current.customerAccountEnabled,
    customerWithdrawalEnabled:
      (parsed.customerAccountEnabled ?? current.customerAccountEnabled) &&
      (parsed.customerWithdrawalEnabled ?? current.customerWithdrawalEnabled)
  });

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const profileUpdate: Record<string, unknown> = {
      name: next.name,
      phone: next.phone ?? null,
      email: next.email ?? null,
      address: next.address ?? null,
      tax_id: next.taxId ?? null,
      logo_url: next.logoUrl ?? null,
      brand_color: next.brandColor ?? null,
      font_size_step: next.fontSizeStep,
      savings_opening_fee_ghs: next.savingsOpeningFeeGhs,
      susu_loan_bridge_enabled: next.susuLoanBridgeEnabled,
      customer_account_enabled: next.customerAccountEnabled,
      customer_withdrawal_enabled: next.customerWithdrawalEnabled
    };
    if (options?.allowOwnerAlertPhone) {
      profileUpdate.owner_alert_phone = next.ownerAlertPhone ?? null;
    }
    let payload: Record<string, unknown> = { ...profileUpdate };
    let { error } = await supabase.from("tenants").update(payload).eq("id", tenantId);
    if (error && /owner_alert_phone/i.test(error.message)) {
      if (options?.allowOwnerAlertPhone && next.ownerAlertPhone) {
        throw new Error(
          "Owner alert phone storage is not ready. Apply migration 114_owner_alerts_and_mobilizer_audits.sql in Supabase, then save again."
        );
      }
      const { owner_alert_phone: _ownerPhone, ...withoutOwnerPhone } = payload;
      void _ownerPhone;
      payload = withoutOwnerPhone;
      const retry = await supabase.from("tenants").update(payload).eq("id", tenantId);
      error = retry.error;
    }
    if (error && /customer_withdrawal_enabled/i.test(error.message)) {
      if (next.customerWithdrawalEnabled) {
        throw new Error(
          "Customer withdrawal storage is not ready. Apply migration 137_customer_account_withdrawals.sql in Supabase, then save again."
        );
      }
      const { customer_withdrawal_enabled: _customerWithdrawal, ...withoutCustomerWithdrawal } = payload;
      void _customerWithdrawal;
      payload = withoutCustomerWithdrawal;
      const retry = await supabase.from("tenants").update(payload).eq("id", tenantId);
      error = retry.error;
    }
    if (error && /customer_account_enabled/i.test(error.message)) {
      if (next.customerAccountEnabled) {
        throw new Error(
          "Customer account storage is not ready. Apply migration 132_customer_account_portal.sql in Supabase, then save again."
        );
      }
      const { customer_account_enabled: _customerAccount, ...withoutCustomerAccount } = payload;
      void _customerAccount;
      payload = withoutCustomerAccount;
      const retry = await supabase.from("tenants").update(payload).eq("id", tenantId);
      error = retry.error;
    }
    if (error && /susu_loan_bridge_enabled/i.test(error.message)) {
      if (next.susuLoanBridgeEnabled) {
        throw new Error(
          "Susu–Loans bridge storage is not ready. Apply migration 078_susu_loan_bridge.sql in Supabase, then save again."
        );
      }
      const { susu_loan_bridge_enabled: _bridge, ...withoutBridge } = payload;
      void _bridge;
      payload = withoutBridge;
      const retry = await supabase.from("tenants").update(payload).eq("id", tenantId);
      error = retry.error;
    }
    if (error && /savings_opening_fee_ghs/i.test(error.message)) {
      if (next.savingsOpeningFeeGhs !== 20) {
        throw new Error(
          "Savings opening amount storage is not ready. Apply migration 072_savings_opening_fee.sql in Supabase, then save again."
        );
      }
      const { savings_opening_fee_ghs: _openingFee, ...withoutFee } = payload;
      void _openingFee;
      payload = withoutFee;
      const retry = await supabase.from("tenants").update(payload).eq("id", tenantId);
      error = retry.error;
    }
    if (error && /font_size_step/i.test(error.message)) {
      if (next.fontSizeStep !== 0) {
        throw new Error(
          "Font size storage is not ready. Apply migration 068_tenant_font_size.sql in Supabase, then save again."
        );
      }
      const { font_size_step: _fontSizeStep, ...withoutFont } = payload;
      void _fontSizeStep;
      payload = withoutFont;
      const retry = await supabase.from("tenants").update(payload).eq("id", tenantId);
      error = retry.error;
    }
    if (error) {
      if (/phone|email|address|tax_id|logo_url|brand_color|column/i.test(error.message)) {
        throw new Error(
          "Company profile storage is not ready. Apply migration 065_tenant_company_profile.sql in Supabase, then save again."
        );
      }
      throw new Error(`Failed to save company profile: ${error.message}`);
    }
  }

  invalidateTenantHostCache(tenantId);
  invalidateAuthContextCache({ tenantId });
  return remember(next);
}

/** Keeps the in-memory profile in step when form setup changes the opening amount. */
export function cacheSavingsOpeningFee(tenantId: string, amount: number): void {
  const existing = memoryProfiles.get(tenantId);
  const stored = getTenantFromStore(tenantId);
  const base =
    existing ??
    companyProfileSchema.parse({
      tenantId,
      name: stored?.name ?? tenantId
    });
  memoryProfiles.set(tenantId, {
    ...base,
    savingsOpeningFeeGhs: savingsOpeningFeeFrom(amount)
  });
  if (!existing) {
    memoryProfileFetchedAt.delete(tenantId);
  }
}

export async function getSavingsOpeningFeeGhs(tenantId: string): Promise<number> {
  const profile = await getCompanyProfile(tenantId);
  return savingsOpeningFeeFrom(profile.savingsOpeningFeeGhs);
}

/**
 * Resolves the Super-Admin-locked owner alert phone for instant financial SMS notifications.
 * Falls back to `tenants.phone` only if `owner_alert_phone` has not been set yet.
 */
export async function getTenantOwnerAlertTarget(tenantId: string): Promise<{
  tenantName: string;
  phone: string | null;
  source: "owner_alert_phone" | "company_phone" | "none";
}> {
  const profile = await getCompanyProfile(tenantId);
  if (profile.ownerAlertPhone?.trim()) {
    return {
      tenantName: profile.name,
      phone: profile.ownerAlertPhone.trim(),
      source: "owner_alert_phone"
    };
  }
  if (profile.phone?.trim()) {
    return {
      tenantName: profile.name,
      phone: profile.phone.trim(),
      source: "company_phone"
    };
  }
  return {
    tenantName: profile.name,
    phone: null,
    source: "none"
  };
}

/** Keeps the in-memory profile in step when platform onboarding sets an owner alert phone. */
export function cacheOwnerAlertPhone(tenantId: string, name: string, ownerAlertPhone?: string): void {
  const existing = memoryProfiles.get(tenantId);
  const base =
    existing ??
    companyProfileSchema.parse({
      tenantId,
      name
    });
  memoryProfiles.set(tenantId, {
    ...base,
    name,
    ownerAlertPhone: ownerAlertPhone?.trim() || undefined
  });
  if (!existing) {
    memoryProfileFetchedAt.delete(tenantId);
  }
}

/** Fast cached read of the Susu↔Loans bridge opt-in (default false). */
export async function getSusuLoanBridgeEnabled(tenantId: string): Promise<boolean> {
  const now = Date.now();
  const cachedBridge = bridgeEnabledCache.get(tenantId);
  if (cachedBridge && cachedBridge.expiresAt > now) {
    return cachedBridge.enabled;
  }
  const cachedProfile = memoryProfiles.get(tenantId);
  const fetchedAt = memoryProfileFetchedAt.get(tenantId);
  if (cachedProfile && fetchedAt !== undefined && now - fetchedAt < PROFILE_CACHE_TTL_MS) {
    const enabled = Boolean(cachedProfile.susuLoanBridgeEnabled);
    bridgeEnabledCache.set(tenantId, { enabled, expiresAt: now + PROFILE_CACHE_TTL_MS });
    return enabled;
  }
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return Boolean(cachedProfile?.susuLoanBridgeEnabled);
  }
  const { data, error } = await supabase
    .from("tenants")
    .select("susu_loan_bridge_enabled")
    .eq("id", tenantId)
    .maybeSingle();
  if (error) {
    if (/susu_loan_bridge_enabled/i.test(error.message)) {
      bridgeEnabledCache.set(tenantId, { enabled: false, expiresAt: now + PROFILE_CACHE_TTL_MS });
      return false;
    }
    throw new Error(`Failed to load Susu–Loans bridge setting: ${error.message}`);
  }
  const enabled = susuLoanBridgeFrom((data as { susu_loan_bridge_enabled?: unknown } | null)?.susu_loan_bridge_enabled);
  bridgeEnabledCache.set(tenantId, { enabled, expiresAt: now + PROFILE_CACHE_TTL_MS });
  return enabled;
}
