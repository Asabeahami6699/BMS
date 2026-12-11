import {
  createTenantAdminSchema,
  createTenantSchema,
  createTenantUserBaseSchema,
  withBranchAssignmentRefine,
  isTenantSubdomain,
  tenantSubdomainSchema,
  loginSchema,
  resetUserPasswordSchema,
  roleSchema,
  isBuiltinRole,
  scopeTypeSchema,
  updateTenantUserSchema,
  roleRequiresBranch,
  roleRequiresTransactionPin,
  isHomeSusuOnlyTenant,
  HOME_SUSU_ONLY_STAFF_ROLES,
  type Role,
  type ScopeType,
  type UserJobTitle
} from "@bms/shared";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { env, getSupabaseJwtSecret } from "../config/env.js";
import { getPermissionsForRole } from "../config/permissions.js";
import {
  loadTenantPermissionInputs,
  permissionsForLoadedInputs,
  resolvePermissionsForTenantUser
} from "./builtinRolePermissionService.js";
import { assertValidUserJobTitle, parseProfileJobTitle, tenantJobTitleExists } from "./tenantJobTitleService.js";
import { isSupabaseAuthNetworkError } from "../lib/networkError.js";
import {
  decodeSupabaseAccessTokenClaims,
  verifySupabaseAccessToken
} from "../lib/supabaseJwt.js";
import { listBranches } from "./branchService.js";
import { getSupabaseAdminClient, getSupabaseAuthClient } from "../config/supabaseClient.js";
import {
  deleteCachedAuthContext,
  getCachedAuthContext,
  invalidateAuthContextCache,
  resolveWithInFlightDedupe,
  setCachedAuthContext
} from "./authContextCache.js";
import { assertLoginMatchesHost } from "./tenantHostService.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { UserContext } from "../types/express.js";
import {
  createSession,
  deleteStoredAuthUser,
  findUserByEmail,
  findUserById,
  getTenantFromStore,
  listUsersByTenant,
  listTenantsFromStore,
  removeTenantFromStore,
  resolveSession,
  revokeSession,
  saveAuthUser,
  updateStoredAuthUser,
  upsertTenantInStore,
  type StoredAuthUser,
  type StoredTenant
} from "./authStore.js";
import { hashPassword, verifyPassword } from "./password.js";
import { seedTransactionPinResetForNewUser } from "./transactionPinService.js";
import { loadTenantModules, reloadTenantModulesFromDb, saveTenantModules, toTenantRecord } from "./tenantModuleService.js";
import { loadTenantAddons, saveTenantAddons } from "./tenantAddonService.js";
import type { TenantProductModule } from "@bms/shared";
import type { TenantAddon } from "@bms/shared";
import { updateTenantModulesSchema, updateTenantAddonsSchema } from "@bms/shared";

export type LoginResult = {
  accessToken: string;
  refreshToken?: string;
  user: UserContext & { email: string; fullName?: string };
};

async function enrichTenantContext(
  context: UserContext & { email?: string; fullName?: string }
): Promise<UserContext & { email?: string; fullName?: string }> {
  if (context.role === "super_admin" || !context.tenantId || context.tenantId === "platform") {
    return {
      ...context,
      permissions: isBuiltinRole(context.role)
        ? getPermissionsForRole(context.role)
        : [],
      tenantName: context.tenantId === "platform" ? "aabanker Platform" : undefined,
      subscribedModules: [],
      subscribedAddons: [],
      reportsAnalytics: true
    };
  }

  const supabase = getSupabaseAdminClient();
  const [modules, addons, tenantLookup, permissionInputs] = await Promise.all([
    reloadTenantModulesFromDb(context.tenantId),
    loadTenantAddons(context.tenantId),
    supabase
      ? (async () => {
          const selected = await supabase
            .from("tenants")
            .select("name, subscription_status, subdomain, susu_loan_bridge_enabled")
            .eq("id", context.tenantId)
            .maybeSingle();
          if (selected.error && /susu_loan_bridge_enabled/i.test(selected.error.message)) {
            const withoutBridge = await supabase
              .from("tenants")
              .select("name, subscription_status, subdomain")
              .eq("id", context.tenantId)
              .maybeSingle();
            if (withoutBridge.error && /subdomain/i.test(withoutBridge.error.message)) {
              return supabase
                .from("tenants")
                .select("name, subscription_status")
                .eq("id", context.tenantId)
                .maybeSingle();
            }
            return withoutBridge;
          }
          if (selected.error && /subdomain/i.test(selected.error.message)) {
            return supabase
              .from("tenants")
              .select("name, subscription_status")
              .eq("id", context.tenantId)
              .maybeSingle();
          }
          return selected;
        })()
      : Promise.resolve(null),
    loadTenantPermissionInputs(context.tenantId, context.role, context.userId)
  ]);
  const tenantRow = tenantLookup?.data as
    | {
        name: string;
        subscription_status: string;
        subdomain?: string | null;
        susu_loan_bridge_enabled?: boolean | null;
      }
    | null
    | undefined;
  const currentTenant = getTenantFromStore(context.tenantId);
  const resolvedSubdomain =
    tenantRow?.subdomain && isTenantSubdomain(tenantRow.subdomain)
      ? tenantRow.subdomain.toLowerCase()
      : currentTenant?.subdomain && isTenantSubdomain(currentTenant.subdomain)
        ? currentTenant.subdomain.toLowerCase()
        : isTenantSubdomain(context.tenantId)
          ? context.tenantId.toLowerCase()
          : undefined;
  if (currentTenant || tenantRow) {
    upsertTenantInStore({
      id: context.tenantId,
      name: tenantRow?.name ?? currentTenant?.name ?? context.tenantId,
      subscriptionStatus: tenantRow
        ? tenantRow.subscription_status === "inactive"
          ? "inactive"
          : "active"
        : (currentTenant?.subscriptionStatus ?? "active"),
      accountNumberPrefix: currentTenant?.accountNumberPrefix,
      subscribedModules: modules,
      subscribedAddons: addons,
      subdomain: resolvedSubdomain,
      createdAt: currentTenant?.createdAt ?? new Date().toISOString()
    });
  }
  const permissions = await permissionsForLoadedInputs(
    context.tenantId,
    context.role,
    modules,
    permissionInputs
  );
  const resolvedTenant = getTenantFromStore(context.tenantId);
  return {
    ...context,
    permissions,
    tenantName: resolvedTenant?.name,
    tenantSubdomain: subdomainForTenant(context.tenantId, resolvedTenant),
    subscribedModules: modules,
    subscribedAddons: addons,
    reportsAnalytics: resolvedTenant?.subscriptionStatus !== "inactive",
    susuLoanBridgeEnabled: tenantRow?.susu_loan_bridge_enabled === true
  };
}

