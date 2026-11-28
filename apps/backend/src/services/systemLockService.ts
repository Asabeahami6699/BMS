import {
  createSystemLockSchema,
  evaluateDailySystemLockSchedule,
  isSystemLockLive,
  systemLockSchema,
  tenantSystemLockScheduleSchema,
  updateSystemLockSchema,
  updateTenantSystemLockScheduleSchema,
  type CreateSystemLockInput,
  type SystemLock,
  type SystemLockScope,
  type SystemLockStatus,
  type TenantSystemLockSchedule,
  type UpdateSystemLockInput,
  type UpdateTenantSystemLockScheduleInput
} from "@bms/shared";
import { randomUUID } from "node:crypto";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";

const memoryLocks: SystemLock[] = [];
const memorySchedules = new Map<string, TenantSystemLockSchedule>();

type ActiveCacheEntry = {
  fetchedAt: number;
  locks: SystemLock[];
  storageReady: boolean;
};

type ScheduleCacheEntry = {
  fetchedAt: number;
  schedule: TenantSystemLockSchedule | null;
  storageReady: boolean;
};

let activeCache: ActiveCacheEntry | null = null;
const scheduleCache = new Map<string, ScheduleCacheEntry>();
const ACTIVE_CACHE_TTL_MS = 3_000;

export function invalidateSystemLockCache(): void {
  activeCache = null;
  scheduleCache.clear();
}

export function clearMemorySystemLocks(): void {
  memoryLocks.length = 0;
  memorySchedules.clear();
  invalidateSystemLockCache();
}

function isMissingSystemLocksTable(message: string | undefined): boolean {
  if (!message) return false;
  return /system_locks|does not exist|schema cache|relation/i.test(message);
}

function isMissingScheduleTable(message: string | undefined): boolean {
  if (!message) return false;
  return /tenant_system_lock_schedules|does not exist|schema cache|relation/i.test(message);
}

export function buildDefaultTenantSystemLockSchedule(
  tenantId: string
): TenantSystemLockSchedule {
  return tenantSystemLockScheduleSchema.parse({
    tenantId,
    enabled: false,
    lockTime: "18:00",
    unlockTime: "07:00",
    timezone: "Africa/Accra",
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    title: "Scheduled Daily System Lock",
    message:
      "The system is closed for scheduled after-hours lock and will reopen automatically at the scheduled time.",
    overrideUnlockedUntil: null,
    updatedByUserId: null,
    updatedByName: null,
    updatedAt: undefined
  });
}

function mapScheduleRow(row: Record<string, unknown>): TenantSystemLockSchedule {
  const rawDays = Array.isArray(row.days_of_week)
    ? row.days_of_week.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : [0, 1, 2, 3, 4, 5, 6];
  return tenantSystemLockScheduleSchema.parse({
    tenantId: String(row.tenant_id),
    enabled: row.enabled === true,
    lockTime: String(row.lock_time ?? "18:00"),
    unlockTime: String(row.unlock_time ?? "07:00"),
    timezone: String(row.timezone ?? "Africa/Accra"),
    daysOfWeek: rawDays.length > 0 ? Array.from(new Set(rawDays)).sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6],
    title: String(row.title ?? "Scheduled Daily System Lock"),
    message: String(
      row.message ??
        "The system is closed for scheduled after-hours lock and will reopen automatically at the scheduled time."
    ),
    overrideUnlockedUntil: row.override_unlocked_until
      ? String(row.override_unlocked_until)
      : null,
    updatedByUserId: row.updated_by_user_id ? String(row.updated_by_user_id) : null,
    updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  });
}

