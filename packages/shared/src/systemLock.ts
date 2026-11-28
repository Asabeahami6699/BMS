import { z } from "zod";

export const systemLockScopeSchema = z.enum(["platform_all", "platform_tenant", "tenant"]);
export type SystemLockScope = z.infer<typeof systemLockScopeSchema>;

export const SYSTEM_LOCK_SCOPE_LABELS: Record<SystemLockScope, string> = {
  platform_all: "All tenants (platform-wide)",
  platform_tenant: "Specific tenant (Super Admin)",
  tenant: "Company lock (Tenant Admin)"
};

export const systemLockSchema = z.object({
  id: z.string().min(1),
  scope: systemLockScopeSchema,
  tenantId: z.string().nullable(),
  tenantName: z.string().nullable().optional(),
  title: z.string().min(1).max(160),
  message: z.string().min(1).max(600),
  isActive: z.boolean(),
  isScheduled: z.boolean().optional(),
  startsAt: z.string(),
  expiresAt: z.string().nullable(),
  durationMinutes: z.number().int().positive().nullable().optional(),
  lockedByUserId: z.string().min(1),
  lockedByName: z.string().nullable().optional(),
  unlockedByUserId: z.string().nullable().optional(),
  unlockedByName: z.string().nullable().optional(),
  unlockedAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export type SystemLock = z.infer<typeof systemLockSchema>;

export const systemLockTimerModeSchema = z.enum(["duration", "until", "none"]);
export type SystemLockTimerMode = z.infer<typeof systemLockTimerModeSchema>;

export const createSystemLockSchema = z
  .object({
    scope: systemLockScopeSchema.optional(),
    tenantId: z.string().trim().min(1).nullable().optional(),
    title: z.string().trim().min(2).max(160).default("System Maintenance"),
    message: z.string().trim().min(3).max(600),
    timerMode: systemLockTimerModeSchema.default("none"),
    durationMinutes: z.number().int().min(1).max(10_080).optional(),
    expiresAt: z.string().datetime().optional()
  })
  .superRefine((val, ctx) => {
    if (val.scope === "platform_tenant" && !val.tenantId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["tenantId"],
        message: "Select a tenant to lock."
      });
    }
    if (val.timerMode === "duration" && !val.durationMinutes) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["durationMinutes"],
        message: "Provide a duration in minutes."
      });
    }
    if (val.timerMode === "until" && !val.expiresAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["expiresAt"],
        message: "Provide an unlock time."
      });
    }
  });

export type CreateSystemLockInput = z.infer<typeof createSystemLockSchema>;

export const updateSystemLockSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  message: z.string().trim().min(3).max(600).optional(),
  isActive: z.boolean().optional(),
  timerMode: systemLockTimerModeSchema.optional(),
  durationMinutes: z.number().int().min(1).max(10_080).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  extendMinutes: z.number().int().min(1).max(10_080).optional()
});

export type UpdateSystemLockInput = z.infer<typeof updateSystemLockSchema>;

export const HH_MM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const tenantSystemLockScheduleSchema = z.object({
  tenantId: z.string().min(1),
  enabled: z.boolean(),
  lockTime: z.string().regex(HH_MM_REGEX, "Use 24-hour HH:MM format"),
  unlockTime: z.string().regex(HH_MM_REGEX, "Use 24-hour HH:MM format"),
  timezone: z.string().trim().min(1).max(80).default("Africa/Accra"),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).default([0, 1, 2, 3, 4, 5, 6]),
  title: z.string().trim().min(2).max(160),
  message: z.string().trim().min(3).max(600),
  overrideUnlockedUntil: z.string().nullable().optional(),
  updatedByUserId: z.string().nullable().optional(),
  updatedByName: z.string().nullable().optional(),
  updatedAt: z.string().optional(),
  storageReady: z.boolean().optional()
});

export type TenantSystemLockSchedule = z.infer<typeof tenantSystemLockScheduleSchema>;

export const updateTenantSystemLockScheduleSchema = z
  .object({
    enabled: z.boolean(),
    lockTime: z.string().regex(HH_MM_REGEX, "Lock time must be HH:MM (24-hour)"),
    unlockTime: z.string().regex(HH_MM_REGEX, "Reopen time must be HH:MM (24-hour)"),
    timezone: z.string().trim().min(1).max(80).default("Africa/Accra"),
    daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1, "Select at least one day").max(7),
    title: z.string().trim().min(2).max(160),
    message: z.string().trim().min(3).max(600),
    clearOverride: z.boolean().optional()
  })
  .superRefine((val, ctx) => {
    if (val.lockTime === val.unlockTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["unlockTime"],
        message: "Reopen time must be different from lock time."
      });
    }
  });

export type UpdateTenantSystemLockScheduleInput = z.infer<
  typeof updateTenantSystemLockScheduleSchema
>;

export const systemLockStatusSchema = z.object({
  locked: z.boolean(),
  canBypass: z.boolean(),
  canUnlock: z.boolean(),
  activeLock: systemLockSchema.nullable(),
  activeLocksCount: z.number().int().min(0).default(0),
  platformAllActive: z.boolean().default(false),
  storageReady: z.boolean().optional()
});

export type SystemLockStatus = z.infer<typeof systemLockStatusSchema>;

export function isSystemLockLive(lock: SystemLock, nowMs = Date.now()): boolean {
  if (!lock.isActive) {
    return false;
  }
  if (!lock.expiresAt) {
    return true;
  }
  const expMs = Date.parse(lock.expiresAt);
  if (Number.isNaN(expMs)) {
    return true;
  }
  return expMs > nowMs;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
};

function parseMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr ?? 0);
  const m = Number(mStr ?? 0);
  return h * 60 + m;
}

function getLocalClockParts(nowMs: number, timeZone: string): {
  weekday: number;
  hour: number;
  minute: number;
  second: number;
} {
  let safeTz = timeZone || "Africa/Accra";
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: safeTz,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
  } catch {
    safeTz = "UTC";
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: safeTz,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    });
  }

  const parts = fmt.formatToParts(new Date(nowMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = WEEKDAY_MAP[get("weekday")] ?? new Date(nowMs).getUTCDay();
  const rawHour = Number(get("hour"));
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  const minute = Number(get("minute")) || 0;
  const second = Number(get("second")) || 0;
  return { weekday, hour, minute, second };
}

export type ScheduledLockWindowEvaluation = {
  inWindow: boolean;
  isOverridden: boolean;
  isLockedNow: boolean;
  windowStartsAt: string | null;
  windowEndsAt: string | null;
};

/**
 * Deterministically evaluates whether a tenant's daily auto-lock schedule is
 * active at `nowMs` in the configured timezone, handling both same-day windows
 * (e.g. 13:00 -> 14:30) and overnight windows (e.g. 18:00 -> 07:00).
 */
export function evaluateDailySystemLockSchedule(
  schedule: Pick<
    TenantSystemLockSchedule,
    "enabled" | "lockTime" | "unlockTime" | "timezone" | "daysOfWeek" | "overrideUnlockedUntil"
  >,
  nowMs = Date.now()
): ScheduledLockWindowEvaluation {
  if (!schedule.enabled) {
    return {
      inWindow: false,
      isOverridden: false,
      isLockedNow: false,
      windowStartsAt: null,
      windowEndsAt: null
    };
  }

  const lockMin = parseMinutes(schedule.lockTime);
  const unlockMin = parseMinutes(schedule.unlockTime);
  if (lockMin === unlockMin) {
    return {
      inWindow: false,
      isOverridden: false,
      isLockedNow: false,
      windowStartsAt: null,
      windowEndsAt: null
    };
  }

  const days = new Set(
    schedule.daysOfWeek.length > 0 ? schedule.daysOfWeek : [0, 1, 2, 3, 4, 5, 6]
  );
  const { weekday, hour, minute, second } = getLocalClockParts(nowMs, schedule.timezone);
  const nowMin = hour * 60 + minute;
  const nowSecOfDay = nowMin * 60 + second;

  let inWindow = false;
  let startOffsetSec = 0;
  let endOffsetSec = 0;

  if (lockMin < unlockMin) {
    // Same-day window (e.g. 13:00 -> 15:00)
    if (days.has(weekday) && nowMin >= lockMin && nowMin < unlockMin) {
      inWindow = true;
      startOffsetSec = nowSecOfDay - lockMin * 60;
      endOffsetSec = unlockMin * 60 - nowSecOfDay;
    }
  } else {
    // Overnight window (e.g. 18:00 -> 07:00)
    if (days.has(weekday) && nowMin >= lockMin) {
      inWindow = true;
      startOffsetSec = nowSecOfDay - lockMin * 60;
      endOffsetSec = (24 * 60 - nowMin + unlockMin) * 60 - second;
    } else if (nowMin < unlockMin) {
      const yesterdayWeekday = (weekday + 6) % 7;
      if (days.has(yesterdayWeekday)) {
        inWindow = true;
        startOffsetSec = (nowMin + (24 * 60 - lockMin)) * 60 + second;
        endOffsetSec = unlockMin * 60 - nowSecOfDay;
      }
    }
  }

  if (!inWindow) {
    return {
      inWindow: false,
      isOverridden: false,
      isLockedNow: false,
      windowStartsAt: null,
      windowEndsAt: null
    };
  }

  const windowStartsAt = new Date(nowMs - startOffsetSec * 1000).toISOString();
  const windowEndsAt = new Date(nowMs + endOffsetSec * 1000).toISOString();
  const overrideMs = schedule.overrideUnlockedUntil
    ? Date.parse(schedule.overrideUnlockedUntil)
    : Number.NaN;
  const isOverridden = !Number.isNaN(overrideMs) && overrideMs > nowMs;

  return {
    inWindow: true,
    isOverridden,
    isLockedNow: !isOverridden,
    windowStartsAt,
    windowEndsAt
  };
}

export const SYSTEM_LOCK_DAY_OPTIONS: Array<{ day: number; short: string; label: string }> = [
  { day: 0, short: "Sun", label: "Sunday" },
  { day: 1, short: "Mon", label: "Monday" },
  { day: 2, short: "Tue", label: "Tuesday" },
  { day: 3, short: "Wed", label: "Wednesday" },
  { day: 4, short: "Thu", label: "Thursday" },
  { day: 5, short: "Fri", label: "Friday" },
  { day: 6, short: "Sat", label: "Saturday" }
];

export const SYSTEM_LOCK_TIMEZONE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "Africa/Accra", label: "Ghana / GMT (Africa/Accra)" },
  { value: "Africa/Lagos", label: "West Africa / WAT (Africa/Lagos)" },
  { value: "Africa/Nairobi", label: "East Africa / EAT (Africa/Nairobi)" },
  { value: "Africa/Johannesburg", label: "South Africa / SAST (Africa/Johannesburg)" },
  { value: "Europe/London", label: "United Kingdom (Europe/London)" },
  { value: "UTC", label: "UTC" }
];