function subdomainForTenant(tenantId: string | undefined, tenant: { subdomain?: string; id?: string } | undefined): string | undefined {
  if (!tenantId || tenantId === "platform") {
    return undefined;
  }
  if (tenant?.subdomain && isTenantSubdomain(tenant.subdomain)) {
    return tenant.subdomain.toLowerCase();
  }
  return isTenantSubdomain(tenantId) ? tenantId.toLowerCase() : undefined;
}

function toUserContext(user: StoredAuthUser): UserContext & { email: string; fullName?: string } {
  const tenantId = user.tenantId ?? "platform";
  const modules =
    user.tenantId && user.tenantId !== "platform"
      ? getTenantFromStore(user.tenantId)?.subscribedModules
      : undefined;
  const tenant = user.tenantId ? getTenantFromStore(user.tenantId) : undefined;
  return {
    userId: user.id,
    tenantId,
    role: user.role,
    scopeType: user.scopeType,
    branchId: user.branchId,
    permissions: isBuiltinRole(user.role) ? getPermissionsForRole(user.role) : [],
    email: user.email,
    fullName: user.fullName,
    subscribedModules: modules ?? (user.role === "super_admin" ? [] : undefined),
    subscribedAddons: user.tenantId ? getTenantFromStore(user.tenantId)?.subscribedAddons ?? [] : [],
    reportsAnalytics: user.role === "super_admin" ? true : tenant?.subscriptionStatus === "active",
    tenantName:
      user.role === "super_admin"
        ? "aabanker Platform"
        : tenant?.name
  };
}

function assertTenantActive(tenantId: string | null): void {
  if (!tenantId) {
    return;
  }
  const tenant = getTenantFromStore(tenantId);
  if (tenant && tenant.subscriptionStatus === "inactive") {
    throw new Error("Company subscription is inactive. Contact platform support.");
  }
}

export async function loginWithCredentials(
  raw: unknown
): Promise<LoginResult> {
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Invalid email or password");
  }

  const email = parsed.data.email.toLowerCase();
  const supabase = getSupabaseAdminClient();
  const authClient = getSupabaseAuthClient();

  if (supabase && authClient) {
    const { data: signInData, error: signInError } = await authClient.auth.signInWithPassword({
      email: parsed.data.email,
      password: parsed.data.password
    });
    if (signInError || !signInData.session) {
      throw new Error("Invalid email or password");
    }

    const authUserId = signInData.user.id;
    let profile = (
      await supabase
        .from("users")
        .select("id, tenant_id, role, scope_type, branch_id, email, full_name, status")
        .eq("auth_user_id", authUserId)
        .maybeSingle()
    ).data;

    if (!profile) {
      profile = (
        await supabase
          .from("users")
          .select("id, tenant_id, role, scope_type, branch_id, email, full_name, status")
          .ilike("email", email)
          .maybeSingle()
      ).data;

      if (profile) {
        await supabase.from("users").update({ auth_user_id: authUserId }).eq("id", profile.id);
      }
    }

    if (!profile) {
      throw new Error("User profile not found for this account");
    }

    if (profile.status === "inactive") {
      throw new Error("This account is inactive. Contact your administrator.");
    }

    const roleParsed = parseProfileJobTitle(profile.role);
    const scopeParsed = scopeTypeSchema.safeParse(profile.scope_type);
    if (!roleParsed || !scopeParsed.success) {
      throw new Error("User profile has invalid role or scope");
    }

    const tenantId = profile.tenant_id ?? "platform";
    const [userContext] = await Promise.all([
      enrichTenantContext({
        userId: profile.id,
        tenantId,
        role: roleParsed,
        scopeType: scopeParsed.data,
        branchId: profile.branch_id ?? undefined,
        permissions: getPermissionsForRole(
          roleSchema.safeParse(roleParsed).success ? (roleParsed as Role) : "admin"
        ),
        email: profile.email ?? parsed.data.email,
        fullName: profile.full_name ?? undefined
      }),
      assertLoginMatchesHost(profile.tenant_id ?? null, parsed.data.tenantSubdomain),
      !roleSchema.safeParse(roleParsed).success && profile.tenant_id
        ? assertValidUserJobTitle(profile.tenant_id, roleParsed)
        : Promise.resolve()
    ]);
    if (profile.tenant_id && userContext.reportsAnalytics === false) {
      throw new Error("Company subscription is inactive. Contact platform support.");
    }

    return {
      accessToken: signInData.session.access_token,
      refreshToken: signInData.session.refresh_token,
      user: userContext as UserContext & { email: string; fullName?: string }
    };
  }

  const user = findUserByEmail(email);
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    throw new Error("Invalid email or password");
  }

  if (user.status === "inactive") {
    throw new Error("This account is inactive. Contact your administrator.");
  }

  assertTenantActive(user.tenantId);
  await assertLoginMatchesHost(user.tenantId, parsed.data.tenantSubdomain);
  const accessToken = createSession(user.id);
  const userContext = await enrichTenantContext(toUserContext(user));
  return { accessToken, user: userContext as UserContext & { email: string; fullName?: string } };
}

type UserProfileRow = {
  id: string;
  tenant_id: string | null;
  role: string;
  scope_type: string;
  branch_id: string | null;
  email: string | null;
  full_name: string | null;
  status: string;
};

let loggedAuthFallback = false;