async function loadTenantScheduleRow(
  tenantId: string
): Promise<{ schedule: TenantSystemLockSchedule | null; storageReady: boolean }> {
  const nowMs = Date.now();
  const cached = scheduleCache.get(tenantId);
  if (cached && nowMs - cached.fetchedAt < ACTIVE_CACHE_TTL_MS) {
    return { schedule: cached.schedule, storageReady: cached.storageReady };
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const mem = memorySchedules.get(tenantId) ?? null;
    scheduleCache.set(tenantId, { fetchedAt: nowMs, schedule: mem, storageReady: true });
    return { schedule: mem, storageReady: true };
  }

  const { data, error } = await supabase
    .from("tenant_system_lock_schedules")
    .select("*")
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (error) {
    if (isMissingScheduleTable(error.message)) {
      scheduleCache.set(tenantId, { fetchedAt: nowMs, schedule: null, storageReady: false });
      return { schedule: null, storageReady: false };
    }
    throw new Error(`Failed to load daily system lock schedule: ${error.message}`);
  }

  const mapped = data ? mapScheduleRow(data as Record<string, unknown>) : null;
  scheduleCache.set(tenantId, { fetchedAt: nowMs, schedule: mapped, storageReady: true });
  return { schedule: mapped, storageReady: true };
}

function buildSyntheticScheduledLock(
  schedule: TenantSystemLockSchedule,
  tenantName: string | null,
  windowStartsAt: string,
  windowEndsAt: string
): SystemLock {
  const startMs = Date.parse(windowStartsAt);
  const endMs = Date.parse(windowEndsAt);
  const durationMinutes =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
      ? Math.max(1, Math.round((endMs - startMs) / 60_000))
      : null;
  return systemLockSchema.parse({
    id: `schedule:${schedule.tenantId}`,
    scope: "tenant",
    tenantId: schedule.tenantId,
    tenantName,
    title: schedule.title,
    message: schedule.message,
    isActive: true,
    isScheduled: true,
    startsAt: windowStartsAt,
    expiresAt: windowEndsAt,
    durationMinutes,
    lockedByUserId: schedule.updatedByUserId ?? "system",
    lockedByName: schedule.updatedByName ?? "Daily Auto-Lock",
    unlockedByUserId: null,
    unlockedByName: null,
    unlockedAt: null,
    createdAt: schedule.updatedAt ?? windowStartsAt,
    updatedAt: schedule.updatedAt ?? windowStartsAt
  });
}

function mapRow(row: Record<string, unknown>): SystemLock {
  const rawScope = String(row.scope ?? "tenant");
  const scope: SystemLockScope =
    rawScope === "platform_all" || rawScope === "platform_tenant" ? rawScope : "tenant";
  return systemLockSchema.parse({
    id: String(row.id),
    scope,
    tenantId: row.tenant_id ? String(row.tenant_id) : null,
    tenantName: row.tenant_name ? String(row.tenant_name) : null,
    title: String(row.title ?? "System Maintenance"),
    message: String(row.message ?? ""),
    isActive: row.is_active !== false,
    startsAt: String(row.starts_at ?? row.created_at ?? new Date().toISOString()),
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    durationMinutes:
      row.duration_minutes != null && Number.isFinite(Number(row.duration_minutes))
        ? Number(row.duration_minutes)
        : null,
    lockedByUserId: String(row.locked_by_user_id ?? "system"),
    lockedByName: row.locked_by_name ? String(row.locked_by_name) : null,
    unlockedByUserId: row.unlocked_by_user_id ? String(row.unlocked_by_user_id) : null,
    unlockedByName: row.unlocked_by_name ? String(row.unlocked_by_name) : null,
    unlockedAt: row.unlocked_at ? String(row.unlocked_at) : null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? new Date().toISOString())
  });
}

function scopePriority(scope: SystemLockScope): number {
  if (scope === "platform_all") return 0;
  if (scope === "platform_tenant") return 1;
  return 2;
}

