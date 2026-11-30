import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { AppRole, BranchFloatSession } from "./api";
import { isFloatTopUpRequest, pendingFloatAmount } from "./api";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { usePageLoading } from "./hooks/usePageLoading";
import { formatBranchLabel } from "./branchDisplay";
import { useTillFloatAdminStore } from "./stores/tillFloatAdminStore";

type Props = { role: AppRole; currentUserId?: string };
type SessionStatusFilter = "all" | "open" | "closed" | "settled";

function formatMoney(n: number): string {
  return `GHS ${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDisplayDate(iso: string): string {
  try {
    const [y, m, d] = iso.split("-").map(Number);
    if (!y || !m || !d) return iso;
    return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      timeZone: "UTC"
    });
  } catch {
    return iso;
  }
}

function formatTimeStamp(iso?: string, todayIso?: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const timeText = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit"
  });
  if (todayIso && iso.slice(0, 10) !== todayIso) {
    const dateText = date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric"
    });
    return `${dateText}, ${timeText}`;
  }
  return timeText;
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const STATUS_LABEL: Record<BranchFloatSession["status"], string> = {
  requested: "Requested",
  approved: "Approved",
  open: "Open",
  closed: "Awaiting settle",
  settled: "Settled",
  rejected: "Rejected"
};

export function BranchFloatAdminPage({ role, currentUserId }: Props) {
  const { showToast } = useToast();
  const pending = useTillFloatAdminStore((s) => s.pending);
  const todaySessions = useTillFloatAdminStore((s) => s.todaySessions);
  const branches = useTillFloatAdminStore((s) => s.branches);
  const users = useTillFloatAdminStore((s) => s.users);
  const loading = useTillFloatAdminStore((s) => s.loading);
  const busy = useTillFloatAdminStore((s) => s.busy);
  const error = useTillFloatAdminStore((s) => s.error);
  const allocateAmount = useTillFloatAdminStore((s) => s.allocateAmount);
  const allocateInitialCash = useTillFloatAdminStore((s) => s.allocateInitialCash);
  const pushOpen = useTillFloatAdminStore((s) => s.pushOpen);
  const pushBranchId = useTillFloatAdminStore((s) => s.pushBranchId);
  const pushUserId = useTillFloatAdminStore((s) => s.pushUserId);
  const pushAmount = useTillFloatAdminStore((s) => s.pushAmount);
  const pushInitialCash = useTillFloatAdminStore((s) => s.pushInitialCash);
  const hydrate = useTillFloatAdminStore((s) => s.hydrate);
  const refresh = useTillFloatAdminStore((s) => s.refresh);
  const startLiveSync = useTillFloatAdminStore((s) => s.startLiveSync);
  const stopLiveSync = useTillFloatAdminStore((s) => s.stopLiveSync);
  const setAllocateAmount = useTillFloatAdminStore((s) => s.setAllocateAmount);
  const setAllocateInitialCash = useTillFloatAdminStore((s) => s.setAllocateInitialCash);
  const openPushModal = useTillFloatAdminStore((s) => s.openPushModal);
  const closePushModal = useTillFloatAdminStore((s) => s.closePushModal);
  const setPushBranchId = useTillFloatAdminStore((s) => s.setPushBranchId);
  const setPushUserId = useTillFloatAdminStore((s) => s.setPushUserId);
  const setPushAmount = useTillFloatAdminStore((s) => s.setPushAmount);
  const setPushInitialCash = useTillFloatAdminStore((s) => s.setPushInitialCash);
  const allocate = useTillFloatAdminStore((s) => s.allocate);
  const push = useTillFloatAdminStore((s) => s.push);
  const settle = useTillFloatAdminStore((s) => s.settle);
  const closeSession = useTillFloatAdminStore((s) => s.closeSession);
  const approveExtraCash = useTillFloatAdminStore((s) => s.approveExtraCash);
  const approveExpense = useTillFloatAdminStore((s) => s.approveExpense);

  const [closingTarget, setClosingTarget] = useState<BranchFloatSession | null>(null);
  const [closingCash, setClosingCash] = useState("");
  const [closingNote, setClosingNote] = useState("");
  const [sessionSearch, setSessionSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<SessionStatusFilter>("all");
  const [branchFilter, setBranchFilter] = useState("all");

  usePageLoading(loading || busy, "branch-float");

  useEffect(() => {
    hydrate({ force: true });
    startLiveSync();
    return () => stopLiveSync();
  }, [hydrate, startLiveSync, stopLiveSync]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  const counterStaff = useMemo(
    () =>
      users.filter(
        (u) =>
          u.status === "active" &&
          (u.role === "teller" || u.role === "coordinator") &&
          (!pushBranchId || u.branchId === pushBranchId || u.scopeType === "head_office")
      ),
    [users, pushBranchId]
  );

  const userDetails = useCallback(
    (userId: string) => {
      const u = users.find((x) => x.userId === userId);
      if (!u) {
        return { name: `${userId.slice(0, 8)}…`, roleLabel: "staff" };
      }
      return {
        name: u.fullName ?? u.email,
        roleLabel: u.role.replace(/_/g, " ")
      };
    },
    [users]
  );

  const userLabel = useCallback(
    (userId: string) => {
      const d = userDetails(userId);
      return `${d.name} (${d.roleLabel})`;
    },
    [userDetails]
  );

  const branchLabel = useCallback(
    (branchId: string) => formatBranchLabel(branchId, branches),
    [branches]
  );

  async function handleAllocate(session: BranchFloatSession) {
    try {
      await allocate(session);
      showToast(
        isFloatTopUpRequest(session)
          ? "Extra float released — day capital updated"
          : "Till opened with float + physical cash",
        "success"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not release float", "error");
    }
  }

  async function handlePush(e: FormEvent) {
    e.preventDefault();
    try {
      await push();
      showToast("Till opened with float + physical cash for teller", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to push float", "error");
    }
  }

  async function handleSettle(session: BranchFloatSession) {
    try {
      await settle(session);
      showToast("Session settled", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to settle", "error");
    }
  }

  async function handleApproveExtraCash(session: BranchFloatSession) {
    try {
      await approveExtraCash(session);
      showToast("Extra cash approved", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not approve extra cash", "error");
    }
  }

  async function handleApproveExpense(session: BranchFloatSession) {
    try {
      await approveExpense(session);
      showToast("Expense approved", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not approve expense", "error");
    }
  }

  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const priorOpenSessions = useMemo(
    () => todaySessions.filter((s) => s.status === "open" && s.businessDate < todayIso),
    [todaySessions, todayIso]
  );

  const closedAwaitingSettle = useMemo(
    () => todaySessions.filter((s) => s.status === "closed"),
    [todaySessions]
  );

  const expectedCashForSession = useCallback((s: BranchFloatSession): number => {
    if (s.expectedClosing != null) return s.expectedClosing;
    return Math.max(
      0,
      Math.round(
        (s.initialCash +
          s.extraCash +
          s.totalDeposits +
          s.totalDailySusu -
          s.totalWithdrawals -
          (s.totalFieldWithdrawals ?? 0) -
          s.totalExpenses) *
          100
      ) / 100
    );
  }, []);

  const summary = useMemo(() => {
    let openCount = 0;
    let closedCount = 0;
    let settledCount = 0;
    let totalFloat = 0;
    let totalPhysicalCash = 0;
    let totalExpectedCash = 0;

    for (const s of todaySessions) {
      if (s.status === "open") openCount += 1;
      else if (s.status === "closed") closedCount += 1;
      else if (s.status === "settled") settledCount += 1;

      if (s.status !== "rejected") {
        totalFloat += s.openingFloat ?? 0;
        totalPhysicalCash += (s.initialCash ?? 0) + (s.extraCash ?? 0);
      }
      if (s.status === "open" || s.status === "closed" || s.status === "settled") {
        totalExpectedCash += expectedCashForSession(s);
      }
    }

    const totalDayCapital = Math.round((totalFloat + totalPhysicalCash) * 100) / 100;
    const actionQueueCount = pending.length + closedCount + priorOpenSessions.length;

    return {
      openCount,
      closedCount,
      settledCount,
      totalFloat: Math.round(totalFloat * 100) / 100,
      totalPhysicalCash: Math.round(totalPhysicalCash * 100) / 100,
      totalDayCapital,
      totalExpectedCash: Math.round(totalExpectedCash * 100) / 100,
      actionQueueCount
    };
  }, [todaySessions, pending.length, priorOpenSessions.length, expectedCashForSession]);

  const filteredSessions = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase();
    return todaySessions.filter((s) => {
      if (statusFilter !== "all" && s.status !== statusFilter) return false;
      if (branchFilter !== "all" && s.branchId !== branchFilter) return false;
      if (!q) return true;
      const d = userDetails(s.cashierUserId);
      const b = branchLabel(s.branchId);
      return (
        d.name.toLowerCase().includes(q) ||
        d.roleLabel.toLowerCase().includes(q) ||
        b.toLowerCase().includes(q) ||
        STATUS_LABEL[s.status].toLowerCase().includes(q)
      );
    });
  }, [todaySessions, statusFilter, branchFilter, sessionSearch, userDetails, branchLabel]);

  const pushPreview = useMemo(() => {
    const f = Math.max(0, Number(pushAmount) || 0);
    const c = Math.max(0, Number(pushInitialCash) || 0);
    return {
      floatVal: f,
      cashVal: c,
      dayCapital: Math.round((f + c) * 100) / 100
    };
  }, [pushAmount, pushInitialCash]);

  const closeVariancePreview = useMemo(() => {
    if (!closingTarget || !closingCash.trim()) return null;
    const actual = Number(closingCash);
    if (!Number.isFinite(actual) || actual < 0) return null;
    const exp = expectedCashForSession(closingTarget);
    const diff = Math.round((actual - exp) * 100) / 100;
    if (Math.abs(diff) < 0.005) return { type: "balanced" as const, amount: 0 };
    if (diff > 0) return { type: "overage" as const, amount: diff };
    return { type: "shortage" as const, amount: Math.abs(diff) };
  }, [closingTarget, closingCash, expectedCashForSession]);

  async function handleClosePrior(e: FormEvent) {
    e.preventDefault();
    if (!closingTarget) return;
    const actual = Number(closingCash);
    if (!Number.isFinite(actual) || actual < 0) {
      showToast("Enter the physical cash counted", "error");
      return;
    }
    try {
      await closeSession(closingTarget, actual, closingNote.trim() || undefined);
      showToast(`Closed ${closingTarget.businessDate} till`, "success");
      setClosingTarget(null);
      setClosingCash("");
      setClosingNote("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not close till", "error");
    }
  }

  const canManage = role === "admin" || role === "coordinator";

  return (
    <div className="tfa-page">
      {/* Modern Hero Header */}
      <header className="card tfa-hero">
        <div className="tfa-hero__top">
          <div className="tfa-hero__title-group">
            <div className="tfa-hero__eyebrow-row">
              <span className="tco-eyebrow">Susu management</span>
              <span
                className={`tco-status-badge ${
                  summary.actionQueueCount > 0
                    ? "tco-status-badge--warn"
                    : summary.openCount > 0
                      ? "tco-status-badge--live"
                      : "tco-status-badge--info"
                }`}
              >
                <span className="tco-status-badge__dot" aria-hidden="true" />
                {summary.actionQueueCount > 0
                  ? `${summary.actionQueueCount} action${summary.actionQueueCount === 1 ? "" : "s"} awaiting review`
                  : summary.openCount > 0
                    ? `${summary.openCount} active till${summary.openCount === 1 ? "" : "s"} open`
                    : "No open tills"}
              </span>
            </div>
            <h1 className="tfa-hero__title">Till float</h1>
            <p className="tfa-hero__subtitle muted">
              Allocate separate deposit float capacity and physical drawer cash to tellers. Day
              capital equals float plus initial cash and top-ups.
            </p>
            <div className="tco-hero__meta-pills">
              <span className="tco-meta-pill">
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <rect
                    x="3.5"
                    y="4.5"
                    width="13"
                    height="12"
                    rx="2"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  />
                  <path
                    d="M6.5 2.75V5.5M13.5 2.75V5.5M3.5 8.25h13"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                <span>{formatDisplayDate(todayIso)}</span>
              </span>
              <span className="tco-meta-pill">
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M3.5 17h13M5 17V5.5L10 3l5 2.5V17M8.5 9h3M8.5 12h3"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>
                  {branches.length} branch{branches.length === 1 ? "" : "es"}
                </span>
              </span>
              <Link to="/app/susu/collections" className="tco-meta-pill tfa-meta-link">
                <span>Branch counter →</span>
              </Link>
            </div>
          </div>

          <div className="tfa-hero__actions">
            {canManage ? (
              <button
                type="button"
                className="button tco-btn-icon"
                disabled={busy || branches.length === 0}
                onClick={openPushModal}
              >
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M10 4.5v11M4.5 10h11"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
                Push &amp; open till
              </button>
            ) : null}
            <Link to="/app/susu/teller-callover" className="button secondary">
              Teller call-over
            </Link>
            <button
              type="button"
              className="button secondary tco-btn-icon"
              disabled={loading || busy}
              onClick={() => void refresh()}
            >
              <svg
                className={loading ? "tco-spin" : undefined}
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M16 10a6 6 0 1 1-1.76-4.24M16 4v3.5h-3.5"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {loading ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
      </header>

      {!canManage ? (
        <section className="card tfa-empty-access">
          <h3>Restricted workspace</h3>
          <p className="muted">Only admins or coordinators can manage teller till float.</p>
        </section>
      ) : (
        <>
          {/* KPI Summary Strip */}
          <section className="tfa-kpi-grid" aria-label="Today's till float overview">
            <article className="card tco-kpi tco-kpi--in">
              <div className="tco-kpi__top">
                <span className="tco-kpi__label">Active tills</span>
                <span className="tco-kpi__icon tco-kpi__icon--in" aria-hidden="true">
                  <svg viewBox="0 0 20 20" fill="none">
                    <rect
                      x="2.75"
                      y="5"
                      width="14.5"
                      height="10"
                      rx="2"
                      stroke="currentColor"
                      strokeWidth="1.6"
                    />
                    <circle cx="10" cy="10" r="2.2" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </span>
              </div>
              <p className="tco-kpi__value">
                {summary.openCount}{" "}
                <span className="tfa-kpi-unit">open</span>
              </p>
              <p className="tco-kpi__meta">
                {summary.closedCount} awaiting settle · {summary.settledCount} settled
              </p>
            </article>

            <article className="card tco-kpi tco-kpi--highlight">
              <div className="tco-kpi__top">
                <span className="tco-kpi__label">Total float capacity</span>
                <span className="tco-kpi__icon tco-kpi__icon--primary" aria-hidden="true">
                  <svg viewBox="0 0 20 20" fill="none">
                    <path
                      d="M4 13.5 8 9.5l3 3 5-6M13 6.5h3v3"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </div>
              <p className="tco-kpi__value">{formatMoney(summary.totalFloat)}</p>
              <p className="tco-kpi__meta">
                Day capital: <strong>{formatMoney(summary.totalDayCapital)}</strong>
              </p>
            </article>

            <article className="card tco-kpi">
              <div className="tco-kpi__top">
                <span className="tco-kpi__label">Physical cash issued</span>
                <span className="tco-kpi__icon tco-kpi__icon--neutral" aria-hidden="true">
                  <svg viewBox="0 0 20 20" fill="none">
                    <path
                      d="M3.5 6.5h13v8.5a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 15V6.5ZM3.5 6.5l1.5-3h10l1.5 3M8 10.5h4"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </div>
              <p className="tco-kpi__value">{formatMoney(summary.totalPhysicalCash)}</p>
              <p className="tco-kpi__meta">
                Expected in drawers: <strong>{formatMoney(summary.totalExpectedCash)}</strong>
              </p>
            </article>

            <article
              className={`card tco-kpi ${
                summary.actionQueueCount > 0 ? "tfa-kpi--warn" : ""
              }`}
            >
              <div className="tco-kpi__top">
                <span className="tco-kpi__label">Pending approvals</span>
                <span
                  className={`tco-kpi__icon ${
                    summary.actionQueueCount > 0
                      ? "tfa-kpi__icon--warn"
                      : "tco-kpi__icon--in"
                  }`}
                  aria-hidden="true"
                >
                  <svg viewBox="0 0 20 20" fill="none">
                    {summary.actionQueueCount > 0 ? (
                      <path
                        d="M10 3.5 17 16H3L10 3.5ZM10 8v3.5M10 13.8h.01"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ) : (
                      <>
                        <circle cx="10" cy="10" r="6.5" stroke="currentColor" strokeWidth="1.6" />
                        <path
                          d="M7.2 10.2 9.2 12.2 13 8.2"
                          stroke="currentColor"
                          strokeWidth="1.7"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </>
                    )}
                  </svg>
                </span>
              </div>
              <p className="tco-kpi__value">
                {pending.length}{" "}
                <span className="tfa-kpi-unit">
                  request{pending.length === 1 ? "" : "s"}
                </span>
              </p>
              <p className="tco-kpi__meta">
                {closedAwaitingSettle.length > 0
                  ? `${closedAwaitingSettle.length} closed till(s) awaiting settle`
                  : priorOpenSessions.length > 0
                    ? `${priorOpenSessions.length} prior-day till(s) unclosed`
                    : "Queue is all clear"}
              </p>
            </article>
          </section>

          {/* Prior Unclosed Tills Guard */}
          {priorOpenSessions.length > 0 ? (
            <section className="card tfa-guard" role="alert">
              <div className="tfa-guard__head">
                <div className="tco-alert-banner__icon" aria-hidden="true">
                  <svg viewBox="0 0 20 20" fill="none">
                    <path
                      d="M10 3.2 17.5 16.2H2.5L10 3.2ZM10 8v3.6M10 14h.01"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
                <div>
                  <span className="tco-eyebrow">Action required</span>
                  <h2>Prior unclosed tills ({priorOpenSessions.length})</h2>
                  <p className="muted">
                    These tellers cannot open a new till today until their earlier session is
                    closed. Admin or coordinator can close on behalf of an absent teller.
                  </p>
                </div>
              </div>
              <div className="tfa-guard__list">
                {priorOpenSessions.map((session) => {
                  const exp = expectedCashForSession(session);
                  const d = userDetails(session.cashierUserId);
                  return (
                    <div key={session.id} className="tfa-guard__row">
                      <div className="tfa-staff-cell">
                        <span className="tfa-avatar tfa-avatar--warn" aria-hidden="true">
                          {getInitials(d.name)}
                        </span>
                        <div className="tfa-staff-cell__copy">
                          <strong>{d.name}</strong>
                          <span className="muted">
                            {branchLabel(session.branchId)} ·{" "}
                            <span className="tfa-date-chip">{session.businessDate}</span> ·
                            Requested {formatTimeStamp(session.requestedAt)} · Expected{" "}
                            <strong>{formatMoney(exp)}</strong>
                          </span>
                        </div>
                      </div>
                      {currentUserId && session.cashierUserId === currentUserId ? (
                        <Link to="/app/susu/teller-callover" className="button secondary">
                          Open Teller call-over to close
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={busy}
                          onClick={() => {
                            setClosingTarget(session);
                            setClosingCash(exp.toFixed(2));
                            setClosingNote("");
                          }}
                        >
                          Close {session.businessDate} till
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* Pending Requests Queue */}
          <section className="card tfa-panel">
            <div className="tfa-panel__head">
              <div>
                <span className="tco-eyebrow">Approvals queue</span>
                <h2>
                  Pending requests
                  <span
                    className={`tfa-count-pill${
                      pending.length > 0 ? " tfa-count-pill--warn" : ""
                    }`}
                  >
                    {pending.length}
                  </span>
                </h2>
                <p className="muted">
                  Review teller float requests, mid-day float top-ups, extra cash requests, and
                  drawer expense approvals.
                </p>
              </div>
              <button
                type="button"
                className="button secondary tco-btn-sm"
                disabled={busy || branches.length === 0}
                onClick={openPushModal}
              >
                + Push float without request
              </button>
            </div>

            {loading && pending.length === 0 ? (
              <div className="tco-loading-state" role="status">
                <span className="tco-spinner" aria-hidden="true" />
                <span>Checking pending float requests…</span>
              </div>
            ) : pending.length === 0 ? (
              <div className="tfa-queue-empty">
                <span className="tfa-queue-empty__icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none">
                    <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
                    <path
                      d="M8.5 12.2 10.9 14.6 15.8 9.5"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <div>
                  <strong>All caught up</strong>
                  <p className="muted">
                    No pending float, cash top-up, or expense requests right now. Use{" "}
                    <strong>Push &amp; open till</strong> to proactively open a teller&apos;s till.
                  </p>
                </div>
              </div>
            ) : (
              <ul className="tfa-request-list">
                {pending.map((s) => {
                  const d = userDetails(s.cashierUserId);
                  const isTopUp = isFloatTopUpRequest(s);
                  const noteText = isTopUp ? s.topUpNote : s.requestedNote;
                  return (
                    <li key={s.id} className="tfa-request-card">
                      <div className="tfa-request-card__info">
                        <span className="tfa-avatar" aria-hidden="true">
                          {getInitials(d.name)}
                        </span>
                        <div className="tfa-request-card__meta">
                          <div className="tfa-request-card__title">
                            <strong>{d.name}</strong>
                            <span className="tfa-role-pill">{d.roleLabel}</span>
                            <span className="tfa-type-pill">
                              {isTopUp ? "Float top-up" : "Till request"}
                            </span>
                          </div>
                          <p className="muted">
                            {branchLabel(s.branchId)} · {s.businessDate} at{" "}
                            <strong>{formatTimeStamp(s.requestedAt, todayIso)}</strong> · Requested{" "}
                            <strong>{formatMoney(pendingFloatAmount(s))}</strong>
                          </p>
                          {noteText ? <p className="tfa-request-card__note">“{noteText}”</p> : null}
                        </div>
                      </div>

                      <div className="tfa-request-card__controls">
                        {s.status === "requested" || isTopUp ? (
                          <div className="tfa-inline-inputs">
                            <label className="tfa-mini-field">
                              <span>Float (GHS)</span>
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                className="input-no-spin"
                                value={allocateAmount[s.id] ?? String(pendingFloatAmount(s))}
                                onChange={(e) => setAllocateAmount(s.id, e.target.value)}
                              />
                            </label>
                            {!isTopUp ? (
                              <label className="tfa-mini-field">
                                <span>Initial cash (GHS)</span>
                                <input
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  className="input-no-spin"
                                  value={allocateInitialCash[s.id] ?? String(s.initialCash ?? 0)}
                                  onChange={(e) => setAllocateInitialCash(s.id, e.target.value)}
                                />
                              </label>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="tfa-request-card__btns">
                          {s.status === "requested" || isTopUp ? (
                            <button
                              type="button"
                              className="button tco-btn-sm"
                              disabled={busy}
                              onClick={() => void handleAllocate(s)}
                            >
                              {isTopUp ? "Approve float" : "Approve & open"}
                            </button>
                          ) : null}
                          {(s.extraCashRequested ?? 0) > 0 ? (
                            <button
                              type="button"
                              className="button tco-btn-sm"
                              disabled={busy}
                              onClick={() => void handleApproveExtraCash(s)}
                            >
                              Approve cash {formatMoney(s.extraCashRequested ?? 0)}
                            </button>
                          ) : null}
                          {(s.expenseRequested ?? 0) > 0 ? (
                            <button
                              type="button"
                              className="button secondary tco-btn-sm"
                              disabled={busy}
                              onClick={() => void handleApproveExpense(s)}
                            >
                              Approve expense {formatMoney(s.expenseRequested ?? 0)}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Closed — Awaiting Settlement Queue */}
          {closedAwaitingSettle.length > 0 ? (
            <section className="card tfa-panel tfa-panel--settle">
              <div className="tfa-panel__head">
                <div>
                  <span className="tco-eyebrow">End-of-day handoff</span>
                  <h2>
                    Closed — awaiting settlement
                    <span className="tfa-count-pill tfa-count-pill--info">
                      {closedAwaitingSettle.length}
                    </span>
                  </h2>
                  <p className="muted">
                    Verify counted drawer cash and settle each closed till back to the branch vault.
                  </p>
                </div>
              </div>

              <ul className="tfa-settle-list">
                {closedAwaitingSettle.map((s) => {
                  const d = userDetails(s.cashierUserId);
                  const exp = expectedCashForSession(s);
                  const variance = s.variance ?? 0;
                  const hasVariance = Math.abs(variance) >= 0.005;
                  return (
                    <li key={s.id} className="tfa-settle-card">
                      <div className="tfa-staff-cell">
                        <span className="tfa-avatar" aria-hidden="true">
                          {getInitials(d.name)}
                        </span>
                        <div className="tfa-staff-cell__copy">
                          <strong>{d.name}</strong>
                          <span className="muted">
                            {branchLabel(s.branchId)} · Requested{" "}
                            {formatTimeStamp(s.requestedAt, todayIso)}
                            {s.closedAt ? ` · Closed ${formatTimeStamp(s.closedAt, todayIso)}` : ""}
                          </span>
                        </div>
                      </div>
                      <div className="tfa-settle-metrics">
                        <div>
                          <span>Expected</span>
                          <strong>{formatMoney(exp)}</strong>
                        </div>
                        <div>
                          <span>Actual counted</span>
                          <strong>{formatMoney(s.actualClosing ?? 0)}</strong>
                        </div>
                        <div>
                          <span>Variance</span>
                          <strong
                            className={
                              !hasVariance
                                ? "tco-val--in"
                                : variance > 0
                                  ? "tfa-val--warn"
                                  : "tco-val--out"
                            }
                          >
                            {!hasVariance
                              ? "Balanced"
                              : `${variance > 0 ? "+" : "−"} ${formatMoney(Math.abs(variance))}`}
                          </strong>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="button tco-btn-sm"
                        disabled={busy}
                        onClick={() => void handleSettle(s)}
                      >
                        Settle &amp; approve
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {/* Today's Till Sessions Ledger */}
          <section className="card tfa-panel">
            <div className="tfa-panel__head">
              <div>
                <span className="tco-eyebrow">Live drawer ledger</span>
                <h2>
                  Today&apos;s till sessions
                  <span className="tfa-count-pill">{todaySessions.length}</span>
                </h2>
                <p className="muted">
                  Real-time float capacity, physical cash issued, expected drawer cash, and closing
                  status for every counter cashier.
                </p>
              </div>
              <Link to="/app/susu/closing-balances" className="button secondary tco-btn-sm">
                Vault closing balances →
              </Link>
            </div>

            {todaySessions.length > 0 ? (
              <div className="tco-toolbar">
                <div className="teller-callover-search tco-search" role="search">
                  <svg
                    className="teller-callover-search__icon"
                    viewBox="0 0 20 20"
                    fill="none"
                    aria-hidden="true"
                  >
                    <circle cx="9" cy="9" r="5.75" stroke="currentColor" strokeWidth="1.8" />
                    <path
                      d="M13.5 13.5L17 17"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </svg>
                  <input
                    type="search"
                    className="teller-callover-search__input"
                    value={sessionSearch}
                    onChange={(e) => setSessionSearch(e.target.value)}
                    placeholder="Search teller, branch, or status…"
                    aria-label="Filter till sessions"
                  />
                  {sessionSearch.trim() ? (
                    <button
                      type="button"
                      className="teller-callover-search__clear"
                      onClick={() => setSessionSearch("")}
                      aria-label="Clear search"
                    >
                      ×
                    </button>
                  ) : null}
                </div>

                <div className="tfa-session-filters">
                  {branches.length > 1 ? (
                    <select
                      className="tfa-branch-select"
                      value={branchFilter}
                      onChange={(e) => setBranchFilter(e.target.value)}
                      aria-label="Filter by branch"
                    >
                      <option value="all">All branches</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.code})
                        </option>
                      ))}
                    </select>
                  ) : null}

                  <div className="tco-filter-chips" role="tablist" aria-label="Filter by status">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={statusFilter === "all"}
                      className={`tco-chip${statusFilter === "all" ? " tco-chip--active" : ""}`}
                      onClick={() => setStatusFilter("all")}
                    >
                      All <span>{todaySessions.length}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={statusFilter === "open"}
                      className={`tco-chip${statusFilter === "open" ? " tco-chip--active" : ""}`}
                      onClick={() => setStatusFilter("open")}
                    >
                      Open <span>{summary.openCount}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={statusFilter === "closed"}
                      className={`tco-chip${statusFilter === "closed" ? " tco-chip--active" : ""}`}
                      onClick={() => setStatusFilter("closed")}
                    >
                      Awaiting <span>{summary.closedCount}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={statusFilter === "settled"}
                      className={`tco-chip${statusFilter === "settled" ? " tco-chip--active" : ""}`}
                      onClick={() => setStatusFilter("settled")}
                    >
                      Settled <span>{summary.settledCount}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {todaySessions.length === 0 ? (
              <div className="tco-empty">
                <span className="tco-empty__icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none">
                    <rect
                      x="3.5"
                      y="6"
                      width="17"
                      height="12"
                      rx="2.5"
                      stroke="currentColor"
                      strokeWidth="1.6"
                    />
                    <circle cx="12" cy="12" r="2.5" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                </span>
                <strong>No till sessions opened today</strong>
                <p className="muted">
                  Click <strong>Push &amp; open till</strong> above to allocate opening float and
                  physical cash to a teller.
                </p>
              </div>
            ) : filteredSessions.length === 0 ? (
              <div className="tco-empty">
                <strong>No till sessions match your filter</strong>
                <p className="muted">
                  Try clearing the search query or switching branch/status filters.
                </p>
                <button
                  type="button"
                  className="tco-link-btn"
                  onClick={() => {
                    setSessionSearch("");
                    setStatusFilter("all");
                    setBranchFilter("all");
                  }}
                >
                  Reset filters
                </button>
              </div>
            ) : (
              <div className="tfa-table-wrap">
                <table className="tfa-table">
                  <thead>
                    <tr>
                      <th>Staff</th>
                      <th>Branch</th>
                      <th>Status</th>
                      <th className="tfa-num">Float</th>
                      <th className="tfa-num">Cash / Cap</th>
                      <th className="tfa-num">Expected</th>
                      <th className="tfa-num">Variance</th>
                      <th className="tfa-action-col">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSessions.map((s) => {
                      const d = userDetails(s.cashierUserId);
                      const exp = expectedCashForSession(s);
                      const physicalCash = (s.initialCash ?? 0) + (s.extraCash ?? 0);
                      const dayCapital = s.openingFloat + physicalCash;
                      const showExpected =
                        s.status === "open" || s.status === "closed" || s.status === "settled";
                      const variance = s.variance;
                      const hasVariance = variance != null && Math.abs(variance) >= 0.005;
                      const reqTime = formatTimeStamp(s.requestedAt, todayIso);
                      const allocTime = s.allocatedAt
                        ? formatTimeStamp(s.allocatedAt, todayIso)
                        : null;
                      const closeTime = s.closedAt ? formatTimeStamp(s.closedAt, todayIso) : null;
                      const timeTooltip = [
                        `Requested: ${reqTime}`,
                        allocTime && allocTime !== reqTime ? `Opened: ${allocTime}` : null,
                        closeTime ? `Closed: ${closeTime}` : null
                      ]
                        .filter(Boolean)
                        .join(" · ");

                      return (
                        <tr key={s.id}>
                          <td>
                            <div className="tfa-staff-cell">
                              <span className="tfa-avatar" aria-hidden="true">
                                {getInitials(d.name)}
                              </span>
                              <div className="tfa-staff-cell__copy">
                                <strong>{d.name}</strong>
                                <span className="tfa-role-pill">{d.roleLabel}</span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <span className="tfa-branch-chip">{branchLabel(s.branchId)}</span>
                          </td>
                          <td>
                            <div className="tfa-status-stack" title={timeTooltip}>
                              <span className={`tfa-status tfa-status--${s.status}`}>
                                <span className="tfa-status__dot" aria-hidden="true" />
                                {STATUS_LABEL[s.status]}
                              </span>
                              <span className="tfa-status-time muted">
                                Req {reqTime}
                                {closeTime ? ` · Cls ${closeTime}` : ""}
                              </span>
                            </div>
                          </td>
                          <td className="tfa-num">
                            <strong>{formatMoney(s.openingFloat)}</strong>
                          </td>
                          <td className="tfa-num">
                            <div className="tfa-cash-stack">
                              <strong>{formatMoney(physicalCash)}</strong>
                              <span className="muted">Cap {formatMoney(dayCapital)}</span>
                            </div>
                          </td>
                          <td className="tfa-num">
                            {showExpected ? (
                              <strong>{formatMoney(exp)}</strong>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          <td className="tfa-num">
                            {variance == null ? (
                              <span className="muted">—</span>
                            ) : !hasVariance ? (
                              <span className="tfa-var-pill tfa-var-pill--ok">Balanced</span>
                            ) : variance > 0 ? (
                              <span className="tfa-var-pill tfa-var-pill--over">
                                + {formatMoney(variance)}
                              </span>
                            ) : (
                              <span className="tfa-var-pill tfa-var-pill--short">
                                − {formatMoney(Math.abs(variance))}
                              </span>
                            )}
                          </td>
                          <td className="tfa-action-col">
                            {s.status === "open" ? (
                              currentUserId && s.cashierUserId === currentUserId ? (
                                <Link
                                  to="/app/susu/teller-callover"
                                  className="button secondary tco-btn-sm"
                                >
                                  Teller call-over
                                </Link>
                              ) : (
                                <button
                                  type="button"
                                  className="button secondary tco-btn-sm"
                                  disabled={busy}
                                  onClick={() => {
                                    setClosingTarget(s);
                                    setClosingCash(exp.toFixed(2));
                                    setClosingNote("");
                                  }}
                                >
                                  Close till
                                </button>
                              )
                            ) : s.status === "closed" ? (
                              <button
                                type="button"
                                className="button tco-btn-sm"
                                disabled={busy}
                                onClick={() => void handleSettle(s)}
                              >
                                Settle
                              </button>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Close Till Modal */}
          <Modal
            open={Boolean(closingTarget)}
            onClose={() => !busy && setClosingTarget(null)}
            title={`Close till (${closingTarget?.businessDate ?? ""})`}
            subtitle={
              closingTarget
                ? `${userLabel(closingTarget.cashierUserId)} · ${branchLabel(closingTarget.branchId)}`
                : undefined
            }
            panelClassName="modal-panel--till-movement"
            footer={
              <>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => setClosingTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  form="admin-close-prior-till"
                  className="button"
                  disabled={busy}
                >
                  {busy ? "Closing…" : "Close till"}
                </button>
              </>
            }
          >
            <form
              id="admin-close-prior-till"
              className="till-movement-form"
              onSubmit={(e) => void handleClosePrior(e)}
            >
              <div className="tfa-modal-summary">
                <div>
                  <span>Expected drawer cash</span>
                  <strong>
                    {closingTarget ? formatMoney(expectedCashForSession(closingTarget)) : "—"}
                  </strong>
                </div>
                <div>
                  <span>Status on close</span>
                  <strong>
                    {closeVariancePreview
                      ? closeVariancePreview.type === "balanced"
                        ? "Balanced"
                        : closeVariancePreview.type === "overage"
                          ? `Overage + ${formatMoney(closeVariancePreview.amount)}`
                          : `Shortage − ${formatMoney(closeVariancePreview.amount)}`
                      : "Enter counted cash"}
                  </strong>
                </div>
              </div>
              <p className="muted till-movement-form__hint">
                Any difference automatically records a Branch Till overage/shortage case.
              </p>
              <label className="field">
                <span>Physical cash counted (GHS)</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={closingCash}
                  onChange={(e) => setClosingCash(e.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span>Note (optional)</span>
                <input
                  type="text"
                  value={closingNote}
                  onChange={(e) => setClosingNote(e.target.value)}
                  placeholder="e.g. Closed on behalf of absent teller"
                />
              </label>
            </form>
          </Modal>

          {/* Push Float + Cash Modal */}
          <Modal
            open={pushOpen}
            onClose={() => !busy && closePushModal()}
            title="Push float + cash"
            subtitle="Open a teller's till for today — no request needed"
            panelClassName="modal-panel--till-movement"
            footer={
              <>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={closePushModal}
                >
                  Cancel
                </button>
                <button type="submit" form="push-float-form" className="button" disabled={busy}>
                  {busy ? "Opening…" : "Push & open till"}
                </button>
              </>
            }
          >
            <form
              id="push-float-form"
              className="till-movement-form"
              onSubmit={(e) => void handlePush(e)}
            >
              <p className="muted till-movement-form__hint">
                Float is deposit capacity. Initial cash is physical notes handed over — use 0 if
                none yet. Day capital = float + initial cash.
              </p>
              <label className="field">
                <span>Branch</span>
                <select
                  value={pushBranchId}
                  onChange={(e) => setPushBranchId(e.target.value)}
                  required
                >
                  <option value="">Select branch</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Teller / coordinator</span>
                <select
                  value={pushUserId}
                  onChange={(e) => setPushUserId(e.target.value)}
                  required
                >
                  <option value="">Select staff</option>
                  {counterStaff.map((u) => (
                    <option key={u.userId} value={u.userId}>
                      {u.fullName ?? u.email} — {u.role.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </label>
              <div className="tfa-modal-two-col">
                <label className="field">
                  <span>Opening float (GHS)</span>
                  <input
                    type="number"
                    className="input-no-spin"
                    min={0}
                    step="0.01"
                    value={pushAmount}
                    onChange={(e) => setPushAmount(e.target.value)}
                    placeholder="0.00"
                    required
                    autoFocus
                  />
                </label>
                <label className="field">
                  <span>Initial physical cash (GHS)</span>
                  <input
                    type="number"
                    className="input-no-spin"
                    min={0}
                    step="0.01"
                    value={pushInitialCash}
                    onChange={(e) => setPushInitialCash(e.target.value)}
                    placeholder="0.00"
                    required
                  />
                </label>
              </div>
              <div className="tfa-modal-summary">
                <div>
                  <span>Float capacity</span>
                  <strong>{formatMoney(pushPreview.floatVal)}</strong>
                </div>
                <div>
                  <span>Physical cash</span>
                  <strong>{formatMoney(pushPreview.cashVal)}</strong>
                </div>
                <div>
                  <span>Day capital</span>
                  <strong className="tco-val--in">{formatMoney(pushPreview.dayCapital)}</strong>
                </div>
              </div>
            </form>
          </Modal>
        </>
      )}
    </div>
  );
}