async function userContextFromProfile(
  supabase: SupabaseClient,
  profile: UserProfileRow,
  emailFallback?: string
): Promise<(UserContext & { email?: string; fullName?: string }) | undefined> {
  const roleParsed = parseProfileJobTitle(profile.role);
  const scopeParsed = scopeTypeSchema.safeParse(profile.scope_type);
  if (!roleParsed || !scopeParsed.success) {
    return undefined;
  }

  if (!roleSchema.safeParse(roleParsed).success && profile.tenant_id) {
    const valid = await tenantJobTitleExists(profile.tenant_id, roleParsed);
    if (!valid) {
      return undefined;
    }
  }

  if (profile.status === "inactive") {
    return undefined;
  }

  const enriched = await enrichTenantContext({
    userId: profile.id,
    tenantId: profile.tenant_id ?? "platform",
    role: roleParsed,
    scopeType: scopeParsed.data,
    branchId: profile.branch_id ?? undefined,
    permissions: [],
    email: profile.email ?? emailFallback,
    fullName: profile.full_name ?? undefined
  });

  if (profile.tenant_id && enriched.reportsAnalytics === false) {
    return undefined;
  }

  return enriched;
}

async function loadUserContextByAuthUserId(
  supabase: SupabaseClient,
  authUserId: string,
  emailFallback?: string
): Promise<(UserContext & { email?: string; fullName?: string }) | undefined> {
  const { data: profile } = await supabase
    .from("users")
    .select("id, tenant_id, role, scope_type, branch_id, email, full_name, status")
    .eq("auth_user_id", authUserId)
    .maybeSingle();

  if (!profile) {
    return undefined;
  }

  return userContextFromProfile(supabase, profile as UserProfileRow, emailFallback);
}

const revokedAccessTokens = new Map<string, number>();

function hashAccessToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function pruneRevokedTokens(): void {
  const now = Date.now();
  for (const [digest, expiresAt] of revokedAccessTokens.entries()) {
    if (expiresAt <= now) {
      revokedAccessTokens.delete(digest);
    }
  }
}

function isAccessTokenRevoked(token: string): boolean {
  const expiresAt = revokedAccessTokens.get(hashAccessToken(token));
  if (!expiresAt) {
    return false;
  }
  if (expiresAt <= Date.now()) {
    revokedAccessTokens.delete(hashAccessToken(token));
    return false;
  }
  return true;
}

async function resolveAuthUserIdFromAccessToken(
  supabase: SupabaseClient,
  token: string
): Promise<{ authUserId: string; email?: string } | undefined> {
  if (isAccessTokenRevoked(token)) {
    return undefined;
  }

  let networkError: unknown = null;
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (!error && data.user?.id) {
      return { authUserId: data.user.id, email: data.user.email };
    }
    if (error && isSupabaseAuthNetworkError(error)) {
      networkError = error;
    } else {
      // Token was explicitly rejected by Supabase Auth (invalid/forged/expired/revoked).
      return undefined;
    }
  } catch (error) {
    if (!isSupabaseAuthNetworkError(error)) {
      throw error;
    }
    networkError = error;
  }

  // Only allow offline verification during a verified Supabase Auth network outage,
  // and ONLY with cryptographic HS256 signature verification via SUPABASE_JWT_SECRET.
  const jwtSecret = getSupabaseJwtSecret();
  if (!jwtSecret) {
    if (!loggedAuthFallback) {
      loggedAuthFallback = true;
      console.warn(
        "[auth] Supabase Auth API unreachable and SUPABASE_JWT_SECRET is not set. " +
          "Refusing unsigned JWT claims; set SUPABASE_JWT_SECRET for secure offline verification."
      );
    }
    throw networkError instanceof Error ? networkError : new Error("Supabase Auth unreachable");
  }

  const claims = verifySupabaseAccessToken(token, jwtSecret);
  if (!claims) {
    return undefined;
  }

  return { authUserId: claims.sub, email: claims.email };
}

export async function resolveUserFromAccessToken(
  token: string
): Promise<(UserContext & { email?: string; fullName?: string }) | undefined> {
  if (isAccessTokenRevoked(token)) {
    return undefined;
  }

  const supabase = getSupabaseAdminClient();
  if (supabase && !token.startsWith("sess_")) {
    const tokenDigest = hashAccessToken(token);
    const cached = getCachedAuthContext(tokenDigest);
    if (cached) {
      return cached;
    }
    return resolveWithInFlightDedupe(tokenDigest, async () => {
      const resolved = await resolveAuthUserIdFromAccessToken(supabase, token);
      if (!resolved) {
        return undefined;
      }

      const context = await loadUserContextByAuthUserId(supabase, resolved.authUserId, resolved.email);
      if (context && !isAccessTokenRevoked(token)) {
        const claims = decodeSupabaseAccessTokenClaims(token);
        const tokenExpMs = claims?.exp ? claims.exp * 1000 : undefined;
        setCachedAuthContext(tokenDigest, context, tokenExpMs);
      }
      return context;
    });
  }

  const stored = resolveSession(token);
  if (!stored) {
    return undefined;
  }
  assertTenantActive(stored.tenantId);
  return enrichTenantContext(toUserContext(stored));
}

export function logoutAccessToken(token: string): void {
  if (token.startsWith("sess_")) {
    revokeSession(token);
    return;
  }
  if (!token) {
    return;
  }
  pruneRevokedTokens();
  const claims = decodeSupabaseAccessTokenClaims(token);
  // Keep in denylist until token expiry (or 1 hour fallback), capped to avoid unbounded memory growth.
  const expiresAt = claims?.exp ? claims.exp * 1000 : Date.now() + 60 * 60_000;
  if (revokedAccessTokens.size >= 10_000) {
    const oldest = revokedAccessTokens.keys().next().value;
    if (oldest) {
      revokedAccessTokens.delete(oldest);
    }
  }
  const digest = hashAccessToken(token);
  revokedAccessTokens.set(digest, expiresAt);
  deleteCachedAuthContext(digest);

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    void supabase.auth.admin.signOut(token, "local").catch(() => undefined);
  }
}