function sortLocks(rows: SystemLock[]): SystemLock[] {
  return [...rows].sort((a, b) => {
    const aLive = isSystemLockLive(a) ? 0 : 1;
    const bLive = isSystemLockLive(b) ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    const pa = scopePriority(a.scope);
    const pb = scopePriority(b.scope);
    if (pa !== pb) return pa - pb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function resolveExpiryFromCreate(
  input: CreateSystemLockInput,
  nowMs: number
): { expiresAt: string | null; durationMinutes: number | null } {
  if (input.timerMode === "none") {
    return { expiresAt: null, durationMinutes: null };
  }
  if (input.timerMode === "until") {
    const targetMs = Date.parse(input.expiresAt ?? "");
    if (Number.isNaN(targetMs) || targetMs <= nowMs) {
      throw new Error("Unlock time must be in the future.");
    }
    const mins = Math.max(1, Math.round((targetMs - nowMs) / 60_000));
    return { expiresAt: new Date(targetMs).toISOString(), durationMinutes: mins };
  }
  const mins = input.durationMinutes ?? 60;
  return {
    expiresAt: new Date(nowMs + mins * 60_000).toISOString(),
    durationMinutes: mins
  };
}

async function resolveActorDisplayName(
  userId: string,
  fallbackEmail?: string
): Promise<string> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data } = await supabase
      .from("users")
      .select("full_name, email")
      .eq("id", userId)
      .maybeSingle();
    if (data) {
      const full = typeof data.full_name === "string" ? data.full_name.trim() : "";
      if (full) return full;
      const email = typeof data.email === "string" ? data.email.trim() : "";
      if (email) return email;
    }
  }
  return fallbackEmail?.trim() || userId;
}

async function resolveTenantDisplayName(tenantId: string): Promise<string | null> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data } = await supabase
      .from("tenants")
      .select("name")
      .eq("id", tenantId)
      .maybeSingle();
    if (data && typeof data.name === "string" && data.name.trim()) {
      return data.name.trim();
    }
  }
  try {
    const { listPlatformTenants } = await import("./authService.js");
    const tenants = await listPlatformTenants();
    const found = tenants.find((t) => t.id === tenantId);
    if (found?.name) return found.name;
  } catch {
    /* ignore */
  }
  return null;
}

async function loadAllActiveLocks(
  nowMs: number = Date.now()
): Promise<{ locks: SystemLock[]; storageReady: boolean }> {
  const fetchClock = Date.now();
  if (activeCache && fetchClock - activeCache.fetchedAt < ACTIVE_CACHE_TTL_MS) {
    return {
      locks: activeCache.locks.filter((l) => isSystemLockLive(l, nowMs)),
      storageReady: activeCache.storageReady
    };
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const live = sortLocks(memoryLocks.filter((l) => isSystemLockLive(l, nowMs)));
    activeCache = { fetchedAt: fetchClock, locks: live, storageReady: true };
    return { locks: live, storageReady: true };
  }

  const { data, error } = await supabase
    .from("system_locks")
    .select("*")
    .eq("is_active", true)
    .order("updated_at", { ascending: false })
    .limit(200);

  if (error) {
    if (isMissingSystemLocksTable(error.message)) {
      activeCache = { fetchedAt: fetchClock, locks: [], storageReady: false };
      return { locks: [], storageReady: false };
    }
    throw new Error(`Failed to check system locks: ${error.message}`);
  }

  const mapped = (data ?? []).map((row) => mapRow(row as Record<string, unknown>));
  const live = sortLocks(mapped.filter((l) => isSystemLockLive(l, nowMs)));
  activeCache = { fetchedAt: fetchClock, locks: live, storageReady: true };
  return { locks: live, storageReady: true };
}

/**
 * Evaluates effective system lock status for the signed-in user.
 *
 * Precedence: platform_all > platform_tenant > manual tenant lock > scheduled tenant auto-lock.
 * - Super Admin: NEVER locked (can always bypass & unlock any lock).
 * - Tenant Admin: locked by platform_all or platform_tenant (cannot bypass/unlock);
 *   can bypass & unlock their own tenant lock (manual or daily scheduled) so they never lock themselves out.
 * - All other tenant roles (coordinator, branch_manager, teller, field_agent, etc.):
 *   locked by platform_all, platform_tenant, OR their tenant's own lock (manual or daily scheduled).
 */
