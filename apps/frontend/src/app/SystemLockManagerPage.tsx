import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  evaluateDailySystemLockSchedule,
  isSystemLockLive,
  SYSTEM_LOCK_DAY_OPTIONS,
  SYSTEM_LOCK_SCOPE_LABELS,
  SYSTEM_LOCK_TIMEZONE_OPTIONS,
  type SystemLock,
  type SystemLockTimerMode
} from "@bms/shared";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useToast } from "../components/Toast";
import { useConfirmDialog } from "../hooks/useConfirmDialog";
import { toUserFacingError } from "../lib/networkError";
import { usePlatformAdminStore } from "./stores/platformAdminStore";
import { useSystemLockStore } from "./stores/systemLockStore";

type Props = {
  scope: "platform" | "tenant";
};

const DAILY_TIME_PRESETS = [
  { label: "6:00 PM → 7:00 AM", lockTime: "18:00", unlockTime: "07:00" },
  { label: "7:00 PM → 6:30 AM", lockTime: "19:00", unlockTime: "06:30" },
  { label: "8:00 PM → 7:00 AM", lockTime: "20:00", unlockTime: "07:00" },
  { label: "9:00 PM → 6:00 AM", lockTime: "21:00", unlockTime: "06:00" },
  { label: "5:00 PM → 8:00 AM", lockTime: "17:00", unlockTime: "08:00" }
];