export async function listPlatformTenants() {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return listTenantsFromStore().filter((t) => t.id !== "platform");
  }

  const { data: rows, error } = await supabase
    .from("tenants")
    .select("id, name, subscription_status, created_at, subdomain, plan_id, period_start, period_end, billing_status")
    .neq("id", "platform")
    .order("name");
  let tenantRows = rows as Array<{
    id: string;
    name: string;
    subscription_status: string;
    created_at?: string;
    subdomain?: string | null;
    plan_id?: string | null;
    period_start?: string | null;
    period_end?: string | null;
    billing_status?: string | null;
  }> | null;
  let listError = error;
  if (listError && /plan_id|period_start|billing_status/i.test(listError.message)) {
    const retry = await supabase
      .from("tenants")
      .select("id, name, subscription_status, created_at, subdomain")
      .neq("id", "platform")
      .order("name");
    tenantRows = (retry.data ?? null) as typeof tenantRows;
    listError = retry.error;
  }
  if (listError && /subdomain/i.test(listError.message)) {
    const retry = await supabase
      .from("tenants")
      .select("id, name, subscription_status, created_at")
      .neq("id", "platform")
      .order("name");
    tenantRows = (retry.data ?? null) as typeof tenantRows;
    listError = retry.error;
  }

  if (listError || !tenantRows) {
    console.warn(`[tenants] Supabase list failed: ${listError?.message ?? "unknown"}`);
    return listTenantsFromStore().filter((t) => t.id !== "platform");
  }

  const result = [];
  for (const row of tenantRows) {
    const modules = await loadTenantModules(row.id);
    const addons = await loadTenantAddons(row.id);
    const subdomain =
      "subdomain" in row && typeof row.subdomain === "string" && isTenantSubdomain(row.subdomain)
        ? row.subdomain.toLowerCase()
        : isTenantSubdomain(row.id)
          ? row.id.toLowerCase()
          : undefined;
    const billingStatus =
      row.billing_status === "active" ||
      row.billing_status === "due_soon" ||
      row.billing_status === "grace" ||
      row.billing_status === "suspended" ||
      row.billing_status === "none"
        ? row.billing_status
        : undefined;
    const tenant: StoredTenant = {
      id: row.id,
      name: row.name,
      subscriptionStatus: row.subscription_status === "inactive" ? "inactive" : "active",
      subscribedModules: modules,
      subscribedAddons: addons,
      subdomain,
      createdAt: row.created_at ?? new Date().toISOString(),
      planId: row.plan_id ?? null,
      periodStart: row.period_start ?? null,
      periodEnd: row.period_end ?? null,
      billingStatus
    };
    upsertTenantInStore(tenant);
    result.push(toTenantRecord(tenant));
  }

  const remoteIds = new Set(result.map((t) => t.id));
  for (const local of listTenantsFromStore()) {
    if (local.id === "platform") {
      continue;
    }
    if (!remoteIds.has(local.id)) {
      removeTenantFromStore(local.id);
    }
  }

  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export async function createPlatformTenant(raw: unknown): Promise<StoredTenant> {
  const parsed = createTenantSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid tenant payload");
  }

  const supabase = getSupabaseAdminClient();
  const tenant: StoredTenant = {
    id: parsed.data.id,
    name: parsed.data.name,
    subscriptionStatus: parsed.data.subscriptionStatus,
    subscribedModules: parsed.data.subscribedModules as TenantProductModule[],
    subscribedAddons: (parsed.data.subscribedAddons ?? []) as TenantAddon[],
    subdomain: parsed.data.id,
    createdAt: new Date().toISOString()
  };

  if (supabase) {
    const baseInsert: Record<string, unknown> = {
      id: tenant.id,
      name: tenant.name,
      subscription_status: tenant.subscriptionStatus,
      subdomain: tenant.subdomain
    };
    if (parsed.data.ownerAlertPhone) {
      baseInsert.owner_alert_phone = parsed.data.ownerAlertPhone;
    }
    const inserted = await supabase.from("tenants").insert(baseInsert);
    let error = inserted.error;
    if (error && /owner_alert_phone/i.test(error.message)) {
      const { owner_alert_phone: _ignored, ...withoutOwnerPhone } = baseInsert;
      void _ignored;
      const retry = await supabase.from("tenants").insert(withoutOwnerPhone);
      error = retry.error;
    }
    if (error && /subdomain/i.test(error.message)) {
      const retry = await supabase.from("tenants").insert({
        id: tenant.id,
        name: tenant.name,
        subscription_status: tenant.subscriptionStatus
      });
      error = retry.error;
    }
    if (error) {
      throw new Error(`Failed to create tenant: ${error.message}`);
    }
  } else if (getTenantFromStore(tenant.id)) {
    throw new Error("Tenant already exists");
  }

  const saved = upsertTenantInStore(tenant);
  if (parsed.data.ownerAlertPhone) {
    const { cacheOwnerAlertPhone } = await import("./tenantProfileService.js");
    cacheOwnerAlertPhone(saved.id, saved.name, parsed.data.ownerAlertPhone);
  }
  await saveTenantModules(saved.id, parsed.data.subscribedModules as TenantProductModule[]);
  await saveTenantAddons(saved.id, (parsed.data.subscribedAddons ?? []) as TenantAddon[]);
  return toTenantRecord(getTenantFromStore(saved.id)!);
}