export async function getSystemLockStatusForContext(
  ctx: {
    role: string;
    tenantId?: string;
  },
  nowMs: number = Date.now()
): Promise<SystemLockStatus> {
  const { locks, storageReady } = await loadAllActiveLocks(nowMs);
  const isSuperAdmin = ctx.role === "super_admin";
  const isTenantAdmin = ctx.role === "admin";

  const platformAll = locks.find((l) => l.scope === "platform_all") ?? null;

  if (isSuperAdmin) {
    const firstLock = platformAll ?? locks[0] ?? null;
    return {
      locked: false,
      canBypass: true,
      canUnlock: Boolean(firstLock),
      activeLock: firstLock,
      activeLocksCount: locks.length,
      platformAllActive: Boolean(platformAll),
      storageReady
    };
  }

  const tenantId = ctx.tenantId ?? null;
  const platformTenant = tenantId
    ? locks.find((l) => l.scope === "platform_tenant" && l.tenantId === tenantId) ?? null
    : null;
  const tenantLock = tenantId
    ? locks.find((l) => l.scope === "tenant" && l.tenantId === tenantId) ?? null
    : null;

  const platformEnforced = platformAll ?? platformTenant;
  if (platformEnforced) {
    return {
      locked: true,
      canBypass: false,
      canUnlock: false,
      activeLock: platformEnforced,
      activeLocksCount: 1,
      platformAllActive: Boolean(platformAll),
      storageReady
    };
  }

  if (tenantLock) {
    return {
      locked: !isTenantAdmin,
      canBypass: isTenantAdmin,
      canUnlock: isTenantAdmin,
      activeLock: tenantLock,
      activeLocksCount: 1,
      platformAllActive: false,
      storageReady
    };
  }

  if (tenantId) {
    const { schedule } = await loadTenantScheduleRow(tenantId);
    if (schedule && schedule.enabled) {
      const evaluation = evaluateDailySystemLockSchedule(schedule, nowMs);
      if (evaluation.isLockedNow && evaluation.windowStartsAt && evaluation.windowEndsAt) {
        const tenantName = await resolveTenantDisplayName(tenantId);
        const syntheticLock = buildSyntheticScheduledLock(
          schedule,
          tenantName,
          evaluation.windowStartsAt,
          evaluation.windowEndsAt
        );
        return {
          locked: !isTenantAdmin,
          canBypass: isTenantAdmin,
          canUnlock: isTenantAdmin,
          activeLock: syntheticLock,
          activeLocksCount: 1,
          platformAllActive: false,
          storageReady
        };
      }
    }
  }

  return {
    locked: false,
    canBypass: isTenantAdmin,
    canUnlock: false,
    activeLock: null,
    activeLocksCount: 0,
    platformAllActive: false,
    storageReady
  };
}

export async function listManagedSystemLocks(actor: {
  role: string;
  tenantId?: string;
}): Promise<{ locks: SystemLock[]; storageReady: boolean }> {
  const isSuperAdmin = actor.role === "super_admin";
  const supabase = getSupabaseAdminClient();

  if (!supabase) {
    const filtered = isSuperAdmin
      ? memoryLocks
      : memoryLocks.filter(
          (l) =>
            l.scope === "platform_all" ||
            (actor.tenantId != null && l.tenantId === actor.tenantId)
        );
    return { locks: sortLocks(filtered), storageReady: true };
  }

  let query = supabase
    .from("system_locks")
    .select("*")
    .order("updated_at", { ascending: false })
    .limit(100);

  if (!isSuperAdmin && actor.tenantId) {
    query = query.or(`scope.eq.platform_all,tenant_id.eq.${actor.tenantId}`);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingSystemLocksTable(error.message)) {
      return { locks: [], storageReady: false };
    }
    throw new Error(`Failed to load system locks: ${error.message}`);
  }

  const mapped = (data ?? []).map((row) => mapRow(row as Record<string, unknown>));
  return { locks: sortLocks(mapped), storageReady: true };
}