function formatClock12h(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function describeDailyWindow(lockTime: string, unlockTime: string): {
  valid: boolean;
  overnight: boolean;
  summary: string;
} {
  const [lh, lm] = lockTime.split(":").map(Number);
  const [uh, um] = unlockTime.split(":").map(Number);
  if (![lh, lm, uh, um].every(Number.isFinite)) {
    return { valid: false, overnight: false, summary: "Select both lock and reopen times." };
  }
  const lockMin = lh * 60 + lm;
  const unlockMin = uh * 60 + um;
  if (lockMin === unlockMin) {
    return {
      valid: false,
      overnight: false,
      summary: "Lock time and reopen time must be different."
    };
  }
  const overnight = lockMin > unlockMin;
  const totalMins = overnight ? 1440 - lockMin + unlockMin : unlockMin - lockMin;
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  const dur = mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  return {
    valid: true,
    overnight,
    summary: overnight
      ? `Overnight auto-lock: locks every selected day at ${formatClock12h(lockTime)} and automatically reopens the next morning at ${formatClock12h(unlockTime)} (${dur}).`
      : `Same-day auto-lock: locks every selected day at ${formatClock12h(lockTime)} and automatically reopens the same day at ${formatClock12h(unlockTime)} (${dur}).`
  };
}

const TITLE_PRESETS = [
  {
    label: "Scheduled Maintenance",
    title: "Scheduled System Maintenance",
    message:
      "We are performing scheduled system maintenance to keep your data fast and secure. Please check back shortly."
  },
  {
    label: "Database Upgrade",
    title: "System Upgrade in Progress",
    message:
      "A core system upgrade is underway. All transactions and balances are safe and access will resume shortly."
  },
  {
    label: "End-of-Day Reconciliation",
    title: "End-of-Day Reconciliation Lock",
    message:
      "The workspace is temporarily locked while management finalizes end-of-day cash and vault reconciliation."
  },
  {
    label: "Emergency Maintenance",
    title: "Emergency Maintenance",
    message:
      "Access is temporarily paused for urgent maintenance. Your administrator will unlock the workspace shortly."
  }
];

const DURATION_PRESETS = [
  { label: "15 min", minutes: 15 },
  { label: "30 min", minutes: 30 },
  { label: "1 hour", minutes: 60 },
  { label: "2 hours", minutes: 120 },
  { label: "4 hours", minutes: 240 }
];

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatRemaining(expiresAt: string | null, nowMs: number): string {
  if (!expiresAt) return "Until manually unlocked";
  const diffMs = Date.parse(expiresAt) - nowMs;
  if (Number.isNaN(diffMs)) return "Until manually unlocked";
  if (diffMs <= 0) return "Expired";
  const totalSeconds = Math.ceil(diffMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}h ${pad(minutes)}m ${pad(seconds)}s remaining`;
  return `${pad(minutes)}:${pad(seconds)} remaining`;
}

export function SystemLockManagerPage({ scope }: Props) {
  const isPlatform = scope === "platform";
  const { showToast } = useToast();
  const { confirm, dialogProps } = useConfirmDialog();

  const locks = useSystemLockStore((s) => s.managed);
  const storageReady = useSystemLockStore((s) => s.storageReady);
  const schedule = useSystemLockStore((s) => s.schedule);
  const scheduleStorageReady = useSystemLockStore((s) => s.scheduleStorageReady);
  const savingSchedule = useSystemLockStore((s) => s.savingSchedule);
  const loading = useSystemLockStore((s) => s.loading);
  const saving = useSystemLockStore((s) => s.saving);
  const busyId = useSystemLockStore((s) => s.busyId);
  const error = useSystemLockStore((s) => s.error);
  const hydrate = useSystemLockStore((s) => s.hydrate);
  const refresh = useSystemLockStore((s) => s.refresh);
  const startLiveSync = useSystemLockStore((s) => s.startLiveSync);
  const stopLiveSync = useSystemLockStore((s) => s.stopLiveSync);
  const activateLock = useSystemLockStore((s) => s.activateLock);
  const unlockLock = useSystemLockStore((s) => s.unlockLock);
  const extendLock = useSystemLockStore((s) => s.extendLock);
  const removeLock = useSystemLockStore((s) => s.removeLock);
  const saveSchedule = useSystemLockStore((s) => s.saveSchedule);
  const skipCurrentScheduleWindow = useSystemLockStore((s) => s.skipCurrentScheduleWindow);
  const openPreview = useSystemLockStore((s) => s.openPreview);

  const tenants = usePlatformAdminStore((s) => s.tenants);
  const hydrateTenants = usePlatformAdminStore((s) => s.hydrate);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [targetType, setTargetType] = useState<"platform_all" | "platform_tenant">("platform_all");
  const [selectedTenantId, setSelectedTenantId] = useState("");
  const [title, setTitle] = useState("Scheduled System Maintenance");
  const [message, setMessage] = useState(
    "We are performing scheduled system maintenance. Access will resume shortly."
  );
  const [timerMode, setTimerMode] = useState<SystemLockTimerMode>("duration");
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [untilLocal, setUntilLocal] = useState("");

  // Daily Automatic Lock Schedule form state (Company Admin)
  const [schedEnabled, setSchedEnabled] = useState(false);
  const [schedLockTime, setSchedLockTime] = useState("18:00");
  const [schedUnlockTime, setSchedUnlockTime] = useState("07:00");
  const [schedTimezone, setSchedTimezone] = useState("Africa/Accra");
  const [schedDays, setSchedDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [schedTitle, setSchedTitle] = useState("Scheduled Daily System Lock");
  const [schedMessage, setSchedMessage] = useState(
    "The system is closed for scheduled after-hours lock and will reopen automatically at the scheduled time."
  );
  const [schedSyncedKey, setSchedSyncedKey] = useState<string | null>(null);

  useEffect(() => {
    hydrate();
    startLiveSync();
    if (isPlatform) {
      hydrateTenants();
    }
    return () => stopLiveSync();
  }, [hydrate, startLiveSync, stopLiveSync, isPlatform, hydrateTenants]);

  useEffect(() => {
    if (!schedule) return;
    const syncKey = `${schedule.tenantId}:${schedule.updatedAt ?? "default"}:${schedule.enabled}:${schedule.lockTime}:${schedule.unlockTime}:${schedule.overrideUnlockedUntil ?? ""}`;
    if (syncKey === schedSyncedKey) return;
    setSchedSyncedKey(syncKey);
    setSchedEnabled(schedule.enabled);
    setSchedLockTime(schedule.lockTime);
    setSchedUnlockTime(schedule.unlockTime);
    setSchedTimezone(schedule.timezone);
    setSchedDays(schedule.daysOfWeek);
    setSchedTitle(schedule.title);
    setSchedMessage(schedule.message);
  }, [schedule, schedSyncedKey]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);

  const scheduleEval = useMemo(
    () => (schedule ? evaluateDailySystemLockSchedule(schedule, nowMs) : null),
    [schedule, nowMs]
  );

  const schedWindowPreview = useMemo(
    () => describeDailyWindow(schedLockTime, schedUnlockTime),
    [schedLockTime, schedUnlockTime]
  );

  const activeLocks = useMemo(
    () => locks.filter((l) => isSystemLockLive(l, nowMs)),
    [locks, nowMs]
  );

  const isCompanyCurrentlyLocked =
    activeLocks.length > 0 || Boolean(!isPlatform && scheduleEval?.isLockedNow);

  const historyLocks = useMemo(
    () => locks.filter((l) => !isSystemLockLive(l, nowMs)),
    [locks, nowMs]
  );

  const platformAllLock = useMemo(
    () => activeLocks.find((l) => l.scope === "platform_all") ?? null,
    [activeLocks]
  );

  const tenantSpecificActiveLocks = useMemo(
    () => activeLocks.filter((l) => l.scope !== "platform_all"),
    [activeLocks]
  );

  const tenantNameById = useMemo(
    () => new Map(tenants.map((t) => [t.id, t.name])),
    [tenants]
  );

  function lockTargetLabel(lock: SystemLock): string {
    if (lock.scope === "platform_all") {
      return "All Tenants (Entire Platform)";
    }
    const name =
      lock.tenantName ||
      (lock.tenantId ? tenantNameById.get(lock.tenantId) : null) ||
      lock.tenantId ||
      "Company";
    return lock.scope === "platform_tenant" ? `${name} (Super Admin)` : name;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (isPlatform && targetType === "platform_tenant" && !selectedTenantId) {
      showToast("Select the tenant to lock", "error");
      return;
    }
    if (message.trim().length < 3) {
      showToast("Enter a clear maintenance message for users", "error");
      return;
    }

    let expiresAtIso: string | undefined;
    if (timerMode === "until") {
      if (!untilLocal) {
        showToast("Choose an unlock date and time", "error");
        return;
      }
      const parsed = new Date(untilLocal);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        showToast("Unlock date & time must be in the future", "error");
        return;
      }
      expiresAtIso = parsed.toISOString();
    }

    const targetDesc = isPlatform
      ? targetType === "platform_all"
        ? "ALL tenants and every user on the platform"
        : `tenant "${tenantNameById.get(selectedTenantId) ?? selectedTenantId}" and all its users (including its Company Admin)`
      : "all non-admin staff and field agents in your company";

    const ok = await confirm({
      title: "Activate System Lock?",
      message: `This will immediately display the fullscreen maintenance lock screen and block API activity for ${targetDesc}. You can unlock it anytime.`,
      confirmLabel: "Activate Lock",
      danger: true
    });
    if (!ok) {
      return;
    }

    try {
      await activateLock({
        scope: isPlatform ? targetType : "tenant",
        tenantId: isPlatform && targetType === "platform_tenant" ? selectedTenantId : undefined,
        title: title.trim() || "System Maintenance",
        message: message.trim(),
        timerMode,
        durationMinutes: timerMode === "duration" ? durationMinutes : undefined,
        expiresAt: expiresAtIso
      });
      showToast("System lock activated — affected users are now locked", "success");
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to activate system lock"), "error");
    }
  }

  async function handleUnlock(lock: SystemLock) {
    try {
      await unlockLock(lock.id);
      showToast(`Unlocked: ${lockTargetLabel(lock)}`, "success");
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to unlock system"), "error");
    }
  }

  async function handleExtend(lock: SystemLock, minutes: number) {
    try {
      await extendLock(lock.id, minutes);
      showToast(`Extended lock by ${minutes} minutes`, "success");
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to extend lock"), "error");
    }
  }

  async function handleDelete(lock: SystemLock) {
    const ok = await confirm({
      title: "Delete lock history record?",
      message: "This removes the inactive lock record from the history list.",
      confirmLabel: "Delete",
      danger: true
    });
    if (!ok) return;
    try {
      await removeLock(lock.id);
      showToast("Lock history record deleted", "success");
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to delete lock record"), "error");
    }
  }

  function toggleScheduleDay(day: number) {
    setSchedDays((prev) => {
      if (prev.includes(day)) {
        if (prev.length === 1) {
          showToast("At least one day of the week must be selected", "error");
          return prev;
        }
        return prev.filter((d) => d !== day);
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  }

  async function handleSaveSchedule(e: FormEvent, clearOverride = false) {
    e.preventDefault();
    if (!schedWindowPreview.valid) {
      showToast(schedWindowPreview.summary, "error");
      return;
    }
    if (schedDays.length === 0) {
      showToast("Select at least one day for the daily auto-lock", "error");
      return;
    }
    if (schedMessage.trim().length < 3) {
      showToast("Enter a clear message for the daily scheduled lock screen", "error");
      return;
    }
    try {
      await saveSchedule({
        enabled: schedEnabled,
        lockTime: schedLockTime,
        unlockTime: schedUnlockTime,
        timezone: schedTimezone,
        daysOfWeek: schedDays,
        title: schedTitle.trim() || "Scheduled Daily System Lock",
        message: schedMessage.trim(),
        clearOverride
      });
      showToast(
        schedEnabled
          ? `Daily auto-lock saved (${formatClock12h(schedLockTime)} → ${formatClock12h(schedUnlockTime)})`
          : "Daily automatic lock disabled",
        "success"
      );
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to save daily auto-lock schedule"), "error");
    }
  }

  async function handleSkipCurrentWindow() {
    try {
      const res = await skipCurrentScheduleWindow();
      if (res.wasActive) {
        showToast(
          "Unlocked for this window — tomorrow's daily auto-lock remains scheduled",
          "success"
        );
      } else {
        showToast("Daily auto-lock is not currently active", "info");
      }
    } catch (err) {
      showToast(
        toUserFacingError(err, "Failed to unlock current scheduled lock window"),
        "error"
      );
    }
  }

  function handlePreviewScheduledLock() {
    const nowIso = new Date().toISOString();
    const previewEval = evaluateDailySystemLockSchedule(
      {
        enabled: true,
        lockTime: schedLockTime,
        unlockTime: schedUnlockTime,
        timezone: schedTimezone,
        daysOfWeek: schedDays,
        overrideUnlockedUntil: null
      },
      Date.now()
    );
    openPreview({
      id: "preview-schedule",
      scope: "tenant",
      tenantId: schedule?.tenantId ?? "preview",
      tenantName: null,
      title: schedTitle.trim() || "Scheduled Daily System Lock",
      message: schedMessage.trim() || "The system is closed for scheduled after-hours lock.",
      isActive: true,
      isScheduled: true,
      startsAt: previewEval.windowStartsAt ?? nowIso,
      expiresAt: previewEval.windowEndsAt ?? new Date(Date.now() + 8 * 3_600_000).toISOString(),
      durationMinutes: null,
      lockedByUserId: "preview",
      lockedByName: "Daily Auto-Lock",
      createdAt: nowIso,
      updatedAt: nowIso
    });
  }

  function handlePreviewDraft() {
    const nowIso = new Date().toISOString();
    let expiresAt: string | null = null;
    if (timerMode === "duration" && durationMinutes > 0) {
      expiresAt = new Date(Date.now() + durationMinutes * 60_000).toISOString();
    } else if (timerMode === "until" && untilLocal) {
      const parsed = new Date(untilLocal);
      if (!Number.isNaN(parsed.getTime())) {
        expiresAt = parsed.toISOString();
      }
    }
    openPreview({
      id: "preview",
      scope: isPlatform ? targetType : "tenant",
      tenantId: isPlatform && targetType === "platform_tenant" ? selectedTenantId || null : "preview",
      tenantName:
        isPlatform && targetType === "platform_tenant"
          ? tenantNameById.get(selectedTenantId) ?? null
          : null,
      title: title.trim() || "System Maintenance",
      message: message.trim() || "Maintenance is in progress.",
      isActive: true,
      startsAt: nowIso,
      expiresAt,
      durationMinutes: timerMode === "duration" ? durationMinutes : null,
      lockedByUserId: "preview",
      lockedByName: isPlatform ? "Platform Administration" : "Company Administrator",
      createdAt: nowIso,
      updatedAt: nowIso
    });
  }

  return (
    <div className="routes-workspace system-lock-page">
      <header className="routes-hero">
        <div className="routes-hero__left">
          <div className="routes-hero__icon system-lock-hero__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="11" width="18" height="11" rx="2.5" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>
          <div className="routes-hero__copy">
            <div className="routes-hero__title-row">
              <h2>{isPlatform ? "Platform System Lock" : "Company System Lock"}</h2>
              <span
                className={`route-badge ${
                  isCompanyCurrentlyLocked ? "route-badge--danger" : "route-badge--success"
                }`}
              >
                <span className="route-badge__dot" />
                {isPlatform
                  ? activeLocks.length > 0
                    ? `${activeLocks.length} Active Lock${activeLocks.length === 1 ? "" : "s"}`
                    : "System Unlocked"
                  : activeLocks.length > 0
                    ? "Manual Lock Active"
                    : scheduleEval?.isLockedNow
                      ? "Daily Auto-Lock Active"
                      : "System Unlocked"}
              </span>
            </div>
            <p className="muted">
              {isPlatform
                ? "Lock a single tenant or the entire platform during upgrades and maintenance. Active locks immediately display on every affected user's screen and block API requests."
                : "Lock your company workspace during maintenance or end-of-day reconciliation. Affects only your company's staff and field agents — you stay in control to unlock anytime."}
              {error ? ` ${error}` : ""}
            </p>
          </div>
        </div>

        <div className="routes-hero__actions">
          <button
            type="button"
            className="route-btn route-btn--secondary"
            onClick={handlePreviewDraft}
          >
            Preview lock screen
          </button>
          <button
            type="button"
            className="route-btn route-btn--secondary"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className={loading ? "route-spin" : undefined}
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <polyline points="21 3 21 9 15 9" />
            </svg>
            {loading ? "Syncing…" : "Refresh"}
          </button>
        </div>
      </header>

      {!storageReady ? (
        <div className="route-banner route-banner--warning" role="status">
          The <code>system_locks</code> table has not been applied to Supabase yet. Run migration{" "}
          <code>112_system_locks.sql</code>, then refresh.
        </div>
      ) : null}

      <div className="routes-kpi-grid system-lock-kpis">
        <article
          className={`routes-kpi ${
            (isPlatform ? Boolean(platformAllLock) : isCompanyCurrentlyLocked)
              ? "routes-kpi--danger"
              : "routes-kpi--success"
          }`}
        >
          <div className="routes-kpi__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="2" y1="12" x2="22" y2="12" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
          </div>
          <div className="routes-kpi__body">
            <span className="routes-kpi__label">
              {isPlatform ? "Platform-wide status" : "Company status"}
            </span>
            <p className="routes-kpi__value">
              {isPlatform
                ? platformAllLock
                  ? "LOCKED"
                  : "Open"
                : isCompanyCurrentlyLocked
                  ? "LOCKED"
                  : "Open"}
            </p>
          </div>
        </article>

        <article className="routes-kpi routes-kpi--warning">
          <div className="routes-kpi__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="11" width="18" height="11" rx="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>
          <div className="routes-kpi__body">
            <span className="routes-kpi__label">
              {isPlatform ? "Active tenant locks" : "Daily auto-lock"}
            </span>
            <p className="routes-kpi__value">
              {isPlatform
                ? tenantSpecificActiveLocks.length
                : schedule?.enabled
                  ? `${schedule.lockTime} → ${schedule.unlockTime}`
                  : "Off"}
            </p>
          </div>
        </article>

        <article className="routes-kpi routes-kpi--primary">
          <div className="routes-kpi__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
          </div>
          <div className="routes-kpi__body">
            <span className="routes-kpi__label">Past lock events</span>
            <p className="routes-kpi__value">{historyLocks.length}</p>
          </div>
        </article>
      </div>

      {/* Daily Automatic Lock Schedule (Company Admin only) */}
      {!isPlatform ? (
        <section className="card routes-panel system-lock-schedule-panel">
          <header className="routes-panel__head">
            <div>
              <div className="system-lock-schedule-head">
                <h3>Daily automatic lock schedule</h3>
                {scheduleEval?.isLockedNow ? (
                  <span className="route-badge route-badge--danger">
                    <span className="route-badge__dot" />
                    ACTIVE NOW · Reopens {formatRemaining(scheduleEval.windowEndsAt, nowMs)}
                  </span>
                ) : scheduleEval?.isOverridden && schedule?.enabled ? (
                  <span className="route-badge route-badge--warning">
                    UNLOCKED FOR THIS WINDOW
                  </span>
                ) : schedule?.enabled ? (
                  <span className="route-badge route-badge--success">
                    <span className="route-badge__dot" />
                    ARMED ({formatClock12h(schedule.lockTime)} → {formatClock12h(schedule.unlockTime)})
                  </span>
                ) : (
                  <span className="route-badge route-badge--muted">Disabled</span>
                )}
              </div>
              <p className="muted">
                Automatically lock your company every day at a chosen time and reopen automatically
                at your reopening time. Affects non-admin staff and field agents; you always keep
                admin access.
              </p>
            </div>
            {scheduleEval?.isLockedNow ? (
              <button
                type="button"
                className="route-btn route-btn--primary route-btn--sm"
                disabled={savingSchedule}
                onClick={() => void handleSkipCurrentWindow()}
              >
                {savingSchedule ? "Unlocking…" : "Unlock for this window"}
              </button>
            ) : null}
          </header>

          {!scheduleStorageReady ? (
            <div className="route-banner route-banner--warning" role="status">
              The <code>tenant_system_lock_schedules</code> table has not been applied to Supabase
              yet. Run migration <code>113_tenant_system_lock_schedules.sql</code>, then refresh.
            </div>
          ) : null}

          {scheduleEval?.isOverridden && schedule?.enabled ? (
            <div className="route-banner route-banner--info" role="status">
              <div>
                Today&apos;s scheduled lock was unlocked early until{" "}
                <strong>{formatDateTime(schedule.overrideUnlockedUntil)}</strong>. The daily
                schedule will automatically resume at the next scheduled lock time.
              </div>
              <button
                type="button"
                className="route-btn route-btn--secondary route-btn--sm"
                disabled={savingSchedule}
                onClick={(e) => void handleSaveSchedule(e, true)}
              >
                Re-lock now
              </button>
            </div>
          ) : null}

          <form className="route-form" onSubmit={(e) => void handleSaveSchedule(e)}>
            <div className="system-lock-toggle-row">
              <button
                type="button"
                role="switch"
                aria-checked={schedEnabled}
                className={`system-lock-switch${schedEnabled ? " is-on" : ""}`}
                onClick={() => setSchedEnabled((prev) => !prev)}
              >
                <span className="system-lock-switch__thumb" />
              </button>
              <div>
                <strong>Enable daily automatic lock</strong>
                <div className="route-cell-meta">
                  {schedEnabled
                    ? "Active — the system will lock and reopen automatically every selected day."
                    : "Off — turn on and save to activate daily automatic locking."}
                </div>
              </div>
            </div>

            <div className="route-field">
              <span className="route-field__label">Quick daily schedules</span>
              <div className="system-lock-presets">
                {DAILY_TIME_PRESETS.map((preset) => {
                  const selected =
                    schedLockTime === preset.lockTime && schedUnlockTime === preset.unlockTime;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      className={`route-btn route-btn--sm ${
                        selected ? "route-btn--primary" : "route-btn--secondary"
                      }`}
                      onClick={() => {
                        setSchedLockTime(preset.lockTime);
                        setSchedUnlockTime(preset.unlockTime);
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="system-lock-time-grid">
              <label className="route-field">
                <span className="route-field__label">Auto-lock every day at</span>
                <input
                  type="time"
                  className="route-input"
                  value={schedLockTime}
                  onChange={(e) => setSchedLockTime(e.target.value)}
                  required
                />
              </label>

              <label className="route-field">
                <span className="route-field__label">Automatically reopen at</span>
                <input
                  type="time"
                  className="route-input"
                  value={schedUnlockTime}
                  onChange={(e) => setSchedUnlockTime(e.target.value)}
                  required
                />
              </label>

              <label className="route-field">
                <span className="route-field__label">Time zone</span>
                <select
                  className="route-select"
                  value={schedTimezone}
                  onChange={(e) => setSchedTimezone(e.target.value)}
                >
                  {SYSTEM_LOCK_TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div
              className={`route-banner ${
                schedWindowPreview.valid ? "route-banner--info" : "route-banner--warning"
              }`}
              role="status"
            >
              {schedWindowPreview.summary}
            </div>

            <div className="route-field">
              <div className="system-lock-days-header">
                <span className="route-field__label">Active days</span>
                <div className="system-lock-presets">
                  <button
                    type="button"
                    className="route-btn route-btn--ghost route-btn--sm"
                    onClick={() => setSchedDays([0, 1, 2, 3, 4, 5, 6])}
                  >
                    Every day
                  </button>
                  <button
                    type="button"
                    className="route-btn route-btn--ghost route-btn--sm"
                    onClick={() => setSchedDays([1, 2, 3, 4, 5, 6])}
                  >
                    Mon–Sat
                  </button>
                  <button
                    type="button"
                    className="route-btn route-btn--ghost route-btn--sm"
                    onClick={() => setSchedDays([1, 2, 3, 4, 5])}
                  >
                    Weekdays
                  </button>
                </div>
              </div>
              <div className="system-lock-days" role="group" aria-label="Days of week">
                {SYSTEM_LOCK_DAY_OPTIONS.map((opt) => {
                  const active = schedDays.includes(opt.day);
                  return (
                    <button
                      key={opt.day}
                      type="button"
                      aria-pressed={active}
                      className={`system-lock-day-pill${active ? " is-active" : ""}`}
                      onClick={() => toggleScheduleDay(opt.day)}
                    >
                      {opt.short}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="route-form__grid">
              <label className="route-field">
                <span className="route-field__label">Daily lock screen heading</span>
                <input
                  type="text"
                  className="route-input"
                  value={schedTitle}
                  onChange={(e) => setSchedTitle(e.target.value)}
                  maxLength={160}
                  required
                  placeholder="e.g. Scheduled Daily System Lock"
                />
              </label>

              <label className="route-field">
                <span className="route-field__label">Message shown during daily lock</span>
                <input
                  type="text"
                  className="route-input"
                  value={schedMessage}
                  onChange={(e) => setSchedMessage(e.target.value)}
                  maxLength={600}
                  required
                  placeholder="Explain when the system will reopen automatically…"
                />
              </label>
            </div>

            <div className="system-lock-form-actions">
              <button
                type="button"
                className="route-btn route-btn--secondary"
                onClick={handlePreviewScheduledLock}
              >
                Preview daily lock screen
              </button>
              <button
                type="submit"
                className="route-btn route-btn--primary"
                disabled={savingSchedule || !scheduleStorageReady || !schedWindowPreview.valid}
              >
                {savingSchedule ? "Saving schedule…" : "Save daily auto-lock"}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Live Active Locks */}
      {activeLocks.length > 0 ? (
        <section className="card routes-panel system-lock-active-panel">
          <header className="routes-panel__head">
            <div>
              <h3>Currently active locks</h3>
              <p className="muted">
                These locks are live right now. Unlocking immediately restores access on every
                affected screen.
              </p>
            </div>
          </header>

          <div className="system-lock-active-list">
            {activeLocks.map((lock) => {
              const isBusy = busyId === lock.id;
              const canManageThis = isPlatform || lock.scope === "tenant";
              return (
                <article key={lock.id} className="system-lock-active-item">
                  <div className="system-lock-active-item__main">
                    <div className="system-lock-active-item__top">
                      <span className="route-badge route-badge--danger">
                        <span className="route-badge__dot" />
                        LIVE LOCK
                      </span>
                      <span className="route-badge route-badge--primary">
                        {lockTargetLabel(lock)}
                      </span>
                      <span className="route-badge route-badge--muted">
                        {formatRemaining(lock.expiresAt, nowMs)}
                      </span>
                    </div>
                    <h4>{lock.title}</h4>
                    <p className="muted" style={{ margin: 0, fontSize: "0.86rem" }}>
                      {lock.message}
                    </p>
                    <div className="route-cell-meta">
                      <span>Activated by {lock.lockedByName ?? lock.lockedByUserId}</span>
                      <span>·</span>
                      <span>Started {formatDateTime(lock.startsAt)}</span>
                      {lock.expiresAt ? (
                        <>
                          <span>·</span>
                          <span>Ends {formatDateTime(lock.expiresAt)}</span>
                        </>
                      ) : null}
                    </div>
                  </div>

                  <div className="system-lock-active-item__actions">
                    <button
                      type="button"
                      className="route-btn route-btn--secondary route-btn--sm"
                      onClick={() => openPreview(lock)}
                    >
                      Preview
                    </button>
                    {canManageThis ? (
                      <>
                        <button
                          type="button"
                          className="route-btn route-btn--secondary route-btn--sm"
                          disabled={isBusy}
                          onClick={() => void handleExtend(lock, 30)}
                        >
                          +30m
                        </button>
                        <button
                          type="button"
                          className="route-btn route-btn--secondary route-btn--sm"
                          disabled={isBusy}
                          onClick={() => void handleExtend(lock, 60)}
                        >
                          +1h
                        </button>
                        <button
                          type="button"
                          className="route-btn route-btn--primary route-btn--sm"
                          disabled={isBusy}
                          onClick={() => void handleUnlock(lock)}
                        >
                          {isBusy ? "Unlocking…" : "Unlock now"}
                        </button>
                      </>
                    ) : (
                      <span className="route-badge route-badge--muted">Controlled by Super Admin</span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Activate New System Lock Form */}
      <section className="card routes-panel">
        <header className="routes-panel__head">
          <div>
            <h3>Activate maintenance lock</h3>
            <p className="muted">
              {isPlatform
                ? "Choose whether to lock all tenants across the platform or target a single tenant."
                : "Lock all staff and field agents in your company while you perform maintenance."}
            </p>
          </div>
        </header>

        <form className="route-form" onSubmit={handleSubmit}>
          {isPlatform ? (
            <div className="system-lock-target-grid" role="radiogroup" aria-label="Lock target">
              <button
                type="button"
                role="radio"
                aria-checked={targetType === "platform_all"}
                className={`route-strategy-card${targetType === "platform_all" ? " is-selected" : ""}`}
                onClick={() => setTargetType("platform_all")}
              >
                <div className="route-strategy-card__top">
                  <span className="route-strategy-card__icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="10" />
                      <line x1="2" y1="12" x2="22" y2="12" />
                      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                    </svg>
                  </span>
                  <span
                    className={`route-strategy-card__radio${targetType === "platform_all" ? " is-selected" : ""}`}
                  >
                    {targetType === "platform_all" ? "✓" : null}
                  </span>
                </div>
                <strong className="route-strategy-card__title">All Tenants (Entire Platform)</strong>
                <span className="route-strategy-card__desc">
                  Locks every company, every tenant admin, staff member, and field agent across the
                  platform. Only Super Admin retains access.
                </span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={targetType === "platform_tenant"}
                className={`route-strategy-card${targetType === "platform_tenant" ? " is-selected" : ""}`}
                onClick={() => setTargetType("platform_tenant")}
              >
                <div className="route-strategy-card__top">
                  <span className="route-strategy-card__icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M3 21h18M5 21V7l8-4v18M19 21V11l-6-4" />
                    </svg>
                  </span>
                  <span
                    className={`route-strategy-card__radio${targetType === "platform_tenant" ? " is-selected" : ""}`}
                  >
                    {targetType === "platform_tenant" ? "✓" : null}
                  </span>
                </div>
                <strong className="route-strategy-card__title">Specific Tenant</strong>
                <span className="route-strategy-card__desc">
                  Locks only one chosen company and all its users (including its Company Admin).
                  Every other tenant continues operating normally.
                </span>
              </button>
            </div>
          ) : null}

          {isPlatform && targetType === "platform_tenant" ? (
            <label className="route-field">
              <span className="route-field__label">Target company / tenant</span>
              <select
                className="route-select"
                value={selectedTenantId}
                onChange={(e) => setSelectedTenantId(e.target.value)}
                required
              >
                <option value="">Choose a tenant to lock…</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.subdomain ? ` (${t.subdomain}.aabanker.com)` : ""}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div className="route-field">
            <span className="route-field__label">Quick message presets</span>
            <div className="system-lock-presets">
              {TITLE_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="route-btn route-btn--secondary route-btn--sm"
                  onClick={() => {
                    setTitle(preset.title);
                    setMessage(preset.message);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <label className="route-field">
            <span className="route-field__label">Lock screen heading</span>
            <input
              type="text"
              className="route-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              required
              placeholder="e.g. Scheduled System Maintenance"
            />
          </label>

          <label className="route-field">
            <span className="route-field__label">Message shown to locked users</span>
            <textarea
              className="route-textarea"
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={600}
              required
              placeholder="Explain why the workspace is locked and when users can expect access to resume…"
            />
          </label>

          <div className="route-form__grid">
            <div className="route-field">
              <span className="route-field__label">Unlock schedule</span>
              <div className="route-segmented" role="radiogroup" aria-label="Unlock timer mode">
                <button
                  type="button"
                  role="radio"
                  aria-checked={timerMode === "duration"}
                  className={`route-segmented__btn${timerMode === "duration" ? " is-active" : ""}`}
                  onClick={() => setTimerMode("duration")}
                >
                  Countdown timer
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={timerMode === "until"}
                  className={`route-segmented__btn${timerMode === "until" ? " is-active" : ""}`}
                  onClick={() => setTimerMode("until")}
                >
                  Specific end time
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={timerMode === "none"}
                  className={`route-segmented__btn${timerMode === "none" ? " is-active" : ""}`}
                  onClick={() => setTimerMode("none")}
                >
                  Until unlocked
                </button>
              </div>
            </div>

            {timerMode === "duration" ? (
              <label className="route-field">
                <span className="route-field__label">Duration (minutes)</span>
                <div className="system-lock-duration-row">
                  <input
                    type="number"
                    className="route-input"
                    min={1}
                    max={10080}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(Math.max(1, Number(e.target.value) || 15))}
                  />
                  <div className="system-lock-presets">
                    {DURATION_PRESETS.map((p) => (
                      <button
                        key={p.minutes}
                        type="button"
                        className={`route-btn route-btn--sm ${
                          durationMinutes === p.minutes ? "route-btn--primary" : "route-btn--secondary"
                        }`}
                        onClick={() => setDurationMinutes(p.minutes)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              </label>
            ) : timerMode === "until" ? (
              <label className="route-field">
                <span className="route-field__label">Auto-unlock date &amp; time</span>
                <input
                  type="datetime-local"
                  className="route-input"
                  value={untilLocal}
                  onChange={(e) => setUntilLocal(e.target.value)}
                  required
                />
              </label>
            ) : (
              <div className="route-banner route-banner--info" style={{ alignSelf: "end" }}>
                The lock will stay active indefinitely until you click <strong>Unlock now</strong>.
              </div>
            )}
          </div>

          <div className="system-lock-form-actions">
            <button
              type="button"
              className="route-btn route-btn--secondary"
              onClick={handlePreviewDraft}
            >
              Preview lock screen
            </button>
            <button
              type="submit"
              className="route-btn route-btn--danger-solid"
              disabled={saving || !storageReady}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="11" width="18" height="11" rx="2.5" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
              {saving ? "Activating lock…" : "Activate System Lock"}
            </button>
          </div>
        </form>
      </section>

      {/* Lock History */}
      <section className="card routes-panel">
        <header className="routes-panel__head">
          <div>
            <h3>Lock history</h3>
            <p className="muted">Audit log of previous maintenance locks and who unlocked them.</p>
          </div>
        </header>

        {historyLocks.length === 0 ? (
          <div className="routes-empty-state">
            <p className="muted">No past system lock events recorded yet.</p>
          </div>
        ) : (
          <div className="admin-table-wrap route-table-wrap">
            <div className="admin-table-scroll">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Target</th>
                    <th>Heading &amp; message</th>
                    <th>Locked by</th>
                    <th>Started / Ended</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {historyLocks.map((lock) => {
                    const canDelete = isPlatform || lock.scope === "tenant";
                    return (
                      <tr key={lock.id}>
                        <td>
                          <strong>{lockTargetLabel(lock)}</strong>
                          <div className="route-cell-meta">{SYSTEM_LOCK_SCOPE_LABELS[lock.scope]}</div>
                        </td>
                        <td>
                          <strong>{lock.title}</strong>
                          <div className="route-cell-meta">{lock.message}</div>
                        </td>
                        <td>
                          <div>{lock.lockedByName ?? lock.lockedByUserId}</div>
                          {lock.unlockedByName ? (
                            <div className="route-cell-meta">Unlocked by {lock.unlockedByName}</div>
                          ) : null}
                        </td>
                        <td className="admin-table-mono">
                          <div>{formatDateTime(lock.startsAt)}</div>
                          <div className="route-cell-meta">
                            {lock.unlockedAt
                              ? `Unlocked ${formatDateTime(lock.unlockedAt)}`
                              : lock.expiresAt
                                ? `Expired ${formatDateTime(lock.expiresAt)}`
                                : "Inactive"}
                          </div>
                        </td>
                        <td>
                          <span className="route-badge route-badge--muted">
                            {lock.unlockedAt ? "Unlocked" : "Expired"}
                          </span>
                        </td>
                        <td>
                          {canDelete ? (
                            <button
                              type="button"
                              className="route-btn route-btn--ghost route-btn--sm"
                              disabled={busyId === lock.id}
                              onClick={() => void handleDelete(lock)}
                            >
                              Remove
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      <ConfirmDialog {...dialogProps} />
    </div>
  );
}