export async function updateTenantSubdomain(
  tenantId: string,
  subdomain: string
): Promise<ReturnType<typeof toTenantRecord>> {
  if (tenantId === "platform") {
    throw new Error("The platform address cannot be changed.");
  }
  const parsed = tenantSubdomainSchema.safeParse(subdomain);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? "Invalid web address");
  }
  const nextSubdomain = parsed.data;
  const supabase = getSupabaseAdminClient();
  if (!getTenantFromStore(tenantId)) {
    if (!supabase) {
      throw new Error("Tenant not found");
    }
    const { data, error } = await supabase.from("tenants").select("id, name, subscription_status").eq("id", tenantId).maybeSingle();
    if (error || !data) {
      throw new Error("Tenant not found");
    }
    upsertTenantInStore({
      id: data.id,
      name: data.name,
      subscriptionStatus: data.subscription_status === "inactive" ? "inactive" : "active",
      subdomain: nextSubdomain,
      createdAt: new Date().toISOString()
    });
  }

  if (supabase) {
    const { error } = await supabase.from("tenants").update({ subdomain: nextSubdomain }).eq("id", tenantId);
    if (error && /subdomain/i.test(error.message)) {
      throw new Error(
        "Company address storage is not ready. Apply migration 074_tenant_subdomain.sql in Supabase, then save again."
      );
    }
    if (error && /duplicate|unique/i.test(error.message)) {
      throw new Error("That web address is already used.");
    }
    if (error) {
      throw new Error(`Failed to save web address: ${error.message}`);
    }
  }

  const current = getTenantFromStore(tenantId);
  if (!current) {
    throw new Error("Tenant not found");
  }
  return toTenantRecord(upsertTenantInStore({ ...current, subdomain: nextSubdomain }));
}

export async function updateTenantAddons(
  tenantId: string,
  raw: unknown
): Promise<ReturnType<typeof toTenantRecord>> {
  const parsed = updateTenantAddonsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Invalid add-ons payload");
  }
  const existing = getTenantFromStore(tenantId);
  if (!existing) {
    throw new Error("Tenant not found");
  }
  await saveTenantAddons(tenantId, parsed.data.subscribedAddons);
  return toTenantRecord(getTenantFromStore(tenantId)!);
}

export async function updateTenantProductModules(
  tenantId: string,
  raw: unknown
): Promise<ReturnType<typeof toTenantRecord>> {
  const parsed = updateTenantModulesSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Invalid product modules payload");
  }
  const existing = getTenantFromStore(tenantId);
  if (!existing) {
    throw new Error("Tenant not found");
  }
  await saveTenantModules(tenantId, parsed.data.subscribedModules);
  return toTenantRecord(getTenantFromStore(tenantId)!);
}

export async function updateTenantSubscription(
  tenantId: string,
  subscriptionStatus: "active" | "inactive"
): Promise<StoredTenant> {
  const existing = getTenantFromStore(tenantId);
  if (!existing) {
    throw new Error("Tenant not found");
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase
      .from("tenants")
      .update({ subscription_status: subscriptionStatus })
      .eq("id", tenantId);
    if (error) {
      throw new Error(`Failed to update subscription: ${error.message}`);
    }
  }

  invalidateAuthContextCache({ tenantId });
  return toTenantRecord(upsertTenantInStore({ ...existing, subscriptionStatus }));
}

export async function createTenantCompanyAdmin(
  tenantId: string,
  raw: unknown
): Promise<UserContext & { email: string; fullName?: string }> {
  const parsed = createTenantAdminSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Invalid company admin payload");
  }

  const tenant = getTenantFromStore(tenantId);
  if (!tenant) {
    throw new Error("Tenant not found");
  }

  return createAuthUser({
    email: parsed.data.email,
    password: parsed.data.password,
    role: "admin",
    scopeType: "head_office",
    tenantId,
    fullName: parsed.data.fullName
  });
}

const internalCreateUserSchema = withBranchAssignmentRefine(
  createTenantUserBaseSchema.extend({
    tenantId: z.string().min(1),
    createdBy: z.string().min(1)
  })
);

function assertHomeSusuOnlyStaffRole(tenantId: string, role: UserJobTitle): void {
  const tenant = getTenantFromStore(tenantId);
  if (!isHomeSusuOnlyTenant(tenant?.subscribedModules)) {
    return;
  }
  if (!(HOME_SUSU_ONLY_STAFF_ROLES as readonly string[]).includes(role)) {
    throw new Error("This company can only add Admin or Collector accounts");
  }
}

async function assertUserBranchAssignment(
  tenantId: string,
  role: UserJobTitle,
  scopeType: ScopeType,
  branchId?: string | null
): Promise<void> {
  if (!isBuiltinRole(role) || !roleRequiresBranch(role)) {
    return;
  }
  if (scopeType !== "branch") {
    throw new Error("Field agents must use branch scope");
  }
  const id = branchId?.trim();
  if (!id) {
    throw new Error("Branch is required for field agents");
  }
  const branches = await listBranches(tenantId);
  const match = branches.find((b) => b.id === id);
  if (!match) {
    throw new Error("Selected branch was not found for this company");
  }
  if (match.status === "inactive") {
    throw new Error("Selected branch is inactive. Choose an active branch.");
  }
}