export async function activateSystemLock(
  actor: {
    userId: string;
    email?: string;
    role: string;
    tenantId?: string;
  },
  rawInput: unknown
): Promise<SystemLock> {
  const input = createSystemLockSchema.parse(rawInput);
  const isSuperAdmin = actor.role === "super_admin";
  const isTenantAdmin = actor.role === "admin";
  if (!isSuperAdmin && !isTenantAdmin) {
    throw new Error("Only Super Admin or Company Admin can activate a system lock.");
  }

  let scope: SystemLockScope;
  let targetTenantId: string | null = null;

  if (isSuperAdmin) {
    scope = input.scope === "platform_tenant" ? "platform_tenant" : "platform_all";
    if (scope === "platform_tenant") {
      if (!input.tenantId?.trim()) {
        throw new Error("Select a tenant to lock.");
      }
      targetTenantId = input.tenantId.trim();
    } else {
      targetTenantId = null;
    }
  } else {
    if (!actor.tenantId) {
      throw new Error("Tenant context is required to lock a company workspace.");
    }
    scope = "tenant";
    targetTenantId = actor.tenantId;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const { expiresAt, durationMinutes } = resolveExpiryFromCreate(input, nowMs);
  const lockedByName = await resolveActorDisplayName(actor.userId, actor.email);
  const tenantName = targetTenantId ? await resolveTenantDisplayName(targetTenantId) : null;

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    // Deactivate any previous active lock targeting the exact same scope + tenantId
    let deactivateQuery = supabase
      .from("system_locks")
      .update({
        is_active: false,
        unlocked_by_user_id: actor.userId,
        unlocked_by_name: lockedByName,
        unlocked_at: nowIso,
        updated_at: nowIso
      })
      .eq("scope", scope)
      .eq("is_active", true);

    if (targetTenantId) {
      deactivateQuery = deactivateQuery.eq("tenant_id", targetTenantId);
    } else {
      deactivateQuery = deactivateQuery.is("tenant_id", null);
    }

    const { error: deactErr } = await deactivateQuery;
    if (deactErr && !isMissingSystemLocksTable(deactErr.message)) {
      throw new Error(`Failed to supersede prior lock: ${deactErr.message}`);
    }

    const { data, error } = await supabase
      .from("system_locks")
      .insert({
        scope,
        tenant_id: targetTenantId,
        tenant_name: tenantName,
        title: input.title,
        message: input.message,
        is_active: true,
        starts_at: nowIso,
        expires_at: expiresAt,
        duration_minutes: durationMinutes,
        locked_by_user_id: actor.userId,
        locked_by_name: lockedByName,
        created_at: nowIso,
        updated_at: nowIso
      })
      .select("*")
      .single();

    if (error || !data) {
      if (isMissingSystemLocksTable(error?.message)) {
        throw new Error(
          "System lock table is not installed yet. Run migration 112_system_locks.sql in Supabase."
        );
      }
      throw new Error(`Failed to activate system lock: ${error?.message ?? "unknown"}`);
    }

    invalidateSystemLockCache();
    return mapRow(data as Record<string, unknown>);
  }

  for (const existing of memoryLocks) {
    if (existing.isActive && existing.scope === scope && existing.tenantId === targetTenantId) {
      existing.isActive = false;
      existing.unlockedByUserId = actor.userId;
      existing.unlockedByName = lockedByName;
      existing.unlockedAt = nowIso;
      existing.updatedAt = nowIso;
    }
  }

  const created: SystemLock = {
    id: randomUUID(),
    scope,
    tenantId: targetTenantId,
    tenantName,
    title: input.title,
    message: input.message,
    isActive: true,
    startsAt: nowIso,
    expiresAt,
    durationMinutes,
    lockedByUserId: actor.userId,
    lockedByName,
    unlockedByUserId: null,
    unlockedByName: null,
    unlockedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  memoryLocks.unshift(created);
  invalidateSystemLockCache();
  return created;
}

async function getLockById(id: string): Promise<SystemLock | null> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return memoryLocks.find((l) => l.id === id) ?? null;
  }
  const { data, error } = await supabase
    .from("system_locks")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) {
    if (isMissingSystemLocksTable(error.message)) {
      return null;
    }
    throw new Error(`Failed to load system lock: ${error.message}`);
  }
  return data ? mapRow(data as Record<string, unknown>) : null;
}

