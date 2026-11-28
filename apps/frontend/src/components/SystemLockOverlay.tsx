import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { isSystemLockLive, type SystemLock } from "@bms/shared";
import { useAuth } from "../auth/AuthContext";
import { useSystemLockStore } from "../app/stores/systemLockStore";
import { useToast } from "./Toast";
import { toUserFacingError } from "../lib/networkError";

function formatRemaining(expiresAt: string | null, nowMs: number): string | null {
  if (!expiresAt) return null;
  const diffMs = Date.parse(expiresAt) - nowMs;
  if (Number.isNaN(diffMs)) return null;
  if (diffMs <= 0) return "Unlocking…";
  const totalSeconds = Math.ceil(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (days > 0) {
    return `${days}d ${hours}h ${pad(minutes)}m`;
  }
  if (hours > 0) {
    return `${hours}h ${pad(minutes)}m ${pad(seconds)}s`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

type Props = {
  variant?: "desktop" | "agent";
};

export function SystemLockOverlay({ variant = "desktop" }: Props) {
  const { user, logout } = useAuth();
  const { showToast } = useToast();

  const status = useSystemLockStore((s) => s.status);
  const previewLock = useSystemLockStore((s) => s.previewLock);
  const busyId = useSystemLockStore((s) => s.busyId);
  const hydrateStatus = useSystemLockStore((s) => s.hydrateStatus);
  const refreshStatus = useSystemLockStore((s) => s.refreshStatus);
  const refreshStatusSilent = useSystemLockStore((s) => s.refreshStatusSilent);
  const startStatusLiveSync = useSystemLockStore((s) => s.startStatusLiveSync);
  const stopStatusLiveSync = useSystemLockStore((s) => s.stopStatusLiveSync);
  const unlockLock = useSystemLockStore((s) => s.unlockLock);
  const closePreview = useSystemLockStore((s) => s.closePreview);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!user) {
      stopStatusLiveSync();
      return;
    }
    hydrateStatus();
    startStatusLiveSync();
    return () => stopStatusLiveSync();
  }, [user?.userId, user?.tenantId, hydrateStatus, startStatusLiveSync, stopStatusLiveSync]);

  const activeLock = status?.activeLock ?? null;
  const displayLock: SystemLock | null = previewLock ?? activeLock;
  const hasCountdown = Boolean(displayLock?.expiresAt);

  useEffect(() => {
    if (!hasCountdown) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [hasCountdown]);

  // Auto-recheck with server when a timed lock reaches 00:00
  useEffect(() => {
    if (!activeLock?.expiresAt) return;
    const expMs = Date.parse(activeLock.expiresAt);
    if (!Number.isNaN(expMs) && expMs <= nowMs) {
      void refreshStatusSilent();
    }
  }, [activeLock?.expiresAt, nowMs, refreshStatusSilent]);

  const isPreview = previewLock !== null;
  const isBlocking =
    isPreview ||
    Boolean(status?.locked && activeLock && isSystemLockLive(activeLock, nowMs));

  const showAdminBanner =
    !isBlocking &&
    Boolean(status?.canBypass) &&
    Boolean(
      (activeLock && isSystemLockLive(activeLock, nowMs)) ||
        (status?.activeLocksCount ?? 0) > 0
    );

  async function handleCheckStatus() {
    setChecking(true);
    try {
      await refreshStatus();
    } finally {
      setChecking(false);
    }
  }

  async function handleQuickUnlock() {
    if (!activeLock) return;
    try {
      await unlockLock(activeLock.id);
      showToast(
        activeLock.isScheduled
          ? "Unlocked for the current scheduled window — tomorrow's auto-lock remains active"
          : "System unlocked — all users can resume work",
        "success"
      );
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to unlock system"), "error");
    }
  }

  if (isBlocking && displayLock) {
    const remaining = formatRemaining(displayLock.expiresAt, nowMs);
    const scopeLabel =
      displayLock.scope === "platform_all"
        ? "Platform-Wide Maintenance"
        : displayLock.scope === "platform_tenant"
          ? "Platform Administration Lock"
          : displayLock.isScheduled
            ? "Daily Scheduled Auto-Lock"
            : "Company Maintenance Lock";

    return (
      <div
        className={`system-lock-overlay${variant === "agent" ? " system-lock-overlay--agent" : ""}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="system-lock-title"
        aria-describedby="system-lock-message"
      >
        <div className="system-lock-card">
          {isPreview ? (
            <div className="system-lock-preview-tag">Preview mode — only visible to you</div>
          ) : null}

          <div className="system-lock-emblem" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <rect x="3" y="11" width="18" height="11" rx="2.5" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              <circle cx="12" cy="16" r="1.25" fill="currentColor" />
            </svg>
          </div>

          <span className="system-lock-scope-pill">{scopeLabel}</span>

          <h1 id="system-lock-title" className="system-lock-title">
            {displayLock.title || "System Maintenance"}
          </h1>

          <p id="system-lock-message" className="system-lock-message">
            {displayLock.message}
          </p>

          {remaining ? (
            <div className="system-lock-countdown" aria-live="polite">
              <span className="system-lock-countdown__label">Estimated unlock in</span>
              <strong className="system-lock-countdown__time">{remaining}</strong>
              {displayLock.expiresAt ? (
                <span className="system-lock-countdown__at">
                  Scheduled end: {formatDateTime(displayLock.expiresAt)}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="system-lock-countdown system-lock-countdown--indefinite">
              <span className="system-lock-countdown__label">Status</span>
              <strong className="system-lock-countdown__note">
                Locked until an administrator completes maintenance
              </strong>
            </div>
          )}

          <div className="system-lock-meta">
            <span>
              Activated by <strong>{displayLock.lockedByName ?? "Administrator"}</strong>
            </span>
            {displayLock.startsAt ? (
              <>
                <span>·</span>
                <span>Started {formatDateTime(displayLock.startsAt)}</span>
              </>
            ) : null}
          </div>

          <div className="system-lock-actions">
            {isPreview ? (
              <button
                type="button"
                className="route-btn route-btn--primary"
                onClick={closePreview}
              >
                Close preview
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="route-btn route-btn--primary"
                  disabled={checking}
                  onClick={() => void handleCheckStatus()}
                >
                  {checking ? "Checking…" : "Check status"}
                </button>
                <button
                  type="button"
                  className="route-btn route-btn--secondary"
                  onClick={() => void logout()}
                >
                  Sign out
                </button>
              </>
            )}
          </div>

          <p className="system-lock-footnote">
            This screen will unlock automatically as soon as maintenance ends.
          </p>
        </div>
      </div>
    );
  }

  if (showAdminBanner && status) {
    const remaining = activeLock ? formatRemaining(activeLock.expiresAt, nowMs) : null;
    const isSuperAdmin = user?.role === "super_admin";
    const manageHref = isSuperAdmin ? "/platform/system-lock" : "/app/settings/system-lock";
    const bannerSummary = isSuperAdmin
      ? status.platformAllActive
        ? "PLATFORM LOCK ACTIVE — All tenants are currently locked for maintenance."
        : `${status.activeLocksCount} tenant lock${status.activeLocksCount === 1 ? "" : "s"} currently active.`
      : activeLock?.isScheduled
        ? "DAILY AUTO-LOCK ACTIVE — Scheduled lock is currently blocking non-admin staff and field agents."
        : "COMPANY SYSTEM LOCK ACTIVE — All non-admin staff and field agents are currently locked out.";

    return (
      <div className="system-lock-banner" role="status">
        <div className="system-lock-banner__left">
          <span className="system-lock-banner__pulse" aria-hidden="true" />
          <span className="system-lock-banner__text">
            <strong>{bannerSummary}</strong>
            {remaining ? (
              <span className="system-lock-banner__timer">Reopens in {remaining}</span>
            ) : null}
          </span>
        </div>
        <div className="system-lock-banner__actions">
          <Link to={manageHref} className="system-lock-banner__link">
            Manage lock
          </Link>
          {activeLock && status.canUnlock ? (
            <button
              type="button"
              className="system-lock-banner__unlock"
              disabled={busyId === activeLock.id}
              onClick={() => void handleQuickUnlock()}
            >
              {busyId === activeLock.id
                ? "Unlocking…"
                : activeLock.isScheduled
                  ? "Unlock for today"
                  : "Unlock now"}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return null;
}