export async function createAuthUser(input: {
  email: string;
  password: string;
  role: UserJobTitle;
  scopeType: z.infer<typeof scopeTypeSchema>;
  tenantId: string;
  branchId?: string;
  tellerType?: 1 | 2 | 3 | 4 | null;
  fullName?: string;
  createdBy?: string;
  userId?: string;
}): Promise<UserContext & { email: string; fullName?: string }> {
  const parsed = internalCreateUserSchema.safeParse({
    email: input.email,
    password: input.password,
    role: input.role,
    scopeType: input.scopeType,
    branchId: input.branchId,
    tellerType: input.tellerType ?? undefined,
    fullName: input.fullName,
    tenantId: input.tenantId,
    createdBy: input.createdBy ?? "system"
  });

  if (!parsed.success) {
    throw new Error("Invalid user payload");
  }

  if (parsed.data.role === "super_admin") {
    throw new Error("Cannot create super_admin through tenant APIs");
  }

  assertHomeSusuOnlyStaffRole(parsed.data.tenantId, parsed.data.role);
  assertTenantActive(parsed.data.tenantId);
  await assertValidUserJobTitle(parsed.data.tenantId, parsed.data.role);
  await assertUserBranchAssignment(
    parsed.data.tenantId,
    parsed.data.role,
    parsed.data.scopeType,
    parsed.data.branchId
  );
  const email = parsed.data.email.toLowerCase();

  if (findUserByEmail(email)) {
    throw new Error("A user with this email already exists");
  }

  const userId = input.userId ?? `user_${crypto.randomUUID().slice(0, 8)}`;
  const supabase = getSupabaseAdminClient();

  if (supabase) {
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email: parsed.data.email,
      password: parsed.data.password,
      email_confirm: true
    });
    if (authError || !authData.user) {
      throw new Error(`Failed to create auth user: ${authError?.message ?? "unknown"}`);
    }

    const tellerType =
      parsed.data.role === "teller" ? (parsed.data.tellerType ?? null) : null;
    const transactionPinResetRequired = roleRequiresTransactionPin(parsed.data.role);
    const { error: profileError } = await supabase.from("users").insert({
      id: userId,
      tenant_id: parsed.data.tenantId,
      role: parsed.data.role,
      scope_type: parsed.data.scopeType,
      branch_id: parsed.data.branchId ?? null,
      teller_type: tellerType,
      email: parsed.data.email,
      full_name: parsed.data.fullName ?? null,
      auth_user_id: authData.user.id,
      created_by: parsed.data.createdBy,
      status: "active",
      transaction_pin_reset_required: transactionPinResetRequired
    });
    if (profileError) {
      throw new Error(`Failed to create user profile: ${profileError.message}`);
    }
    await saveUserPasswordReference(parsed.data.tenantId, userId, parsed.data.password);
  } else {
    saveAuthUser({
      id: userId,
      email: parsed.data.email,
      passwordHash: hashPassword(parsed.data.password),
      role: parsed.data.role,
      tenantId: parsed.data.tenantId,
      scopeType: parsed.data.scopeType,
      branchId: parsed.data.branchId,
      tellerType: parsed.data.role === "teller" ? (parsed.data.tellerType ?? undefined) : undefined,
      fullName: parsed.data.fullName,
      status: "active",
      createdBy: parsed.data.createdBy,
      createdAt: new Date().toISOString()
    });
    await saveUserPasswordReference(parsed.data.tenantId, userId, parsed.data.password);
    await seedTransactionPinResetForNewUser(userId, parsed.data.tenantId, parsed.data.role);
  }

  const created = findUserById(userId);
  if (!created) {
    return {
      userId,
      tenantId: parsed.data.tenantId,
      role: parsed.data.role,
      scopeType: parsed.data.scopeType,
      branchId: parsed.data.branchId,
      permissions: await resolvePermissionsForTenantUser(
        parsed.data.tenantId,
        parsed.data.role,
        userId
      ),
      email: parsed.data.email,
      fullName: parsed.data.fullName
    };
  }

  return toUserContext(created);
}

export type TenantUserRecord = {
  userId: string;
  email: string;
  fullName?: string;
  role: string;
  scopeType: z.infer<typeof scopeTypeSchema>;
  branchId?: string;
  tellerType?: 1 | 2 | 3 | 4;
  tenantId: string;
  status: "active" | "inactive";
  createdBy: string;
  createdAt?: string;
};

export type FieldAgentOption = {
  userId: string;
  email: string;
  fullName?: string;
  branchId?: string;
  status: "active" | "inactive";
};

export async function listTenantFieldAgents(tenantId: string): Promise<FieldAgentOption[]> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("users")
      .select("id, email, full_name, branch_id, status")
      .eq("tenant_id", tenantId)
      .eq("role", "field_agent")
      .order("full_name", { ascending: true });
    if (error) {
      throw new Error(`Failed to list field agents: ${error.message}`);
    }
    return (data ?? []).map((row) => ({
      userId: row.id,
      email: row.email ?? "",
      fullName: row.full_name ?? undefined,
      branchId: row.branch_id ?? undefined,
      status: row.status === "inactive" ? "inactive" : "active"
    }));
  }

  return listUsersByTenant(tenantId)
    .filter((user) => user.role === "field_agent")
    .map((user) => ({
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      branchId: user.branchId,
      status: (user.status ?? "active") as "active" | "inactive"
    }));
}

function mapStoredUser(user: StoredAuthUser, tenantId: string): TenantUserRecord {
  return {
    userId: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    scopeType: user.scopeType,
    branchId: user.branchId,
    tellerType: user.tellerType,
    tenantId,
    status: user.status ?? "active",
    createdBy: user.createdBy ?? "system",
    createdAt: user.createdAt
  };
}

export async function getTenantUser(tenantId: string, userId: string): Promise<TenantUserRecord | undefined> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("users")
      .select("id, email, role, scope_type, branch_id, teller_type, tenant_id, created_by, full_name, status, created_at")
      .eq("tenant_id", tenantId)
      .eq("id", userId)
      .maybeSingle();
    if (error || !data) {
      return undefined;
    }
    const tellerType =
      data.teller_type != null ? (Number(data.teller_type) as 1 | 2 | 3 | 4) : undefined;
    return {
      userId: data.id,
      email: data.email ?? "",
      fullName: data.full_name ?? undefined,
      role: data.role,
      scopeType: data.scope_type as z.infer<typeof scopeTypeSchema>,
      branchId: data.branch_id ?? undefined,
      tellerType,
      tenantId: data.tenant_id,
      status: data.status === "inactive" ? "inactive" : "active",
      createdBy: data.created_by ?? "system",
      createdAt: data.created_at ?? undefined
    };
  }

  const user = findUserById(userId);
  if (!user || user.tenantId !== tenantId) {
    return undefined;
  }
  return mapStoredUser(user, tenantId);
}