function assertActorCanManageLock(
  actor: { role: string; tenantId?: string },
  lock: SystemLock
): void {
  if (actor.role === "super_admin") {
    return;
  }
  if (
    actor.role === "admin" &&
    lock.scope === "tenant" &&
    actor.tenantId &&
    lock.tenantId === actor.tenantId
  ) {
    return;
  }
  throw new Error("You do not have permission to modify or unlock this system lock.");
}

export async function updateSystemLock(
  actor: {
    userId: string;
    email?: string;
    role: string;
    tenantId?: string;
  },
  id: string,
  rawInput: unknown
): Promise<SystemLock> {
  const input: UpdateSystemLockInput = updateSystemLockSchema.parse(rawInput);
  const existing = await getLockById(id);
  if (!existing) {
    throw new Error("System lock not found");
  }
  assertActorCanManageLock(actor, existing);

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const actorName = await resolveActorDisplayName(actor.userId, actor.email);

  let nextExpiresAt = existing.expiresAt;
  let nextDuration = existing.durationMinutes ?? null;
  let nextIsActive = input.isActive !== undefined ? input.isActive : existing.isActive;

  if (input.extendMinutes) {
    const baseMs =
      existing.expiresAt && !Number.isNaN(Date.parse(existing.expiresAt))
        ? Math.max(nowMs, Date.parse(existing.expiresAt))
        : nowMs;
    nextExpiresAt = new Date(baseMs + input.extendMinutes * 60_000).toISOString();
    nextDuration = (existing.durationMinutes ?? 0) + input.extendMinutes;
    nextIsActive = true;
  } else if (input.timerMode === "none") {
    nextExpiresAt = null;
    nextDuration = null;
  } else if (input.timerMode === "duration" && input.durationMinutes) {
    nextExpiresAt = new Date(nowMs + input.durationMinutes * 60_000).toISOString();
    nextDuration = input.durationMinutes;
  } else if (input.timerMode === "until" && input.expiresAt) {
    const targetMs = Date.parse(input.expiresAt);
    if (Number.isNaN(targetMs) || targetMs <= nowMs) {
      throw new Error("Unlock time must be in the future.");
    }
    nextExpiresAt = new Date(targetMs).toISOString();
    nextDuration = Math.max(1, Math.round((targetMs - nowMs) / 60_000));
  }

  const unlocking = existing.isActive && nextIsActive === false;
  const nextUnlockedByUserId = unlocking
    ? actor.userId
    : nextIsActive
      ? null
      : existing.unlockedByUserId ?? null;
  const nextUnlockedByName = unlocking
    ? actorName
    : nextIsActive
      ? null
      : existing.unlockedByName ?? null;
  const nextUnlockedAt = unlocking ? nowIso : nextIsActive ? null : existing.unlockedAt ?? null;

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("system_locks")
      .update({
        title: input.title ?? existing.title,
        message: input.message ?? existing.message,
        is_active: nextIsActive,
        expires_at: nextExpiresAt,
        duration_minutes: nextDuration,
        unlocked_by_user_id: nextUnlockedByUserId,
        unlocked_by_name: nextUnlockedByName,
        unlocked_at: nextUnlockedAt,
        updated_at: nowIso
      })
      .eq("id", id)
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(`Failed to update system lock: ${error?.message ?? "unknown"}`);
    }
    invalidateSystemLockCache();
    return mapRow(data as Record<string, unknown>);
  }

  existing.title = input.title ?? existing.title;
  existing.message = input.message ?? existing.message;
  existing.isActive = nextIsActive;
  existing.expiresAt = nextExpiresAt;
  existing.durationMinutes = nextDuration;
  existing.unlockedByUserId = nextUnlockedByUserId;
  existing.unlockedByName = nextUnlockedByName;
  existing.unlockedAt = nextUnlockedAt;
  existing.updatedAt = nowIso;
  invalidateSystemLockCache();
  return existing;
}

