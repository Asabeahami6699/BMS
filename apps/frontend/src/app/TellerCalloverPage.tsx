import {
  formatAccountAmount,
  SUSU_COMMISSION_DEBIT_TAG,
  SUSU_COMMISSION_REFUND_TAG
} from "@bms/shared";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import {
  AccountingAmountInput,
  formatAccountingInput,
  parseAccountingAmount
} from "../components/AccountingAmountInput";
import { useToast } from "../components/Toast";
import { toUserFacingError } from "../lib/networkError";
import type { AppRole, BranchCounterStatementLine, BranchFloatSession } from "./api";
import { closeBranchFloat, settleBranchFloat } from "./api";
import { formatBranchLabel } from "./branchDisplay";
import { useBranchCounterStore } from "./stores/branchCounterStore";
import { usePageLoading } from "./hooks/usePageLoading";

type Props = {
  role: AppRole;
};

type CheckFilter = "all" | "unchecked" | "checked";

const REQUIRES_FLOAT = new Set<AppRole>(["teller", "coordinator"]);

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatMoney(n: number): string {
  return `GHS ${formatAccountAmount(n)}`;
}

function formatDisplayDate(iso: string): string {
  if (!iso) return "";
  try {
    const [y, m, d] = iso.split("-").map(Number);
    if (!y || !m || !d) return iso;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString(undefined, {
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

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return "";
  }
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

function computeSessionExpectedCash(session: BranchFloatSession): number {
  if (session.expectedClosing != null) {
    return session.expectedClosing;
  }
  return (
    Math.round(
      (session.initialCash +
        session.extraCash +
        session.totalDeposits +
        session.totalDailySusu -
        session.totalWithdrawals -
        session.totalExpenses) *
        100
    ) / 100
  );
}

function isFieldPayoutLine(line: BranchCounterStatementLine): boolean {
  const notes = (line.notes ?? "").toLowerCase();
  return (
    notes.includes("teller cash payout") ||
    notes.includes("agency withdrawal") ||
    notes.includes("teller payout")
  );
}

/**
 * Field-agent call-over batches (already verified on Susu -> Callover batches) and
 * Savings initial deposits credited on account approval bypass the teller cash drawer
 * (`branch_float_sessions`), so exclude them from a cashier's personal drawer call-over.
 */
function isNonDrawerCounterLine(line: BranchCounterStatementLine): boolean {
  const notes = (line.notes ?? "").toLowerCase();
  if (isFieldPayoutLine(line)) {
    return false;
  }
  if (notes.includes("batch ")) {
    return true;
  }
  if (
    notes.startsWith("savings initial deposit") ||
    notes.startsWith("balance of savings initial deposit")
  ) {
    return true;
  }
  return false;
}

export function TellerCalloverPage({ role }: Props) {
  const { showToast } = useToast();
  const isHeadOfficeRole = role === "admin" || role === "accountant" || role === "auditor";
  const isAdminLike = role === "admin" || role === "coordinator";
  const needsFloat = REQUIRES_FLOAT.has(role);

  const {
    branches,
    statement,
    tellerTodayStatement,
    statementBranchId,
    statementDate,
    floatSession,
    priorOpenFloatSession,
    floatSummary,
    loading,
    refreshing,
    statementLoading,
    error,
    tellerCalloverCheckedBySession,
    tellerCalloverConfirmedBySession,
    initBranchScope,
    hydrate,
    refresh,
    startLiveSync,
    stopLiveSync,
    setStatementBranchId,
    setStatementDate,
    toggleTellerCalloverTx,
    setTellerCalloverMany,
    setTellerCalloverConfirmed,
    markTellerCalloverCompleted
  } = useBranchCounterStore(
    useShallow((s) => ({
      branches: s.branches,
      statement: s.statement,
      tellerTodayStatement: s.tellerTodayStatement,
      statementBranchId: s.statementBranchId,
      statementDate: s.statementDate,
      floatSession: s.floatSession,
      priorOpenFloatSession: s.priorOpenFloatSession,
      floatSummary: s.floatSummary,
      loading: s.loading,
      refreshing: s.refreshing,
      statementLoading: s.statementLoading,
      error: s.error,
      tellerCalloverCheckedBySession: s.tellerCalloverCheckedBySession,
      tellerCalloverConfirmedBySession: s.tellerCalloverConfirmedBySession,
      initBranchScope: s.initBranchScope,
      hydrate: s.hydrate,
      refresh: s.refresh,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync,
      setStatementBranchId: s.setStatementBranchId,
      setStatementDate: s.setStatementDate,
      toggleTellerCalloverTx: s.toggleTellerCalloverTx,
      setTellerCalloverMany: s.setTellerCalloverMany,
      setTellerCalloverConfirmed: s.setTellerCalloverConfirmed,
      markTellerCalloverCompleted: s.markTellerCalloverCompleted
    }))
  );

  const [search, setSearch] = useState("");
  const [checkFilter, setCheckFilter] = useState<CheckFilter>("all");
  const [staffFilter, setStaffFilter] = useState("all");
  const [actualClosing, setActualClosing] = useState("");
  const [varianceNote, setVarianceNote] = useState("");
  const [busy, setBusy] = useState(false);

  usePageLoading(loading || busy, "susu-teller-callover");

  useEffect(() => {
    initBranchScope(isHeadOfficeRole);
    hydrate({ force: true });
    startLiveSync();
    return () => stopLiveSync();
  }, [initBranchScope, isHeadOfficeRole, hydrate, startLiveSync, stopLiveSync]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  const activePersonalSession = needsFloat ? (floatSession ?? priorOpenFloatSession) : null;
  const isPriorUnclosedTill = Boolean(needsFloat && !floatSession && priorOpenFloatSession);
  const tillOpen = activePersonalSession?.status === "open";
  const isPersonalTillMode = Boolean(activePersonalSession);
  const calloverLocked = Boolean(
    isPersonalTillMode &&
      (activePersonalSession?.status === "closed" || activePersonalSession?.status === "settled")
  );

  const activeBranchId = isPersonalTillMode
    ? activePersonalSession!.branchId
    : statementBranchId || branches[0]?.id || "";
  const activeDate = isPersonalTillMode ? activePersonalSession!.businessDate : statementDate;
  const branchLabel = useMemo(
    () => formatBranchLabel(activeBranchId, branches),
    [activeBranchId, branches]
  );

  const activeStatement = useMemo(() => {
    if (isPersonalTillMode) {
      if (
        tellerTodayStatement &&
        tellerTodayStatement.summary.branchId === activePersonalSession!.branchId &&
        tellerTodayStatement.summary.date === activePersonalSession!.businessDate
      ) {
        return tellerTodayStatement;
      }
      if (
        statement &&
        statement.summary.branchId === activePersonalSession!.branchId &&
        statement.summary.date === activePersonalSession!.businessDate
      ) {
        return statement;
      }
      return tellerTodayStatement;
    }
    return statement;
  }, [isPersonalTillMode, tellerTodayStatement, statement, activePersonalSession]);

  const sessionKey = isPersonalTillMode
    ? activePersonalSession!.id
    : `review:${activeBranchId || "branch"}:${activeDate}:${staffFilter}`;

  const staffOptions = useMemo(() => {
    return activeStatement?.summary.byStaff ?? [];
  }, [activeStatement]);

  const callover = useMemo(() => {
    const rawLines = activeStatement?.lines ?? [];
    const cashierFilter = isPersonalTillMode
      ? activePersonalSession!.cashierUserId
      : staffFilter !== "all"
        ? staffFilter
        : null;

    const deposits: BranchCounterStatementLine[] = [];
    const withdrawals: BranchCounterStatementLine[] = [];

    for (const line of rawLines) {
      if (cashierFilter && line.recordedByUserId !== cashierFilter) {
        continue;
      }
      if (line.type === "susu_reversal" || line.type === "opening_balance" || line.reversedAt) {
        continue;
      }
      if (
        line.notes?.includes(SUSU_COMMISSION_DEBIT_TAG) ||
        line.notes?.includes(SUSU_COMMISSION_REFUND_TAG)
      ) {
        continue;
      }
      if (isPersonalTillMode && isNonDrawerCounterLine(line)) {
        continue;
      }
      if (line.type === "deposit" || line.type === "daily_susu") {
        deposits.push(line);
      } else if (line.type === "withdrawal") {
        withdrawals.push(line);
      }
    }

    const depositIds = deposits.map((d) => d.id);
    const withdrawalIds = withdrawals.map((w) => w.id);
    const serverChecked = isPersonalTillMode
      ? (activePersonalSession?.calloverCheckedTxIds ?? [])
      : [];
    const serverConfirmed = Boolean(
      isPersonalTillMode && activePersonalSession?.calloverConfirmedAt
    );

    const checkedIds = new Set<string>([
      ...serverChecked,
      ...(tellerCalloverCheckedBySession[sessionKey] ?? [])
    ]);
    const confirmed = Boolean(tellerCalloverConfirmedBySession[sessionKey] || serverConfirmed);

    // If a closed/settled session was confirmed (e.g. before DB checked-ID column existed
    // or opened on another device), keep every item in that closed session visibly marked.
    if (calloverLocked && confirmed && checkedIds.size === 0) {
      for (const id of depositIds) checkedIds.add(id);
      for (const id of withdrawalIds) checkedIds.add(id);
    }

    const q = search.trim().toLowerCase();
    const matchesRow = (line: BranchCounterStatementLine) => {
      const isChecked = checkedIds.has(line.id);
      if (checkFilter === "checked" && !isChecked) return false;
      if (checkFilter === "unchecked" && isChecked) return false;
      if (!q) return true;
      return (
        line.customerName.toLowerCase().includes(q) ||
        (line.customerAccountNumber ?? "").toLowerCase().includes(q) ||
        (line.notes ?? "").toLowerCase().includes(q) ||
        line.recordedByName.toLowerCase().includes(q)
      );
    };

    const visibleDeposits = deposits.filter(matchesRow);
    const visibleWithdrawals = withdrawals.filter(matchesRow);

    const checkedDepositsCount = depositIds.filter((id) => checkedIds.has(id)).length;
    const checkedWithdrawalsCount = withdrawalIds.filter((id) => checkedIds.has(id)).length;
    const totalCount = depositIds.length + withdrawalIds.length;
    const checkedCount = checkedDepositsCount + checkedWithdrawalsCount;
    const uncheckedCount = Math.max(0, totalCount - checkedCount);
    const allItemsChecked = totalCount === 0 || checkedCount === totalCount;
    const progressPct = totalCount === 0 ? 100 : Math.round((checkedCount / totalCount) * 100);
    const depositPct =
      deposits.length === 0 ? 100 : Math.round((checkedDepositsCount / deposits.length) * 100);
    const withdrawalPct =
      withdrawals.length === 0
        ? 100
        : Math.round((checkedWithdrawalsCount / withdrawals.length) * 100);

    const depositTotal = Math.round(deposits.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;
    const withdrawalTotal =
      Math.round(withdrawals.reduce((sum, l) => sum + l.amount, 0) * 100) / 100;
    const netFlow = Math.round((depositTotal - withdrawalTotal) * 100) / 100;

    return {
      deposits,
      withdrawals,
      visibleDeposits,
      visibleWithdrawals,
      depositIds,
      withdrawalIds,
      allIds: [...depositIds, ...withdrawalIds],
      checkedIds,
      checkedDepositsCount,
      checkedWithdrawalsCount,
      totalCount,
      checkedCount,
      uncheckedCount,
      allItemsChecked,
      progressPct,
      depositPct,
      withdrawalPct,
      confirmed,
      readyToClose: allItemsChecked && confirmed,
      depositTotal,
      withdrawalTotal,
      netFlow
    };
  }, [
    activeStatement,
    isPersonalTillMode,
    activePersonalSession,
    calloverLocked,
    staffFilter,
    search,
    checkFilter,
    tellerCalloverCheckedBySession,
    tellerCalloverConfirmedBySession,
    sessionKey
  ]);

  const initialCash =
    activePersonalSession?.initialCash ?? (!isPriorUnclosedTill ? floatSummary?.initialCash ?? 0 : 0);
  const extraCash =
    activePersonalSession?.extraCash ?? (!isPriorUnclosedTill ? floatSummary?.extraCash ?? 0 : 0);
  const totalExpenses =
    activePersonalSession?.totalExpenses ??
    (!isPriorUnclosedTill ? floatSummary?.totalExpenses ?? 0 : 0);
  const expectedCash = isPriorUnclosedTill
    ? computeSessionExpectedCash(activePersonalSession!)
    : floatSummary?.expectedCash ??
      (activePersonalSession ? computeSessionExpectedCash(activePersonalSession) : 0);

  const closeVariancePreview = useMemo(() => {
    const raw = actualClosing.trim();
    if (!raw) {
      return null;
    }
    const actual = parseAccountingAmount(raw);
    if (!Number.isFinite(actual) || actual < 0) {
      return null;
    }
    const variance = Math.round((actual - expectedCash) * 100) / 100;
    if (Math.abs(variance) < 0.005) {
      return { type: "balanced" as const, amount: 0, signed: 0 };
    }
    if (variance > 0) {
      return { type: "overage" as const, amount: variance, signed: variance };
    }
    return { type: "shortage" as const, amount: Math.abs(variance), signed: variance };
  }, [actualClosing, expectedCash]);

  const isViewingToday = statementDate === todayIso();
  const hasActiveFilters = Boolean(search.trim()) || checkFilter !== "all";
  const visibleMatchCount = callover.visibleDeposits.length + callover.visibleWithdrawals.length;

  async function handleCloseTill(e: FormEvent) {
    e.preventDefault();
    if (!activePersonalSession || activePersonalSession.status !== "open") {
      return;
    }
    if (!callover.allItemsChecked) {
      showToast(
        "Check off all deposits and withdrawals in Step 1 before closing your till",
        "error"
      );
      return;
    }
    if (!callover.confirmed) {
      showToast("Tick the call-over verification checkbox before closing your till", "error");
      return;
    }
    const actual = parseAccountingAmount(actualClosing);
    if (!Number.isFinite(actual) || actual < 0) {
      showToast("Enter the physical cash counted in your drawer", "error");
      return;
    }
    const variance = Math.round((actual - expectedCash) * 100) / 100;
    const absVariance = Math.abs(variance);
    if (absVariance >= 0.005 && !varianceNote.trim()) {
      showToast(
        variance > 0
          ? "Add a note explaining the overage before closing"
          : "Add a note explaining the shortage before closing",
        "error"
      );
      return;
    }
    const checkedTxIds = [...callover.checkedIds];
    setBusy(true);
    try {
      await closeBranchFloat(activePersonalSession.id, {
        actualClosing: actual,
        varianceNote: varianceNote.trim() || undefined,
        calloverCheckedTxIds: checkedTxIds,
        calloverConfirmed: true
      });
      markTellerCalloverCompleted(activePersonalSession.id, checkedTxIds);

      if (isPriorUnclosedTill) {
        showToast(
          `Closed ${activePersonalSession.businessDate} till — you can now open today's till`,
          "success"
        );
      } else if (absVariance < 0.005) {
        showToast("Till closed — drawer balanced", "success");
      } else if (variance > 0) {
        showToast(
          `Till closed — overage ${formatMoney(absVariance)} flagged on Overages/Shortages (Branch till)`,
          "success"
        );
      } else {
        showToast(
          `Till closed — shortage ${formatMoney(absVariance)} flagged on Overages/Shortages (Branch till)`,
          "success"
        );
      }
      setActualClosing("");
      setVarianceNote("");
      await refresh();
    } catch (err) {
      showToast(toUserFacingError(err, "Close till failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function handleSettleTill() {
    if (!activePersonalSession || activePersonalSession.status !== "closed") {
      return;
    }
    setBusy(true);
    try {
      await settleBranchFloat(activePersonalSession.id);
      showToast("Till session settled", "success");
      await refresh();
    } catch (err) {
      showToast(toUserFacingError(err, "Settle failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  const modeBadge = isPersonalTillMode
    ? activePersonalSession?.status === "settled"
      ? { label: "Till settled", tone: "ok" as const }
      : activePersonalSession?.status === "closed"
        ? { label: "Till closed · Pending settlement", tone: "info" as const }
        : isPriorUnclosedTill
          ? { label: `Open till · ${activePersonalSession!.businessDate}`, tone: "warn" as const }
          : { label: "Personal till · Open", tone: "live" as const }
    : { label: "Supervisor review mode", tone: "info" as const };

  const step1Done = calloverLocked || (callover.totalCount > 0 ? callover.allItemsChecked : true);
  const step2Done =
    activePersonalSession?.status === "closed" || activePersonalSession?.status === "settled";
  const step3Done = activePersonalSession?.status === "settled";

  const ringRadius = 18;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - callover.progressPct / 100);

  return (
    <div className="tco-page">
      {/* Hero Header */}
      <header className="card tco-hero">
        <div className="tco-hero__top">
          <div className="tco-hero__title-group">
            <div className="tco-hero__eyebrow-row">
              <span className="tco-eyebrow">Branch counter end-of-day</span>
              <span className={`tco-status-badge tco-status-badge--${modeBadge.tone}`}>
                <span className="tco-status-badge__dot" aria-hidden="true" />
                {modeBadge.label}
              </span>
            </div>
            <h1 className="tco-hero__title">Teller call-over</h1>
            <p className="tco-hero__subtitle muted">
              Reconcile physical deposit slips and withdrawal vouchers against posted counter
              activity before drawer close and vault handoff.
            </p>
            <div className="tco-hero__meta-pills">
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
                <strong>{branchLabel}</strong>
              </span>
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
                <span>{formatDisplayDate(activeDate)}</span>
              </span>
            </div>
          </div>

          <div className="tco-hero__right">
            <div className="tco-hero__actions">
              <Link to="/app/susu/collections" className="button secondary tco-btn-icon">
                <svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <path
                    d="M12.5 5 7.5 10l5 5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                Branch counter
              </Link>
              <button
                type="button"
                className="button secondary tco-btn-icon"
                disabled={loading || refreshing}
                onClick={() => void refresh()}
              >
                <svg
                  className={refreshing ? "tco-spin" : undefined}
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
                {refreshing ? "Refreshing…" : "Refresh"}
              </button>
            </div>

            <div className="tco-progress-pill" aria-label="Call-over verification progress">
              <svg className="tco-ring" viewBox="0 0 44 44" aria-hidden="true">
                <circle className="tco-ring__track" cx="22" cy="22" r={ringRadius} />
                <circle
                  className={`tco-ring__fill${
                    callover.allItemsChecked ? " tco-ring__fill--complete" : ""
                  }`}
                  cx="22"
                  cy="22"
                  r={ringRadius}
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                />
              </svg>
              <div className="tco-progress-pill__copy">
                <strong>
                  {callover.totalCount === 0
                    ? "Clear"
                    : `${callover.checkedCount}/${callover.totalCount}`}
                </strong>
                <span>
                  {calloverLocked
                    ? "Verified & locked"
                    : callover.totalCount === 0
                      ? "No slips today"
                      : `${callover.progressPct}% verified`}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Integrated Filter Control Bar (Review Mode) */}
        {!isPersonalTillMode ? (
          <div className="tco-controls" role="region" aria-label="Call-over filters">
            {branches.length > 1 ? (
              <label className="tco-control-field">
                <span>Branch</span>
                <select
                  value={statementBranchId}
                  onChange={(e) => {
                    setStatementBranchId(e.target.value);
                    setStaffFilter("all");
                  }}
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="tco-control-field">
              <span>Business date</span>
              <div className="tco-date-wrap">
                <input
                  type="date"
                  value={statementDate}
                  onChange={(e) => {
                    setStatementDate(e.target.value);
                    setStaffFilter("all");
                  }}
                />
                {!isViewingToday ? (
                  <button
                    type="button"
                    className="tco-today-btn"
                    onClick={() => {
                      setStatementDate(todayIso());
                      setStaffFilter("all");
                    }}
                  >
                    Today
                  </button>
                ) : null}
              </div>
            </label>

            <label className="tco-control-field">
              <span>Teller / staff</span>
              <select value={staffFilter} onChange={(e) => setStaffFilter(e.target.value)}>
                <option value="all">
                  All branch counter staff ({callover.totalCount} item
                  {callover.totalCount === 1 ? "" : "s"})
                </option>
                {staffOptions.map((s) => (
                  <option key={s.userId} value={s.userId}>
                    {s.name} ({s.count})
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}

        {/* Visual EOD Stepper */}
        <ol className="tco-stepper" aria-label="End-of-day workflow steps">
          <li
            className={`tco-step ${
              step1Done && callover.totalCount > 0
                ? "tco-step--done"
                : "tco-step--active"
            }`}
          >
            <span className="tco-step__num" aria-hidden="true">
              {step1Done && callover.totalCount > 0 ? "✓" : "1"}
            </span>
            <div className="tco-step__body">
              <strong>Slip &amp; voucher call-over</strong>
              <span>
                {callover.totalCount === 0
                  ? "No counter entries to tick"
                  : `${callover.checkedCount} of ${callover.totalCount} verified`}
              </span>
            </div>
          </li>

          <li
            className={`tco-step ${
              isPersonalTillMode
                ? step2Done
                  ? "tco-step--done"
                  : callover.allItemsChecked
                    ? "tco-step--active"
                    : ""
                : ""
            }`}
          >
            <span className="tco-step__num" aria-hidden="true">
              {step2Done ? "✓" : "2"}
            </span>
            <div className="tco-step__body">
              {isPersonalTillMode ? (
                <>
                  <strong>Drawer count &amp; close</strong>
                  <span>
                    {step2Done
                      ? "Drawer counted & submitted"
                      : tillOpen
                        ? `Expected ${formatMoney(expectedCash)}`
                        : "Open till required"}
                  </span>
                </>
              ) : (
                <>
                  <strong>
                    <Link to="/app/susu/till-float" className="tco-step__link">
                      Till float settlement →
                    </Link>
                  </strong>
                  <span>Close &amp; approve cashier tills</span>
                </>
              )}
            </div>
          </li>

          <li className={`tco-step ${step3Done ? "tco-step--done" : ""}`}>
            <span className="tco-step__num" aria-hidden="true">
              {step3Done ? "✓" : "3"}
            </span>
            <div className="tco-step__body">
              <strong>
                <Link to="/app/susu/closing-balances" className="tco-step__link">
                  Branch vault close →
                </Link>
              </strong>
              <span>
                {step3Done
                  ? "Settled back to branch vault"
                  : "Save end-of-day vault cash count"}
              </span>
            </div>
          </li>
        </ol>
      </header>

      {/* Prior Unclosed Till Alert Banner */}
      {isPriorUnclosedTill && activePersonalSession ? (
        <section className="tco-alert-banner" role="alert">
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
          <div className="tco-alert-banner__copy">
            <strong>Unclosed till from {activePersonalSession.businessDate}</strong>
            <p>
              Complete your call-over for <strong>{activePersonalSession.businessDate}</strong> below
              and close that till before opening today&apos;s till.
            </p>
          </div>
        </section>
      ) : null}

      {/* KPI Summary Strip */}
      {isPersonalTillMode ? (
        <section
          className="tco-kpi-grid tco-kpi-grid--five"
          aria-label="Teller drawer summary"
        >
          <article className="card tco-kpi">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Opening + extra float</span>
              <span className="tco-kpi__icon tco-kpi__icon--neutral" aria-hidden="true">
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
            <p className="tco-kpi__value">{formatMoney(initialCash + extraCash)}</p>
            <p className="tco-kpi__meta">
              Initial {formatMoney(initialCash)} · Extra {formatMoney(extraCash)}
            </p>
          </article>

          <article className="card tco-kpi tco-kpi--in">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Deposits</span>
              <span className="tco-kpi__icon tco-kpi__icon--in" aria-hidden="true">
                <svg viewBox="0 0 20 20" fill="none">
                  <path
                    d="M14.5 5.5 5.5 14.5M5.5 8.5v6h6"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </div>
            <p className="tco-kpi__value tco-val--in">+ {formatMoney(callover.depositTotal)}</p>
            <div className="tco-kpi__bar-row">
              <span className="tco-kpi__meta">
                {callover.checkedDepositsCount}/{callover.deposits.length} checked
              </span>
              <div className="tco-mini-bar" aria-hidden="true">
                <span
                  className="tco-mini-bar__fill tco-mini-bar__fill--in"
                  style={{ width: `${callover.depositPct}%` }}
                />
              </div>
            </div>
          </article>

          <article className="card tco-kpi tco-kpi--out">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Withdrawals</span>
              <span className="tco-kpi__icon tco-kpi__icon--out" aria-hidden="true">
                <svg viewBox="0 0 20 20" fill="none">
                  <path
                    d="M5.5 14.5 14.5 5.5M8.5 5.5h6v6"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </div>
            <p className="tco-kpi__value tco-val--out">− {formatMoney(callover.withdrawalTotal)}</p>
            <div className="tco-kpi__bar-row">
              <span className="tco-kpi__meta">
                {callover.checkedWithdrawalsCount}/{callover.withdrawals.length} checked
              </span>
              <div className="tco-mini-bar" aria-hidden="true">
                <span
                  className="tco-mini-bar__fill tco-mini-bar__fill--out"
                  style={{ width: `${callover.withdrawalPct}%` }}
                />
              </div>
            </div>
          </article>

          <article className="card tco-kpi">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Till expenses</span>
              <span className="tco-kpi__icon tco-kpi__icon--neutral" aria-hidden="true">
                <svg viewBox="0 0 20 20" fill="none">
                  <path
                    d="M5 3.5h10v13l-2.5-1.5L10 16.5 7.5 15 5 16.5v-13ZM7.5 7.5h5M7.5 10.5h3.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </div>
            <p className="tco-kpi__value">− {formatMoney(totalExpenses)}</p>
            <p className="tco-kpi__meta">Approved drawer expenses</p>
          </article>

          <article className="card tco-kpi tco-kpi--highlight">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Expected drawer cash</span>
              <span className="tco-kpi__icon tco-kpi__icon--primary" aria-hidden="true">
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
            <p className="tco-kpi__value">{formatMoney(expectedCash)}</p>
            <p className="tco-kpi__meta">
              Status:{" "}
              <strong>
                {isPriorUnclosedTill
                  ? `Open (${activePersonalSession!.businessDate})`
                  : floatSummary?.statusLabel ?? activePersonalSession?.status}
              </strong>
            </p>
          </article>
        </section>
      ) : (
        <section
          className="tco-kpi-grid tco-kpi-grid--three"
          aria-label="Counter call-over summary"
        >
          <article className="card tco-kpi tco-kpi--in">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Counter deposits</span>
              <span className="tco-kpi__icon tco-kpi__icon--in" aria-hidden="true">
                <svg viewBox="0 0 20 20" fill="none">
                  <path
                    d="M14.5 5.5 5.5 14.5M5.5 8.5v6h6"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </div>
            <p className="tco-kpi__value tco-val--in">+ {formatMoney(callover.depositTotal)}</p>
            <div className="tco-kpi__bar-row">
              <span className="tco-kpi__meta">
                {callover.checkedDepositsCount}/{callover.deposits.length} slip
                {callover.deposits.length === 1 ? "" : "s"} checked
              </span>
              <div className="tco-mini-bar" aria-hidden="true">
                <span
                  className="tco-mini-bar__fill tco-mini-bar__fill--in"
                  style={{ width: `${callover.depositPct}%` }}
                />
              </div>
            </div>
          </article>

          <article className="card tco-kpi tco-kpi--out">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Counter withdrawals</span>
              <span className="tco-kpi__icon tco-kpi__icon--out" aria-hidden="true">
                <svg viewBox="0 0 20 20" fill="none">
                  <path
                    d="M5.5 14.5 14.5 5.5M8.5 5.5h6v6"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </div>
            <p className="tco-kpi__value tco-val--out">− {formatMoney(callover.withdrawalTotal)}</p>
            <div className="tco-kpi__bar-row">
              <span className="tco-kpi__meta">
                {callover.checkedWithdrawalsCount}/{callover.withdrawals.length} voucher
                {callover.withdrawals.length === 1 ? "" : "s"} checked
              </span>
              <div className="tco-mini-bar" aria-hidden="true">
                <span
                  className="tco-mini-bar__fill tco-mini-bar__fill--out"
                  style={{ width: `${callover.withdrawalPct}%` }}
                />
              </div>
            </div>
          </article>

          <article className="card tco-kpi tco-kpi--highlight">
            <div className="tco-kpi__top">
              <span className="tco-kpi__label">Net counter flow</span>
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
            <p className="tco-kpi__value">
              {callover.netFlow > 0 ? "+ " : callover.netFlow < 0 ? "− " : ""}
              {formatMoney(Math.abs(callover.netFlow))}
            </p>
            <div className="tco-kpi__bar-row">
              <span className="tco-kpi__meta">
                {callover.checkedCount}/{callover.totalCount} total items verified
              </span>
              <div className="tco-mini-bar" aria-hidden="true">
                <span
                  className="tco-mini-bar__fill tco-mini-bar__fill--primary"
                  style={{ width: `${callover.progressPct}%` }}
                />
              </div>
            </div>
          </article>
        </section>
      )}

      {/* Step 1: Slip & Voucher Verification Workspace */}
      <section className="card tco-board">
        <div className="tco-board__head">
          <div className="tco-board__title-wrap">
            <span className="tco-eyebrow">Step 1 · Slip &amp; voucher verification</span>
            <h2>Deposits &amp; withdrawals checklist</h2>
            <p className="muted">
              {calloverLocked
                ? "Call-over is completed and locked for this closed till session."
                : "Tick each customer deposit slip and withdrawal voucher below as you match physical records."}
            </p>
          </div>

          <div className="tco-board__actions">
            {callover.totalCount > 0 && !calloverLocked ? (
              <button
                type="button"
                className="button secondary tco-btn-sm"
                onClick={() =>
                  setTellerCalloverMany(
                    sessionKey,
                    callover.allIds,
                    callover.checkedCount < callover.totalCount
                  )
                }
              >
                {callover.allItemsChecked ? "Reset all checks" : "Check all items"}
              </button>
            ) : null}
            <span
              className={`tco-pill ${
                calloverLocked || callover.allItemsChecked ? "tco-pill--ok" : "tco-pill--pending"
              }`}
            >
              {calloverLocked
                ? callover.totalCount === 0
                  ? "Verified & locked"
                  : `Locked · ${callover.checkedCount}/${callover.totalCount}`
                : callover.totalCount === 0
                  ? "No entries today"
                  : callover.allItemsChecked
                    ? `All ${callover.totalCount} verified`
                    : `${callover.uncheckedCount} remaining`}
            </span>
          </div>
        </div>

        {/* Linear Progress Track */}
        <div className="tco-linear-progress" aria-hidden="true">
          <div
            className={`tco-linear-progress__bar${
              callover.allItemsChecked ? " tco-linear-progress__bar--done" : ""
            }`}
            style={{ width: `${callover.progressPct}%` }}
          />
        </div>

        {/* Search + Filter Segmented Control */}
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
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search customer name, account number, or teller…"
              aria-label="Filter transactions by customer, account, or teller"
            />
            {search.trim() ? (
              <button
                type="button"
                className="teller-callover-search__clear"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                title="Clear search"
              >
                ×
              </button>
            ) : null}
          </div>

          <div className="tco-filter-chips" role="tablist" aria-label="Filter by verification status">
            <button
              type="button"
              role="tab"
              aria-selected={checkFilter === "all"}
              className={`tco-chip${checkFilter === "all" ? " tco-chip--active" : ""}`}
              onClick={() => setCheckFilter("all")}
            >
              All <span>{callover.totalCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={checkFilter === "unchecked"}
              className={`tco-chip${checkFilter === "unchecked" ? " tco-chip--active" : ""}`}
              onClick={() => setCheckFilter("unchecked")}
            >
              Unchecked <span>{callover.uncheckedCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={checkFilter === "checked"}
              className={`tco-chip${checkFilter === "checked" ? " tco-chip--active" : ""}`}
              onClick={() => setCheckFilter("checked")}
            >
              Checked <span>{callover.checkedCount}</span>
            </button>
          </div>

          {hasActiveFilters ? (
            <div className="tco-toolbar__matches">
              <span className="muted">
                {visibleMatchCount} match{visibleMatchCount === 1 ? "" : "es"}
              </span>
              <button
                type="button"
                className="tco-link-btn"
                onClick={() => {
                  setSearch("");
                  setCheckFilter("all");
                }}
              >
                Clear
              </button>
            </div>
          ) : null}
        </div>

        {/* Dual-Column Ledger */}
        {statementLoading && !activeStatement ? (
          <div className="tco-loading-state" role="status">
            <span className="tco-spinner" aria-hidden="true" />
            <span>Loading counter transactions…</span>
          </div>
        ) : (
          <div className="tco-ledger-grid">
            {/* Deposits Column */}
            <div className="tco-ledger-col tco-ledger-col--in">
              <div className="tco-ledger-col__head">
                <div className="tco-ledger-col__heading">
                  <span className="tco-col-badge tco-col-badge--in" aria-hidden="true">
                    <svg viewBox="0 0 20 20" fill="none">
                      <path
                        d="M14.5 5.5 5.5 14.5M5.5 8.5v6h6"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                  <div>
                    <h3>
                      Deposits
                      <span className="tco-count-badge">
                        {callover.checkedDepositsCount}/{callover.deposits.length}
                      </span>
                    </h3>
                    <span className="tco-ledger-col__total tco-val--in">
                      + {formatMoney(callover.depositTotal)}
                    </span>
                  </div>
                </div>
                {callover.deposits.length > 0 && !calloverLocked ? (
                  <button
                    type="button"
                    className="tco-ghost-btn"
                    onClick={() =>
                      setTellerCalloverMany(
                        sessionKey,
                        callover.depositIds,
                        callover.checkedDepositsCount < callover.deposits.length
                      )
                    }
                  >
                    {callover.checkedDepositsCount === callover.deposits.length
                      ? "Uncheck all"
                      : "Check all"}
                  </button>
                ) : null}
              </div>

              {callover.visibleDeposits.length === 0 ? (
                <div className="tco-empty">
                  <span className="tco-empty__icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none">
                      <rect
                        x="4"
                        y="5"
                        width="16"
                        height="14"
                        rx="2.5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                      />
                      <path
                        d="M8 10h8M8 14h5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                  <strong>
                    {callover.deposits.length === 0
                      ? "No deposits recorded"
                      : "No deposits match this filter"}
                  </strong>
                  <p className="muted">
                    {callover.deposits.length === 0
                      ? `No counter deposit slips posted for ${activeDate}.`
                      : "Try clearing the search query or switching status filter."}
                  </p>
                </div>
              ) : (
                <ul className="tco-list">
                  {callover.visibleDeposits.map((line) => {
                    const checked = callover.checkedIds.has(line.id);
                    return (
                      <li
                        key={line.id}
                        className={`tco-row${checked ? " tco-row--checked" : ""}`}
                      >
                        <label className="tco-row__label">
                          <span className="tco-checkbox-wrap">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={calloverLocked}
                              onChange={() => {
                                if (!calloverLocked) {
                                  toggleTellerCalloverTx(sessionKey, line.id);
                                }
                              }}
                            />
                            <span className="tco-checkbox-box" aria-hidden="true">
                              <svg viewBox="0 0 14 14" fill="none">
                                <path
                                  d="M2.8 7.3 5.7 10.2 11.2 4.2"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </span>
                          </span>
                          <span className="tco-avatar tco-avatar--in" aria-hidden="true">
                            {getInitials(line.customerName)}
                          </span>
                          <span className="tco-row__main">
                            <span className="tco-row__name">{line.customerName}</span>
                            <span className="tco-row__meta">
                              {line.customerAccountNumber ? (
                                <span className="tco-mono-tag">{line.customerAccountNumber}</span>
                              ) : null}
                              <span className="tco-type-tag tco-type-tag--in">
                                {line.type === "daily_susu" ? "Daily Susu" : "Deposit"}
                              </span>
                              <span>{formatTime(line.createdAt)}</span>
                              {!isPersonalTillMode ? <span>· {line.recordedByName}</span> : null}
                            </span>
                          </span>
                          <span className="tco-row__amount tco-val--in">
                            + {formatMoney(line.amount)}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Withdrawals Column */}
            <div className="tco-ledger-col tco-ledger-col--out">
              <div className="tco-ledger-col__head">
                <div className="tco-ledger-col__heading">
                  <span className="tco-col-badge tco-col-badge--out" aria-hidden="true">
                    <svg viewBox="0 0 20 20" fill="none">
                      <path
                        d="M5.5 14.5 14.5 5.5M8.5 5.5h6v6"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                  <div>
                    <h3>
                      Withdrawals
                      <span className="tco-count-badge">
                        {callover.checkedWithdrawalsCount}/{callover.withdrawals.length}
                      </span>
                    </h3>
                    <span className="tco-ledger-col__total tco-val--out">
                      − {formatMoney(callover.withdrawalTotal)}
                    </span>
                  </div>
                </div>
                {callover.withdrawals.length > 0 && !calloverLocked ? (
                  <button
                    type="button"
                    className="tco-ghost-btn"
                    onClick={() =>
                      setTellerCalloverMany(
                        sessionKey,
                        callover.withdrawalIds,
                        callover.checkedWithdrawalsCount < callover.withdrawals.length
                      )
                    }
                  >
                    {callover.checkedWithdrawalsCount === callover.withdrawals.length
                      ? "Uncheck all"
                      : "Check all"}
                  </button>
                ) : null}
              </div>

              {callover.visibleWithdrawals.length === 0 ? (
                <div className="tco-empty">
                  <span className="tco-empty__icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none">
                      <rect
                        x="4"
                        y="5"
                        width="16"
                        height="14"
                        rx="2.5"
                        stroke="currentColor"
                        strokeWidth="1.6"
                      />
                      <path
                        d="M8 12h8"
                        stroke="currentColor"
                        strokeWidth="1.6"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                  <strong>
                    {callover.withdrawals.length === 0
                      ? "No withdrawals recorded"
                      : "No withdrawals match this filter"}
                  </strong>
                  <p className="muted">
                    {callover.withdrawals.length === 0
                      ? `No counter withdrawals or cash payouts posted for ${activeDate}.`
                      : "Try clearing the search query or switching status filter."}
                  </p>
                </div>
              ) : (
                <ul className="tco-list">
                  {callover.visibleWithdrawals.map((line) => {
                    const checked = callover.checkedIds.has(line.id);
                    const isField = isFieldPayoutLine(line);
                    return (
                      <li
                        key={line.id}
                        className={`tco-row${checked ? " tco-row--checked" : ""}`}
                      >
                        <label className="tco-row__label">
                          <span className="tco-checkbox-wrap">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={calloverLocked}
                              onChange={() => {
                                if (!calloverLocked) {
                                  toggleTellerCalloverTx(sessionKey, line.id);
                                }
                              }}
                            />
                            <span className="tco-checkbox-box" aria-hidden="true">
                              <svg viewBox="0 0 14 14" fill="none">
                                <path
                                  d="M2.8 7.3 5.7 10.2 11.2 4.2"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </span>
                          </span>
                          <span className="tco-avatar tco-avatar--out" aria-hidden="true">
                            {getInitials(line.customerName)}
                          </span>
                          <span className="tco-row__main">
                            <span className="tco-row__name">{line.customerName}</span>
                            <span className="tco-row__meta">
                              {line.customerAccountNumber ? (
                                <span className="tco-mono-tag">{line.customerAccountNumber}</span>
                              ) : null}
                              <span className="tco-type-tag tco-type-tag--out">
                                {isField ? "Field payout" : "Walk-in"}
                              </span>
                              <span>{formatTime(line.createdAt)}</span>
                              {!isPersonalTillMode ? <span>· {line.recordedByName}</span> : null}
                            </span>
                          </span>
                          <span className="tco-row__amount tco-val--out">
                            − {formatMoney(line.amount)}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Step 2 / Status / Next Steps */}
      {needsFloat ? (
        tillOpen && activePersonalSession ? (
          <form className="card tco-close-card" onSubmit={(e) => void handleCloseTill(e)}>
            <div className="tco-board__head">
              <div className="tco-board__title-wrap">
                <span className="tco-eyebrow">Step 2 · Drawer count &amp; close</span>
                <h2>
                  {isPriorUnclosedTill
                    ? `Confirm call-over & close ${activePersonalSession.businessDate} till`
                    : "Confirm call-over & close till for today"}
                </h2>
                <p className="muted">
                  Count physical cash in your drawer and verify it against the expected balance
                  below.
                </p>
              </div>
              {closeVariancePreview ? (
                <span
                  className={`tco-pill ${
                    closeVariancePreview.type === "balanced"
                      ? "tco-pill--ok"
                      : closeVariancePreview.type === "overage"
                        ? "tco-pill--pending"
                        : "tco-pill--danger"
                  }`}
                >
                  {closeVariancePreview.type === "balanced"
                    ? "Balanced"
                    : closeVariancePreview.type === "overage"
                      ? `Overage + ${formatMoney(closeVariancePreview.amount)}`
                      : `Shortage − ${formatMoney(closeVariancePreview.amount)}`}
                </span>
              ) : null}
            </div>

            {/* Cash Equation Strip */}
            <div className="tco-equation" aria-label="Expected drawer cash calculation">
              <div className="tco-equation__item">
                <span>Float + extra</span>
                <strong>{formatMoney(initialCash + extraCash)}</strong>
              </div>
              <span className="tco-equation__op" aria-hidden="true">+</span>
              <div className="tco-equation__item">
                <span>Deposits</span>
                <strong className="tco-val--in">{formatMoney(callover.depositTotal)}</strong>
              </div>
              <span className="tco-equation__op" aria-hidden="true">−</span>
              <div className="tco-equation__item">
                <span>Withdrawals</span>
                <strong className="tco-val--out">{formatMoney(callover.withdrawalTotal)}</strong>
              </div>
              <span className="tco-equation__op" aria-hidden="true">−</span>
              <div className="tco-equation__item">
                <span>Expenses</span>
                <strong>{formatMoney(totalExpenses)}</strong>
              </div>
              <span className="tco-equation__op" aria-hidden="true">=</span>
              <div className="tco-equation__item tco-equation__item--result">
                <span>Expected drawer</span>
                <strong>{formatMoney(expectedCash)}</strong>
              </div>
            </div>

            {/* Attestation Checkbox */}
            <label
              className={`tco-attestation${
                !callover.allItemsChecked ? " tco-attestation--disabled" : ""
              }${callover.confirmed ? " tco-attestation--checked" : ""}`}
            >
              <input
                type="checkbox"
                checked={callover.confirmed}
                disabled={!callover.allItemsChecked}
                onChange={(e) => setTellerCalloverConfirmed(sessionKey, e.target.checked)}
              />
              <span>
                {callover.totalCount === 0
                  ? `I confirm I had no counter deposits or withdrawals for ${activeDate} and am ready to close my till.`
                  : callover.allItemsChecked
                    ? `I have called over and verified all ${callover.totalCount} deposit(s) and withdrawal(s) for ${activeDate} against my physical slips and vouchers.`
                    : `Check all ${callover.uncheckedCount} remaining item(s) in Step 1 above before confirming.`}
              </span>
            </label>

            <div className="tco-close-grid">
              <label className="field">
                <span className="tco-field-label-row">
                  <span>Actual cash counted</span>
                  <button
                    type="button"
                    className="tco-link-btn"
                    onClick={() => setActualClosing(formatAccountingInput(expectedCash))}
                  >
                    Fill expected ({formatMoney(expectedCash)})
                  </button>
                </span>
                <AccountingAmountInput
                  value={actualClosing}
                  onChange={setActualClosing}
                  allowEmpty
                  placeholder={formatAccountingInput(expectedCash)}
                />
              </label>

              <label className="field">
                <span>
                  {closeVariancePreview?.type === "overage"
                    ? "Overage note (required)"
                    : closeVariancePreview?.type === "shortage"
                      ? "Shortage note (required)"
                      : "Variance note (optional)"}
                </span>
                <input
                  value={varianceNote}
                  onChange={(e) => setVarianceNote(e.target.value)}
                  placeholder={
                    closeVariancePreview?.type === "overage"
                      ? "Explain why there is extra cash in drawer…"
                      : closeVariancePreview?.type === "shortage"
                        ? "Explain why cash in drawer is short…"
                        : "Optional closing remark"
                  }
                  required={
                    closeVariancePreview?.type === "overage" ||
                    closeVariancePreview?.type === "shortage"
                  }
                />
              </label>
            </div>

            {closeVariancePreview ? (
              <div
                className={`tco-variance-box tco-variance-box--${closeVariancePreview.type}`}
                role="status"
              >
                {closeVariancePreview.type === "balanced" ? (
                  <>
                    <strong>Difference: {formatMoney(0)}</strong> — Drawer matches expected cash. No
                    Overages/Shortages case will open.
                  </>
                ) : closeVariancePreview.type === "overage" ? (
                  <>
                    <strong>
                      Difference (Overage): + {formatMoney(closeVariancePreview.amount)}
                    </strong>{" "}
                    — Will be flagged automatically on Overages/Shortages (Branch till) when you
                    close.
                  </>
                ) : (
                  <>
                    <strong>
                      Difference (Shortage): − {formatMoney(closeVariancePreview.amount)}
                    </strong>{" "}
                    — Will be flagged automatically on Overages/Shortages (Branch till) when you
                    close.
                  </>
                )}
              </div>
            ) : null}

            <div className="tco-close-actions">
              <button
                type="submit"
                className="button"
                disabled={busy || !callover.readyToClose || !actualClosing.trim()}
                title={
                  !callover.readyToClose
                    ? "Complete and confirm Step 1 (Teller call-over) above before closing"
                    : undefined
                }
              >
                {busy
                  ? "Closing till…"
                  : isPriorUnclosedTill
                    ? `Close ${activePersonalSession.businessDate} till`
                    : "Close till for today"}
              </button>
            </div>
          </form>
        ) : activePersonalSession?.status === "closed" ? (
          <section className="card tco-status-panel tco-status-panel--info">
            <div className="tco-status-panel__head">
              <span className="tco-status-panel__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <path
                    d="M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v8.5a1.5 1.5 0 0 1-1.5 1.5H7a1.5 1.5 0 0 1-1.5-1.5V11Z"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <div>
                <span className="tco-eyebrow">Step 2 complete · Awaiting settlement</span>
                <h3>Till closed for {activePersonalSession.businessDate}</h3>
                <p className="muted">
                  Call-over verified ({callover.checkedCount}/{callover.totalCount} checked) and
                  permanently locked.
                </p>
              </div>
            </div>
            <div className="tco-status-metrics">
              <div>
                <span>Expected</span>
                <strong>
                  {formatMoney(activePersonalSession.expectedClosing ?? expectedCash)}
                </strong>
              </div>
              <div>
                <span>Counted</span>
                <strong>{formatMoney(activePersonalSession.actualClosing ?? 0)}</strong>
              </div>
              <div>
                <span>Variance</span>
                <strong>
                  {activePersonalSession.variance != null &&
                  Math.abs(activePersonalSession.variance) >= 0.005
                    ? `${activePersonalSession.variance > 0 ? "+" : "−"} ${formatMoney(Math.abs(activePersonalSession.variance))}`
                    : "Balanced"}
                </strong>
              </div>
            </div>
            {isAdminLike ? (
              <div className="tco-status-actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void handleSettleTill()}
                >
                  {busy ? "Settling…" : "Settle & approve balancing"}
                </button>
                <Link to="/app/susu/closing-balances" className="button secondary">
                  Open Closing balances (Vault close)
                </Link>
              </div>
            ) : (
              <p className="muted">Waiting for admin or coordinator settlement approval.</p>
            )}
          </section>
        ) : activePersonalSession?.status === "settled" ? (
          <section className="card tco-status-panel tco-status-panel--ok">
            <div className="tco-status-panel__head">
              <span className="tco-status-panel__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.7" />
                  <path
                    d="M8.2 12.2 10.9 14.9 16 9.4"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <div>
                <span className="tco-eyebrow">End-of-day settled</span>
                <h3>Till settled for {activePersonalSession.businessDate}</h3>
                <p className="muted">
                  Call-over verified ({callover.checkedCount}/{callover.totalCount} checked) and
                  locked. Your till closing for today has been approved and returned to vault.
                </p>
              </div>
            </div>
            {isAdminLike ? (
              <div className="tco-status-actions">
                <Link to="/app/susu/closing-balances" className="button">
                  Proceed to Closing balances (Vault close)
                </Link>
              </div>
            ) : null}
          </section>
        ) : (
          <section className="card tco-status-panel">
            <div className="tco-status-panel__head">
              <span className="tco-status-panel__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <rect
                    x="3.5"
                    y="6"
                    width="17"
                    height="12"
                    rx="2.5"
                    stroke="currentColor"
                    strokeWidth="1.7"
                  />
                  <path
                    d="M3.5 10h17"
                    stroke="currentColor"
                    strokeWidth="1.7"
                  />
                </svg>
              </span>
              <div>
                <span className="tco-eyebrow">Till inactive</span>
                <h3>No open till for today</h3>
                <p className="muted">
                  Request or open your daily branch float on{" "}
                  <Link to="/app/susu/collections">Susu → Branch counter</Link> before posting
                  counter transactions or closing a till.
                </p>
              </div>
            </div>
          </section>
        )
      ) : (
        <section className="card tco-next-steps">
          <div className="tco-next-steps__head">
            <div>
              <span className="tco-eyebrow">Review mode · Next steps</span>
              <h3>Complete branch end-of-day closing</h3>
              <p className="muted">
                {callover.allItemsChecked
                  ? `All ${callover.totalCount} counter item(s) checked for ${activeDate}.`
                  : `${callover.checkedCount} of ${callover.totalCount} counter item(s) checked for ${activeDate}.`}{" "}
                Proceed to settle open cashier tills and record the branch vault count.
              </p>
            </div>
          </div>

          <div className="tco-action-cards">
            <Link to="/app/susu/till-float" className="tco-action-card tco-action-card--primary">
              <span className="tco-action-card__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <rect
                    x="3.5"
                    y="5.5"
                    width="17"
                    height="13"
                    rx="2.5"
                    stroke="currentColor"
                    strokeWidth="1.7"
                  />
                  <circle cx="12" cy="12" r="2.75" stroke="currentColor" strokeWidth="1.7" />
                </svg>
              </span>
              <div className="tco-action-card__body">
                <strong>Till float management</strong>
                <span>Review, close, and settle open teller tills</span>
              </div>
              <span className="tco-action-card__arrow" aria-hidden="true">→</span>
            </Link>

            <Link to="/app/susu/closing-balances" className="tco-action-card">
              <span className="tco-action-card__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <path
                    d="M4 19h16M5.5 19V8.5L12 4.5l6.5 4V19M9.5 12.5h5M9.5 15.5h5"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <div className="tco-action-card__body">
                <strong>Closing balances (Vault close)</strong>
                <span>Record branch vault physical cash &amp; lock the business day</span>
              </div>
              <span className="tco-action-card__arrow" aria-hidden="true">→</span>
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