export async function updateTenantUser(
  tenantId: string,
  userId: string,
  raw: unknown,
  actorUserId: string
): Promise<TenantUserRecord> {
  const parsed = updateTenantUserSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Invalid user update payload");
  }

  const existing = await getTenantUser(tenantId, userId);
  if (!existing) {
    throw new Error("User not found");
  }

  if (parsed.data.role === "super_admin") {
    throw new Error("Cannot assign super_admin to tenant users");
  }

  if (parsed.data.role !== undefined) {
    assertHomeSusuOnlyStaffRole(tenantId, parsed.data.role);
  }

  const nextRole = parsed.data.role ?? existing.role;
  const nextScope = parsed.data.scopeType ?? existing.scopeType;
  const nextBranch =
    parsed.data.branchId !== undefined ? parsed.data.branchId : (existing.branchId ?? null);
  const nextTellerType =
    nextRole === "teller"
      ? parsed.data.tellerType !== undefined
        ? parsed.data.tellerType
        : (existing.tellerType ?? null)
      : null;

  if (parsed.data.role !== undefined) {
    await assertValidUserJobTitle(tenantId, parsed.data.role);
  }

  if (nextRole === "teller" && nextTellerType == null) {
    throw new Error("Select teller type (Teller 1–4)");
  }

  await assertUserBranchAssignment(tenantId, nextRole, nextScope, nextBranch);

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data: profile } = await supabase
      .from("users")
      .select("auth_user_id, email")
      .eq("tenant_id", tenantId)
      .eq("id", userId)
      .maybeSingle();

    if (!profile) {
      throw new Error("User not found");
    }

    const payload: Record<string, unknown> = {};
    if (parsed.data.email !== undefined) {
      payload.email = parsed.data.email;
    }
    if (parsed.data.role !== undefined) {
      payload.role = parsed.data.role;
    }
    if (parsed.data.scopeType !== undefined) {
      payload.scope_type = parsed.data.scopeType;
    }
    if (parsed.data.branchId !== undefined) {
      payload.branch_id = parsed.data.branchId;
    }
    if (parsed.data.fullName !== undefined) {
      payload.full_name = parsed.data.fullName;
    }
    if (parsed.data.status !== undefined) {
      payload.status = parsed.data.status;
    }
    if (parsed.data.tellerType !== undefined || parsed.data.role !== undefined) {
      payload.teller_type = nextTellerType;
    }

    if (Object.keys(payload).length > 0) {
      const { error } = await supabase.from("users").update(payload).eq("tenant_id", tenantId).eq("id", userId);
      if (error) {
        throw new Error(`Failed to update user: ${error.message}`);
      }
    }

    if (parsed.data.email && profile.auth_user_id) {
      await supabase.auth.admin.updateUserById(profile.auth_user_id, { email: parsed.data.email });
    }
  } else {
    const stored = findUserById(userId);
    if (!stored || stored.tenantId !== tenantId) {
      throw new Error("User not found");
    }
    updateStoredAuthUser(userId, {
      email: parsed.data.email,
      role: parsed.data.role,
      scopeType: parsed.data.scopeType,
      branchId: parsed.data.branchId ?? undefined,
      tellerType: nextTellerType ?? undefined,
      fullName: parsed.data.fullName,
      status: parsed.data.status
    });
  }

  void actorUserId;
  invalidateAuthContextCache({ tenantId, userId });
  const updated = await getTenantUser(tenantId, userId);
  if (!updated) {
    throw new Error("User not found after update");
  }
  return updated;
}

const changeOwnPasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8)
});

export async function changeOwnPassword(
  context: UserContext & { email?: string },
  raw: unknown
): Promise<void> {
  const parsed = changeOwnPasswordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Invalid password payload");
  }

  const email = context.email?.trim().toLowerCase();
  const supabase = getSupabaseAdminClient();

  if (supabase && email) {
    const authClient = getSupabaseAuthClient();
    if (!authClient) {
      throw new Error("Auth service unavailable");
    }
    const { error: signInError } = await authClient.auth.signInWithPassword({
      email,
      password: parsed.data.currentPassword
    });
    if (signInError) {
      throw new Error("Current password is incorrect");
    }
  } else {
    const user = findUserById(context.userId);
    if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
      throw new Error("Current password is incorrect");
    }
  }

  await resetTenantUserPassword(context.tenantId, context.userId, {
    password: parsed.data.newPassword
  });
}

const memoryPasswordRefs = new Map<string, { password: string; updatedAt: string }>();

function passwordRefKey(tenantId: string, userId: string): string {
  return `${tenantId}:${userId}`;
}

function getLegacyPasswordRefCipherKey(): Buffer {
  const secret =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    getSupabaseJwtSecret()?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    "bms-local-password-ref-key";
  return createHash("sha256").update(secret).digest();
}

function getPasswordRefCipherKey(): Buffer {
  if (env.PASSWORD_REF_ENCRYPTION_KEY?.trim()) {
    return createHash("sha256").update(env.PASSWORD_REF_ENCRYPTION_KEY.trim()).digest();
  }
  return getLegacyPasswordRefCipherKey();
}

function encryptPasswordReference(plain: string): string {
  const key = getPasswordRefCipherKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

function tryDecryptPasswordReferenceWithKey(
  iv: Buffer,
  tag: Buffer,
  data: Buffer,
  key: Buffer
): string | null {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function decryptPasswordReference(encoded: string): string | null {
  try {
    const parts = encoded.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") {
      return null;
    }
    const iv = Buffer.from(parts[1]!, "base64");
    const tag = Buffer.from(parts[2]!, "base64");
    const data = Buffer.from(parts[3]!, "base64");
    const primaryKey = getPasswordRefCipherKey();
    const primary = tryDecryptPasswordReferenceWithKey(iv, tag, data, primaryKey);
    if (primary !== null) {
      return primary;
    }
    const legacyKey = getLegacyPasswordRefCipherKey();
    if (!legacyKey.equals(primaryKey)) {
      return tryDecryptPasswordReferenceWithKey(iv, tag, data, legacyKey);
    }
    return null;
  } catch {
    return null;
  }
}

async function saveUserPasswordReference(
  tenantId: string,
  userId: string,
  password: string
): Promise<void> {
  const updatedAt = new Date().toISOString();
  memoryPasswordRefs.set(passwordRefKey(tenantId, userId), { password, updatedAt });

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return;
  }
  const encrypted = encryptPasswordReference(password);
  const { error } = await supabase
    .from("users")
    .update({
      password_reference_enc: encrypted,
      password_updated_at: updatedAt
    })
    .eq("tenant_id", tenantId)
    .eq("id", userId);
  if (error && !/column.*does not exist|schema cache/i.test(error.message)) {
    console.warn("[auth] failed to persist password reference:", error.message);
  }
}