export async function unlockSystemLock(
  actor: {
    userId: string;
    email?: string;
    role: string;
    tenantId?: string;
  },
  id: string,
  nowMs: number = Date.now()
): Promise<SystemLock> {
  if (id.startsWith("schedule:")) {
    const targetTenantId = id.slice("schedule:".length);
    if (actor.role !== "admin" || !actor.tenantId || actor.tenantId !== targetTenantId) {
      throw new Error("You do not have permission to unlock this scheduled lock.");
    }
    const skipped = await skipCurrentScheduledLockWindow(actor, nowMs);
    const actorName = await resolveActorDisplayName(actor.userId, actor.email);
    const tenantName = await resolveTenantDisplayName(targetTenantId);
    const nowIso = new Date(nowMs).toISOString();
    return systemLockSchema.parse({
      id,
      scope: "tenant",
      tenantId: targetTenantId,
      tenantName,
      title: skipped.schedule.title,
      message: skipped.schedule.message,
      isActive: false,
      isScheduled: true,
      startsAt: nowIso,
      expiresAt: skipped.unlockedUntil,
      durationMinutes: null,
      lockedByUserId: skipped.schedule.updatedByUserId ?? "system",
      lockedByName: skipped.schedule.updatedByName ?? "Daily Auto-Lock",
      unlockedByUserId: actor.userId,
      unlockedByName: actorName,
      unlockedAt: nowIso,
      createdAt: skipped.schedule.updatedAt ?? nowIso,
      updatedAt: nowIso
    });
  }
  return updateSystemLock(actor, id, { isActive: false });
}

export async function getTenantSystemLockSchedule(
  tenantId: string
): Promise<{ schedule: TenantSystemLockSchedule; storageReady: boolean }> {
  const { schedule, storageReady } = await loadTenantScheduleRow(tenantId);
  return {
    schedule: schedule ?? buildDefaultTenantSystemLockSchedule(tenantId),
    storageReady
  };
}

export async function updateTenantSystemLockSchedule(
  actor: {
    userId: string;
    email?: string;
    role: string;
    tenantId?: string;
  },
  rawInput: unknown
): Promise<TenantSystemLockSchedule> {
  if (actor.role !== "admin" || !actor.tenantId) {
    throw new Error("Only Company Admin can configure a daily automatic system lock schedule.");
  }
  const input: UpdateTenantSystemLockScheduleInput =
    updateTenantSystemLockScheduleSchema.parse(rawInput);
  const tenantId = actor.tenantId;
  const existingRow = (await loadTenantScheduleRow(tenantId)).schedule;
  const existing = existingRow ?? buildDefaultTenantSystemLockSchedule(tenantId);

  const normalizedDays = Array.from(new Set(input.daysOfWeek)).sort((a, b) => a - b);
  const scheduleTimingChanged =
    existing.lockTime !== input.lockTime ||
    existing.unlockTime !== input.unlockTime ||
    existing.timezone !== input.timezone ||
    existing.daysOfWeek.join(",") !== normalizedDays.join(",");

  const nextOverrideUnlockedUntil =
    !input.enabled || input.clearOverride || scheduleTimingChanged
      ? null
      : existing.overrideUnlockedUntil ?? null;

  const actorName = await resolveActorDisplayName(actor.userId, actor.email);
  const nowIso = new Date().toISOString();

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("tenant_system_lock_schedules")
      .upsert(
        {
          tenant_id: tenantId,
          enabled: input.enabled,
          lock_time: input.lockTime,
          unlock_time: input.unlockTime,
          timezone: input.timezone,
          days_of_week: normalizedDays,
          title: input.title,
          message: input.message,
          override_unlocked_until: nextOverrideUnlockedUntil,
          updated_by_user_id: actor.userId,
          updated_by_name: actorName,
          updated_at: nowIso
        },
        { onConflict: "tenant_id" }
      )
      .select("*")
      .single();

    if (error || !data) {
      if (isMissingScheduleTable(error?.message)) {
        throw new Error(
          "Daily auto-lock schedule table is not installed yet. Run migration 113_tenant_system_lock_schedules.sql in Supabase."
        );
      }
      throw new Error(`Failed to save daily auto-lock schedule: ${error?.message ?? "unknown"}`);
    }

    invalidateSystemLockCache();
    return mapScheduleRow(data as Record<string, unknown>);
  }

  const saved: TenantSystemLockSchedule = tenantSystemLockScheduleSchema.parse({
    tenantId,
    enabled: input.enabled,
    lockTime: input.lockTime,
    unlockTime: input.unlockTime,
    timezone: input.timezone,
    daysOfWeek: normalizedDays,
    title: input.title,
    message: input.message,
    overrideUnlockedUntil: nextOverrideUnlockedUntil,
    updatedByUserId: actor.userId,
    updatedByName: actorName,
    updatedAt: nowIso
  });
  memorySchedules.set(tenantId, saved);
  invalidateSystemLockCache();
  return saved;
}