export async function getTenantUserPasswordReference(
  tenantId: string,
  userId: string
): Promise<{
  userId: string;
  email: string;
  fullName?: string;
  password: string | null;
  updatedAt: string | null;
}> {
  const existing = await getTenantUser(tenantId, userId);
  if (!existing) {
    throw new Error("User not found");
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("users")
      .select("password_reference_enc, password_updated_at")
      .eq("tenant_id", tenantId)
      .eq("id", userId)
      .maybeSingle();
    if (!error && data?.password_reference_enc) {
      const decrypted = decryptPasswordReference(String(data.password_reference_enc));
      if (decrypted !== null) {
        return {
          userId: existing.userId,
          email: existing.email,
          fullName: existing.fullName,
          password: decrypted,
          updatedAt: data.password_updated_at ? String(data.password_updated_at) : null
        };
      }
    }
  }

  const cached = memoryPasswordRefs.get(passwordRefKey(tenantId, userId));
  return {
    userId: existing.userId,
    email: existing.email,
    fullName: existing.fullName,
    password: cached?.password ?? null,
    updatedAt: cached?.updatedAt ?? null
  };
}

export async function resetTenantUserPassword(
  tenantId: string,
  userId: string,
  raw: unknown
): Promise<void> {
  const parsed = resetUserPasswordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("Invalid password payload");
  }

  const existing = await getTenantUser(tenantId, userId);
  if (!existing) {
    throw new Error("User not found");
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data: profile } = await supabase
      .from("users")
      .select("auth_user_id")
      .eq("tenant_id", tenantId)
      .eq("id", userId)
      .maybeSingle();

    if (!profile?.auth_user_id) {
      throw new Error("Auth account not found for this user");
    }

    const { error } = await supabase.auth.admin.updateUserById(profile.auth_user_id, {
      password: parsed.data.password
    });
    if (error) {
      throw new Error(`Failed to reset password: ${error.message}`);
    }
    await saveUserPasswordReference(tenantId, userId, parsed.data.password);
    return;
  }

  updateStoredAuthUser(userId, { passwordHash: hashPassword(parsed.data.password) });
  await saveUserPasswordReference(tenantId, userId, parsed.data.password);
}

/**
 * Permanently terminate a company: purge tenant-scoped data, auth users, and the tenant row.
 * Cannot terminate the platform tenant.
 */
export async function terminateTenantCompany(tenantId: string): Promise<{
  tenantId: string;
  name: string;
  deletedAuthUsers: number;
  deletedRows?: number;
}> {
  const id = tenantId.trim();
  if (!id || id === "platform") {
    throw new Error("Cannot terminate the platform tenant");
  }

  const existing =
    getTenantFromStore(id) ??
    (await listPlatformTenants()).find((t) => t.id === id) ??
    null;
  if (!existing) {
    throw new Error("Company not found");
  }

  const supabase = getSupabaseAdminClient();
  let deletedAuthUsers = 0;
  let deletedRows: number | undefined;

  if (supabase) {
    const { data: profiles, error: profileError } = await supabase
      .from("users")
      .select("id, auth_user_id")
      .eq("tenant_id", id);
    if (profileError && !/does not exist|schema cache/i.test(profileError.message)) {
      throw new Error(`Failed to load company users: ${profileError.message}`);
    }

    for (const profile of profiles ?? []) {
      const authUserId = profile.auth_user_id ? String(profile.auth_user_id) : null;
      if (authUserId) {
        try {
          await supabase.auth.admin.deleteUser(authUserId);
          deletedAuthUsers += 1;
        } catch (error) {
          console.warn(
            "[tenants] auth user delete skipped:",
            error instanceof Error ? error.message : error
          );
        }
      }
    }

    const { data: rpcResult, error: rpcError } = await supabase.rpc("terminate_tenant", {
      p_tenant_id: id
    });
    if (rpcError) {
      // Fallback when migration 081 is not applied yet: best-effort table deletes.
      if (/terminate_tenant|function|schema cache|does not exist/i.test(rpcError.message)) {
        const fallbackTables = [
          "ledger_entries",
          "customer_transactions",
          "customers",
          "branches",
          "users",
          "tenant_modules",
          "tenant_addons",
          "audit_logs"
        ];
        for (const table of fallbackTables) {
          await supabase.from(table).delete().eq("tenant_id", id);
        }
        const { error: tenantError } = await supabase.from("tenants").delete().eq("id", id);
        if (tenantError) {
          throw new Error(
            `Failed to terminate company (apply migration 081): ${tenantError.message}`
          );
        }
      } else {
        throw new Error(`Failed to terminate company: ${rpcError.message}`);
      }
    } else if (rpcResult && typeof rpcResult === "object" && "deletedRows" in rpcResult) {
      deletedRows = Number((rpcResult as { deletedRows?: number }).deletedRows ?? 0);
    }
  } else {
    for (const user of listUsersByTenant(id)) {
      deleteStoredAuthUser(user.id);
      deletedAuthUsers += 1;
    }
  }

  for (const user of listUsersByTenant(id)) {
    try {
      deleteStoredAuthUser(user.id);
    } catch {
      /* already removed */
    }
  }
  removeTenantFromStore(id);

  return {
    tenantId: id,
    name: existing.name,
    deletedAuthUsers,
    deletedRows
  };
}

export async function deleteTenantUser(
  tenantId: string,
  userId: string,
  actorUserId: string
): Promise<void> {
  if (userId === actorUserId) {
    throw new Error("You cannot delete your own account");
  }

  const existing = await getTenantUser(tenantId, userId);
  if (!existing) {
    throw new Error("User not found");
  }

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data: profile } = await supabase
      .from("users")
      .select("auth_user_id")
      .eq("tenant_id", tenantId)
      .eq("id", userId)
      .maybeSingle();

    if (!profile) {
      throw new Error("User not found");
    }

    const { error: profileError } = await supabase.from("users").delete().eq("tenant_id", tenantId).eq("id", userId);
    if (profileError) {
      throw new Error(`Failed to delete user: ${profileError.message}`);
    }

    if (profile.auth_user_id) {
      await supabase.auth.admin.deleteUser(profile.auth_user_id);
    }
    invalidateAuthContextCache({ tenantId, userId });
    return;
  }

  deleteStoredAuthUser(userId);
  invalidateAuthContextCache({ tenantId, userId });
}