export async function skipCurrentScheduledLockWindow(
  actor: {
    userId: string;
    email?: string;
    role: string;
    tenantId?: string;
  },
  nowMs: number = Date.now()
): Promise<{
  schedule: TenantSystemLockSchedule;
  unlockedUntil: string | null;
  wasActive: boolean;
}> {
  if (actor.role !== "admin" || !actor.tenantId) {
    throw new Error("Only Company Admin can unlock the current scheduled lock window.");
  }
  const tenantId = actor.tenantId;
  const { schedule } = await getTenantSystemLockSchedule(tenantId);
  const evaluation = evaluateDailySystemLockSchedule(schedule, nowMs);
  if (!evaluation.inWindow || !evaluation.windowEndsAt) {
    return { schedule, unlockedUntil: schedule.overrideUnlockedUntil ?? null, wasActive: false };
  }

  const actorName = await resolveActorDisplayName(actor.userId, actor.email);
  const nowIso = new Date(nowMs).toISOString();
  const unlockedUntil = evaluation.windowEndsAt;

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("tenant_system_lock_schedules")
      .update({
        override_unlocked_until: unlockedUntil,
        updated_by_user_id: actor.userId,
        updated_by_name: actorName,
        updated_at: nowIso
      })
      .eq("tenant_id", tenantId)
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(
        `Failed to unlock current scheduled lock window: ${error?.message ?? "unknown"}`
      );
    }

    invalidateSystemLockCache();
    return {
      schedule: mapScheduleRow(data as Record<string, unknown>),
      unlockedUntil,
      wasActive: true
    };
  }

  const updated: TenantSystemLockSchedule = {
    ...schedule,
    overrideUnlockedUntil: unlockedUntil,
    updatedByUserId: actor.userId,
    updatedByName: actorName,
    updatedAt: nowIso
  };
  memorySchedules.set(tenantId, updated);
  invalidateSystemLockCache();
  return { schedule: updated, unlockedUntil, wasActive: true };
}

export async function deleteSystemLock(
  actor: {
    role: string;
    tenantId?: string;
  },
  id: string
): Promise<void> {
  const existing = await getLockById(id);
  if (!existing) {
    throw new Error("System lock not found");
  }
  assertActorCanManageLock(actor, existing);

  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase.from("system_locks").delete().eq("id", id);
    if (error) {
      throw new Error(`Failed to delete system lock: ${error.message}`);
    }
    invalidateSystemLockCache();
    return;
  }

  const idx = memoryLocks.findIndex((l) => l.id === id);
  if (idx >= 0) {
    memoryLocks.splice(idx, 1);
  }
  invalidateSystemLockCache();
}
