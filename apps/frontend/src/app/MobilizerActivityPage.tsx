import { useEffect, useMemo, useState } from "react";
import type {
  MobilizerActivityEvent,
  MobilizerActivityEventType,
  MobilizerActivityPeriod,
  MobilizerPerformanceRow
} from "@bms/shared";
import type { AppRole } from "./api";
import { useToast } from "../components/Toast";
import { useBranchesStore } from "./stores/branchesStore";
import { useMobilizerActivityStore } from "./stores/mobilizerActivityStore";

type Props = {
  role: AppRole;
  scopeType?: "head_office" | "branch";
  /** When true, omits the full page H2 header (used inside FieldAgentsPage tab). */
  embedded?: boolean;
};

type ActivityFilterGroup =
  | "all"
  | "collections"
  | "accounts"
  | "withdrawals"
  | "batches"
  | "requests"
  | "risk"
  | "attendance"
  | "system";

function formatGhs(value: number): string {
  return `GHS ${value.toLocaleString("en-GH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatTimeLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatDateTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

function shiftAnchorDate(
  isoDate: string,
  period: MobilizerActivityPeriod,
  direction: -1 | 1
): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  if (period === "day") {
    d.setUTCDate(d.getUTCDate() + direction);
  } else if (period === "week") {
    d.setUTCDate(d.getUTCDate() + direction * 7);
  } else if (period === "month") {
    d.setUTCMonth(d.getUTCMonth() + direction);
  } else if (period === "year") {
    d.setUTCFullYear(d.getUTCFullYear() + direction);
  }
  return d.toISOString().slice(0, 10);
}

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function eventMatchesGroup(type: MobilizerActivityEventType, group: ActivityFilterGroup): boolean {
  if (group === "all") return true;
  if (group === "collections") return type === "collection";
  if (group === "accounts") return type === "account_created";
  if (group === "withdrawals") return type === "created_account_withdrawal";
  if (group === "batches") return type === "batch_submitted" || type === "batch_posted";
  if (group === "requests") {
    return (
      type === "balance_request" ||
      type === "withdrawal_request" ||
      type === "withdrawal_delivered"
    );
  }
  if (group === "risk") return type === "cash_variance" || type === "field_audit";
  if (group === "attendance") return type === "attendance";
  if (group === "system") return type === "system_action";
  return true;
}

const EVENT_META: Record<
  MobilizerActivityEventType,
  { label: string; tone: "success" | "primary" | "danger" | "warning" | "purple" | "muted" }
> = {
  collection: { label: "Collection", tone: "success" },
  batch_submitted: { label: "Batch submitted", tone: "primary" },
  batch_posted: { label: "Batch posted", tone: "success" },
  account_created: { label: "New account", tone: "purple" },
  created_account_withdrawal: { label: "Created acct withdrawal", tone: "danger" },
  balance_request: { label: "Balance request", tone: "muted" },
  withdrawal_request: { label: "Withdrawal request", tone: "warning" },
  withdrawal_delivered: { label: "Cash delivered", tone: "primary" },
  cash_variance: { label: "Cash variance", tone: "danger" },
  field_audit: { label: "Field audit", tone: "warning" },
  attendance: { label: "Attendance", tone: "muted" },
  system_action: { label: "System action", tone: "muted" }
};

function csvCell(val: unknown): string {
  const str = String(val ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function exportReportToCsv(
  periodLabel: string,
  mobilizers: MobilizerPerformanceRow[],
  activities: MobilizerActivityEvent[]
): void {
  const lines: string[] = [];
  lines.push(`Field Agent Activity & Performance Report,${csvCell(periodLabel)}`);
  lines.push("");
  lines.push("PERFORMANCE SCORECARD");
  lines.push(
    [
      "Agent",
      "Branch",
      "Total Collected (GHS)",
      "Collections",
      "Active Days",
      "First Collection",
      "Last Collection",
      "Unique Customers",
      "Assigned Active",
      "Coverage %",
      "New Accounts",
      "Active Accounts",
      "Pending Accounts",
      "Rejected Accounts",
      "Approval Rate %",
      "Initial Deposits (GHS)",
      "Withdrawals on Created Accts (GHS)",
      "Withdrawal Count",
      "Net Mobilization (GHS)",
      "Variances",
      "Variance Total (GHS)",
      "Field Audits",
      "Rapid-Burst Flag",
      "Total Events"
    ].join(",")
  );
  for (const m of mobilizers) {
    lines.push(
      [
        m.agentName,
        m.branchName ?? "—",
        m.totalCollected.toFixed(2),
        m.collectionCount,
        m.activeDays,
        m.firstCollectionTime ?? "—",
        m.lastCollectionTime ?? "—",
        m.uniqueCustomersCollected,
        m.assignedActiveCustomers,
        `${m.collectionCoveragePct}%`,
        m.newAccountsCreated,
        m.newAccountsActive,
        m.newAccountsPending,
        m.newAccountsRejected,
        `${m.approvalRatePct}%`,
        m.newAccountsInitialDeposits.toFixed(2),
        m.withdrawalsOnCreatedAccountsTotal.toFixed(2),
        m.withdrawalsOnCreatedAccountsCount,
        m.netMobilization.toFixed(2),
        m.varianceCount,
        m.varianceTotal.toFixed(2),
        m.fieldAuditsCount,
        m.rapidBurstFlag ? `Yes (${m.rapidBurstDays}d)` : "No",
        m.totalEventsCount
      ]
        .map(csvCell)
        .join(",")
    );
  }

  lines.push("");
  lines.push("ACTIVITY TIMELINE");
  lines.push(
    [
      "Timestamp",
      "Business Date",
      "Agent",
      "Branch",
      "Category",
      "Activity",
      "Customer",
      "Account Number",
      "Amount (GHS)",
      "Status",
      "Details"
    ].join(",")
  );
  for (const ev of activities) {
    lines.push(
      [
        ev.occurredAt,
        ev.businessDate,
        ev.agentName,
        ev.branchName ?? "—",
        EVENT_META[ev.type]?.label ?? ev.type,
        ev.title,
        ev.customerName ?? "",
        ev.accountNumber ?? "",
        ev.amount != null ? ev.amount.toFixed(2) : "",
        ev.status ?? "",
        ev.subtitle ?? ""
      ]
        .map(csvCell)
        .join(",")
    );
  }

  const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mobilizer-activity-${todayIso()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function MobilizerActivityPage({ role, scopeType, embedded = false }: Props) {
  const { showToast } = useToast();
  const period = useMobilizerActivityStore((s) => s.period);
  const anchorDate = useMobilizerActivityStore((s) => s.anchorDate);
  const customFrom = useMobilizerActivityStore((s) => s.customFrom);
  const customTo = useMobilizerActivityStore((s) => s.customTo);
  const branchId = useMobilizerActivityStore((s) => s.branchId);
  const agentId = useMobilizerActivityStore((s) => s.agentId);
  const report = useMobilizerActivityStore((s) => s.report);
  const loading = useMobilizerActivityStore((s) => s.loading);
  const error = useMobilizerActivityStore((s) => s.error);
  const lastFetchedAt = useMobilizerActivityStore((s) => s.lastFetchedAt);
  const hydrate = useMobilizerActivityStore((s) => s.hydrate);
  const refresh = useMobilizerActivityStore((s) => s.refresh);
  const setFilters = useMobilizerActivityStore((s) => s.setFilters);
  const startLiveSync = useMobilizerActivityStore((s) => s.startLiveSync);
  const stopLiveSync = useMobilizerActivityStore((s) => s.stopLiveSync);

  const branches = useBranchesStore((s) => s.branches);
  const hydrateBranches = useBranchesStore((s) => s.hydrate);

  const [activityGroup, setActivityGroup] = useState<ActivityFilterGroup>("all");
  const [searchText, setSearchText] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(80);

  useEffect(() => {
    hydrate();
    hydrateBranches();
    startLiveSync();
    return () => {
      stopLiveSync();
    };
  }, [hydrate, hydrateBranches, startLiveSync, stopLiveSync]);

  useEffect(() => {
    setVisibleLimit(80);
  }, [period, anchorDate, customFrom, customTo, branchId, agentId, activityGroup, searchText]);

  const canPickBranch =
    scopeType !== "branch" &&
    (role === "admin" || role === "auditor" || role === "accountant" || role === "coordinator");

  const hourlyWindow = useMemo(() => {
    const raw = report?.hourlyDistribution ?? [];
    if (raw.length === 0) return [];
    return raw.filter((b) => (b.hour >= 6 && b.hour <= 20) || b.count > 0);
  }, [report]);

  const peakHourBucket = useMemo(() => {
    let best: { hour: number; count: number; amount: number } | null = null;
    for (const b of hourlyWindow) {
      if (b.count > 0 && (!best || b.amount > best.amount)) {
        best = b;
      }
    }
    return best;
  }, [hourlyWindow]);

  const maxHourlyAmount = useMemo(
    () => Math.max(1, ...hourlyWindow.map((b) => b.amount)),
    [hourlyWindow]
  );

  const maxDailyCollected = useMemo(
    () =>
      Math.max(
        1,
        ...(report?.dailyTrend ?? []).map((d) => Math.max(d.collected, d.withdrawals))
      ),
    [report]
  );

  const groupCounts = useMemo(() => {
    const events = report?.activities ?? [];
    const counts: Record<ActivityFilterGroup, number> = {
      all: events.length,
      collections: 0,
      accounts: 0,
      withdrawals: 0,
      batches: 0,
      requests: 0,
      risk: 0,
      attendance: 0,
      system: 0
    };
    for (const ev of events) {
      if (eventMatchesGroup(ev.type, "collections")) counts.collections += 1;
      if (eventMatchesGroup(ev.type, "accounts")) counts.accounts += 1;
      if (eventMatchesGroup(ev.type, "withdrawals")) counts.withdrawals += 1;
      if (eventMatchesGroup(ev.type, "batches")) counts.batches += 1;
      if (eventMatchesGroup(ev.type, "requests")) counts.requests += 1;
      if (eventMatchesGroup(ev.type, "risk")) counts.risk += 1;
      if (eventMatchesGroup(ev.type, "attendance")) counts.attendance += 1;
      if (eventMatchesGroup(ev.type, "system")) counts.system += 1;
    }
    return counts;
  }, [report]);

  const filteredActivities = useMemo(() => {
    const events = report?.activities ?? [];
    const q = searchText.trim().toLowerCase();
    return events.filter((ev) => {
      if (!eventMatchesGroup(ev.type, activityGroup)) return false;
      if (!q) return true;
      return (
        ev.agentName.toLowerCase().includes(q) ||
        ev.title.toLowerCase().includes(q) ||
        (ev.subtitle ?? "").toLowerCase().includes(q) ||
        (ev.customerName ?? "").toLowerCase().includes(q) ||
        (ev.accountNumber ?? "").toLowerCase().includes(q) ||
        (ev.status ?? "").toLowerCase().includes(q)
      );
    });
  }, [report, activityGroup, searchText]);

  const selectedMobilizer = useMemo(
    () => (agentId ? report?.mobilizers.find((m) => m.agentId === agentId) ?? null : null),
    [report, agentId]
  );

  const kpis = report?.kpis;
  const initialLoading = loading && !report;
  const updatedLabel = lastFetchedAt
    ? `Updated ${new Date(lastFetchedAt).toLocaleTimeString()}`
    : "Loading activity…";

  const periodTabs: Array<{ id: MobilizerActivityPeriod; label: string }> = [
    { id: "day", label: "Day" },
    { id: "week", label: "Week" },
    { id: "month", label: "Month" },
    { id: "year", label: "Year" },
    { id: "custom", label: "Custom" }
  ];

  const activityFilterPills: Array<{ id: ActivityFilterGroup; label: string }> = [
    { id: "all", label: "All activities" },
    { id: "collections", label: "Collections" },
    { id: "accounts", label: "New accounts" },
    { id: "withdrawals", label: "Withdrawals" },
    { id: "batches", label: "Batches" },
    { id: "requests", label: "Requests" },
    { id: "risk", label: "Variances & Audits" },
    { id: "attendance", label: "Attendance" },
    { id: "system", label: "System" }
  ];

  const hasRiskAlerts =
    (kpis?.varianceCount ?? 0) + (kpis?.rapidBurstMobilizers ?? 0) > 0;

  return (
    <div className={`mob-act-page${embedded ? " is-embedded" : ""}`}>
      {embedded ? (
        <div className="mob-act-embedded-bar">
          <div className="field-audit-eyebrow">
            <span className="mob-act-live-pill">
              <span className="mob-act-live-dot" aria-hidden="true" />
              Live sync
            </span>
            <span className="mobilizer-audit-cadence">
              {report?.period.label ?? anchorDate}
            </span>
            <span className="muted">{updatedLabel}</span>
          </div>
          <div className="agents-page__header-actions">
            <button
              type="button"
              className="button secondary"
              disabled={loading}
              onClick={() => {
                void refresh().then(() => showToast("Agent activity refreshed", "success"));
              }}
            >
              {loading ? "Refreshing…" : "↻ Refresh activity"}
            </button>
            <button
              type="button"
              className="button"
              disabled={
                !report || (report.mobilizers.length === 0 && report.activities.length === 0)
              }
              onClick={() => {
                if (!report) return;
                exportReportToCsv(report.period.label, report.mobilizers, filteredActivities);
                showToast("Agent activity CSV downloaded", "success");
              }}
            >
              ↓ Export CSV
            </button>
          </div>
        </div>
      ) : (
        <header className="agents-page__header mob-act-header">
          <div>
            <div className="field-audit-eyebrow">
              <span className="mob-act-live-pill">
                <span className="mob-act-live-dot" aria-hidden="true" />
                Live sync
              </span>
              <span className="mobilizer-audit-cadence">
                {report?.period.label ?? anchorDate}
              </span>
              <span className="muted">{updatedLabel}</span>
            </div>
            <h2>Field agent activity &amp; performance</h2>
            <p className="muted">
              Monitor exact collection times, new accounts opened, withdrawals on agent-created
              accounts, net mobilization, and every system action across days, weeks, months, or
              years.
            </p>
          </div>

          <div className="agents-page__header-actions">
            <button
              type="button"
              className="button secondary"
              disabled={loading}
              onClick={() => {
                void refresh().then(() => showToast("Agent activity refreshed", "success"));
              }}
            >
              {loading ? "Refreshing…" : "↻ Refresh data"}
            </button>
            <button
              type="button"
              className="button"
              disabled={
                !report || (report.mobilizers.length === 0 && report.activities.length === 0)
              }
              onClick={() => {
                if (!report) return;
                exportReportToCsv(report.period.label, report.mobilizers, filteredActivities);
                showToast("Agent activity CSV downloaded", "success");
              }}
            >
              ↓ Export CSV
            </button>
          </div>
        </header>
      )}

      {/* Command & Filter Bar */}
      <section className="card mob-act-toolbar-card" aria-label="Activity filters">
        <div className="mob-act-toolbar">
          <div className="mob-act-period-tabs" role="tablist" aria-label="Time period">
            {periodTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={period === tab.id}
                className={`mob-act-period-tab${period === tab.id ? " is-active" : ""}`}
                onClick={() => setFilters({ period: tab.id })}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {period !== "custom" ? (
            <div className="mob-act-date-nav">
              <button
                type="button"
                className="mob-act-icon-btn"
                title={`Previous ${period}`}
                aria-label={`Previous ${period}`}
                onClick={() =>
                  setFilters({ anchorDate: shiftAnchorDate(anchorDate, period, -1) })
                }
              >
                ‹
              </button>
              <input
                type="date"
                className="mob-act-input"
                aria-label="Reference date"
                value={anchorDate}
                onChange={(e) => {
                  if (e.target.value) setFilters({ anchorDate: e.target.value });
                }}
              />
              <button
                type="button"
                className="mob-act-icon-btn"
                title={`Next ${period}`}
                aria-label={`Next ${period}`}
                onClick={() =>
                  setFilters({ anchorDate: shiftAnchorDate(anchorDate, period, 1) })
                }
              >
                ›
              </button>
              <button
                type="button"
                className="mob-act-today-btn"
                onClick={() => setFilters({ anchorDate: todayIso() })}
              >
                Today
              </button>
            </div>
          ) : (
            <div className="mob-act-date-nav">
              <label className="mob-act-inline-label">
                <span>From</span>
                <input
                  type="date"
                  className="mob-act-input"
                  value={customFrom}
                  onChange={(e) => {
                    if (e.target.value) setFilters({ customFrom: e.target.value });
                  }}
                />
              </label>
              <label className="mob-act-inline-label">
                <span>To</span>
                <input
                  type="date"
                  className="mob-act-input"
                  value={customTo}
                  onChange={(e) => {
                    if (e.target.value) setFilters({ customTo: e.target.value });
                  }}
                />
              </label>
            </div>
          )}

          <div className="mob-act-selects">
            {canPickBranch && branches.length > 1 && (
              <select
                className="mob-act-select"
                aria-label="Filter by branch"
                value={branchId}
                onChange={(e) => setFilters({ branchId: e.target.value, agentId: "" })}
              >
                <option value="">All branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}

            <select
              className="mob-act-select"
              aria-label="Filter by agent"
              value={agentId}
              onChange={(e) => setFilters({ agentId: e.target.value })}
            >
              <option value="">
                All agents ({report?.mobilizers.length ?? 0})
              </option>
              {(report?.mobilizers ?? []).map((m) => (
                <option key={m.agentId} value={m.agentId}>
                  {m.agentName}
                  {m.branchName ? ` — ${m.branchName}` : ""}
                </option>
              ))}
            </select>
          </div>
        </div>

        {(selectedMobilizer || (report && report.period.from !== report.period.to)) && (
          <div className="mob-act-context-bar">
            <span className="muted">
              Range: <strong>{report?.period.label ?? anchorDate}</strong>
              {report && report.period.from !== report.period.to
                ? ` (${report.period.from} → ${report.period.to})`
                : ""}
            </span>
            {selectedMobilizer && (
              <span className="mob-act-focus-chip">
                <span className="mob-act-avatar mob-act-avatar--xs">
                  {getInitials(selectedMobilizer.agentName)}
                </span>
                Focused on <strong>{selectedMobilizer.agentName}</strong>
                <button
                  type="button"
                  className="mob-act-clear-chip"
                  onClick={() => setFilters({ agentId: "" })}
                >
                  Clear filter ✕
                </button>
              </span>
            )}
          </div>
        )}
      </section>

      {error ? (
        <p className="customers-card-error" role="alert">
          {error}
        </p>
      ) : null}

      {/* App-Native Executive KPI Grid */}
      <section className="kpi-grid mob-act-kpi-grid" aria-label="Field agent performance summary">
        <article className="kpi-card kpi-card--primary">
          <div className="kpi-card-head">
            <span className="kpi-label">Total collected</span>
            <span className="kpi-icon" aria-hidden="true">₵</span>
          </div>
          <p className="kpi-value">
            {initialLoading ? "…" : formatGhs(kpis?.totalCollected ?? 0)}
          </p>
          <p className="kpi-meta muted">
            {kpis?.collectionCount ?? 0} collections · {kpis?.activeMobilizers ?? 0}/
            {kpis?.totalMobilizers ?? 0} active agents
          </p>
        </article>

        <article className="kpi-card kpi-card--purple">
          <div className="kpi-card-head">
            <span className="kpi-label">New accounts created</span>
            <span className="kpi-icon" aria-hidden="true">✚</span>
          </div>
          <p className="kpi-value">{initialLoading ? "…" : kpis?.newAccountsCreated ?? 0}</p>
          <p className="kpi-meta muted">
            {kpis?.newAccountsActive ?? 0} active · {kpis?.newAccountsPending ?? 0} pending ·{" "}
            {kpis?.newAccountsRejected ?? 0} rejected
          </p>
        </article>

        <article className="kpi-card mob-act-kpi--danger">
          <div className="kpi-card-head">
            <span className="kpi-label">Withdrawals (created accts)</span>
            <span className="kpi-icon" aria-hidden="true">↓</span>
          </div>
          <p className="kpi-value mob-act-tone-danger">
            {initialLoading ? "…" : formatGhs(kpis?.withdrawalsOnCreatedAccountsTotal ?? 0)}
          </p>
          <p className="kpi-meta muted">
            {kpis?.withdrawalsOnCreatedAccountsCount ?? 0} withdrawal
            {(kpis?.withdrawalsOnCreatedAccountsCount ?? 0) === 1 ? "" : "s"} on accounts they opened
          </p>
        </article>

        <article
          className={`kpi-card ${
            (kpis?.netMobilization ?? 0) >= 0 ? "kpi-card--success" : "mob-act-kpi--danger"
          }`}
        >
          <div className="kpi-card-head">
            <span className="kpi-label">Net mobilization</span>
            <span className="kpi-icon" aria-hidden="true">▲</span>
          </div>
          <p
            className={`kpi-value ${
              (kpis?.netMobilization ?? 0) >= 0 ? "mob-act-tone-success" : "mob-act-tone-danger"
            }`}
          >
            {initialLoading ? "…" : formatGhs(kpis?.netMobilization ?? 0)}
          </p>
          <p className="kpi-meta muted">
            Collected + initial deposits − withdrawals
          </p>
        </article>

        <article className="kpi-card mob-act-kpi--teal">
          <div className="kpi-card-head">
            <span className="kpi-label">Field collection hours</span>
            <span className="kpi-icon" aria-hidden="true">◷</span>
          </div>
          <p className="kpi-value">
            {initialLoading
              ? "…"
              : kpis?.earliestCollectionTime && kpis?.latestCollectionTime
                ? `${kpis.earliestCollectionTime} – ${kpis.latestCollectionTime}`
                : "No collections"}
          </p>
          <p className="kpi-meta muted">
            {peakHourBucket
              ? `Peak hour ${String(peakHourBucket.hour).padStart(2, "0")}:00 (${peakHourBucket.count} tx)`
              : "Earliest to latest recorded time"}
          </p>
        </article>

        <article className={`kpi-card ${hasRiskAlerts ? "kpi-card--warning" : "kpi-card--success"}`}>
          <div className="kpi-card-head">
            <span className="kpi-label">Discipline &amp; risk</span>
            <span className="kpi-icon" aria-hidden="true">{hasRiskAlerts ? "!" : "✓"}</span>
          </div>
          <p className="kpi-value">
            {initialLoading ? (
              "…"
            ) : !hasRiskAlerts ? (
              <span className="mob-act-tone-success">Clean</span>
            ) : (
              <span className="mob-act-tone-warning">
                {kpis?.varianceCount ?? 0} var · {kpis?.rapidBurstMobilizers ?? 0} burst
              </span>
            )}
          </p>
          <p className="kpi-meta muted">
            {kpis?.varianceTotal ? `${formatGhs(kpis.varianceTotal)} variance · ` : ""}
            {kpis?.fieldAuditsCount ?? 0} field audit{(kpis?.fieldAuditsCount ?? 0) === 1 ? "" : "s"}
          </p>
        </article>
      </section>

      {/* Visual Collection Rhythm & Multi-Day Trend */}
      <div className={`mob-act-charts-grid${period === "day" ? " is-single" : ""}`}>
        <section className="card mob-act-panel">
          <div className="mob-act-panel-head">
            <div>
              <h3>When agents collect (hourly rhythm)</h3>
              <p className="muted mob-act-panel-desc">
                Time-of-day spread of field collections — distinguishes active route visits from
                end-of-day bulk notebook logging.
              </p>
            </div>
            <div className="mob-act-head-badges">
              {peakHourBucket && (
                <span className="mob-act-meta-badge">
                  Peak {String(peakHourBucket.hour).padStart(2, "0")}:00 ·{" "}
                  {formatGhs(peakHourBucket.amount)}
                </span>
              )}
              {(kpis?.rapidBurstMobilizers ?? 0) > 0 && (
                <span
                  className="mob-act-alert-pill"
                  title=">=60% of a day's collections entered within 15 minutes"
                >
                  ⚠ {kpis?.rapidBurstMobilizers} rapid-burst alert
                  {(kpis?.rapidBurstMobilizers ?? 0) === 1 ? "" : "s"}
                </span>
              )}
            </div>
          </div>

          <div className="mob-act-hourly-chart" role="img" aria-label="Hourly collection distribution">
            {hourlyWindow.map((bucket) => {
              const pct =
                bucket.amount > 0
                  ? Math.max(10, Math.round((bucket.amount / maxHourlyAmount) * 100))
                  : 0;
              const isPeak = peakHourBucket?.hour === bucket.hour && bucket.count > 0;
              const hh = String(bucket.hour).padStart(2, "0");
              return (
                <div
                  key={bucket.hour}
                  className={`mob-act-hour-col${isPeak ? " is-peak" : ""}`}
                  title={`${hh}:00–${hh}:59 · ${bucket.count} collections · ${formatGhs(bucket.amount)}`}
                >
                  <div className="mob-act-hour-count">{bucket.count > 0 ? bucket.count : ""}</div>
                  <div className="mob-act-hour-track">
                    <div
                      className={`mob-act-hour-bar${bucket.count > 0 ? " has-data" : ""}${
                        isPeak ? " is-peak" : ""
                      }`}
                      style={{ height: `${pct}%` }}
                    />
                  </div>
                  <div className="mob-act-hour-label">{hh}h</div>
                </div>
              );
            })}
          </div>
        </section>

        {period !== "day" && (
          <section className="card mob-act-panel">
            <div className="mob-act-panel-head">
              <div>
                <h3>Daily performance trend</h3>
                <p className="muted mob-act-panel-desc">
                  Day-by-day collections vs. withdrawals on created accounts and new account signups.
                </p>
              </div>
              <div className="mob-act-legend">
                <span className="mob-act-legend-item">
                  <span className="mob-act-legend-dot is-col" /> Collected
                </span>
                <span className="mob-act-legend-item">
                  <span className="mob-act-legend-dot is-wd" /> Withdrawals
                </span>
              </div>
            </div>

            {(report?.dailyTrend.length ?? 0) === 0 ? (
              <div className="mob-act-empty-inline muted">
                No daily activity recorded in this period.
              </div>
            ) : (
              <div className="mob-act-trend-list">
                {(report?.dailyTrend ?? []).slice(-14).map((d) => {
                  const colPct =
                    d.collected > 0
                      ? Math.max(4, Math.round((d.collected / maxDailyCollected) * 100))
                      : 0;
                  const wdPct =
                    d.withdrawals > 0
                      ? Math.max(4, Math.round((d.withdrawals / maxDailyCollected) * 100))
                      : 0;
                  return (
                    <div key={d.date} className="mob-act-trend-row">
                      <span className="mob-act-trend-date">{d.date}</span>
                      <div className="mob-act-trend-bars">
                        <div className="mob-act-trend-bar-col" style={{ width: `${colPct}%` }} />
                        {d.withdrawals > 0 && (
                          <div className="mob-act-trend-bar-wd" style={{ width: `${wdPct}%` }} />
                        )}
                      </div>
                      <span className="mob-act-trend-meta">
                        <strong>{formatGhs(d.collected)}</strong>
                        {d.newAccounts > 0 && (
                          <span className="mob-act-trend-tag">+{d.newAccounts} acct</span>
                        )}
                        {d.withdrawals > 0 && (
                          <span className="mob-act-tone-danger"> −{formatGhs(d.withdrawals)}</span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Agent Performance Scorecard */}
      <section className="card mob-act-panel">
        <div className="mob-act-panel-head">
          <div>
            <h3>Performance scorecard</h3>
            <p className="muted mob-act-panel-desc">
              Ranked by total collected. Click any agent row to focus their hourly rhythm, metrics,
              and full activity timeline.
            </p>
          </div>
          <span className="mob-act-meta-badge">
            {report?.mobilizers.length ?? 0} agent
            {(report?.mobilizers.length ?? 0) === 1 ? "" : "s"}
          </span>
        </div>

        {(report?.mobilizers.length ?? 0) === 0 ? (
          <div className="mob-act-empty-inline muted">
            {loading ? "Loading agent metrics…" : "No field agents found for this branch scope."}
          </div>
        ) : (
          <div className="mob-act-table-wrap">
            <table className="mob-act-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Collections</th>
                  <th>Field hours</th>
                  <th>Portfolio coverage</th>
                  <th>New accounts</th>
                  <th>Withdrawals (created)</th>
                  <th>Net mobilization</th>
                  <th>Discipline &amp; actions</th>
                </tr>
              </thead>
              <tbody>
                {(report?.mobilizers ?? []).map((m, idx) => {
                  const isSelected = agentId === m.agentId;
                  return (
                    <tr
                      key={m.agentId}
                      className={`mob-act-row${isSelected ? " is-selected" : ""}`}
                      onClick={() => setFilters({ agentId: isSelected ? "" : m.agentId })}
                    >
                      <td data-label="Agent">
                        <div className="mob-act-agent-cell">
                          <span
                            className={`mob-act-avatar${idx < 3 && m.totalCollected > 0 ? " is-top" : ""}`}
                          >
                            {getInitials(m.agentName)}
                          </span>
                          <div>
                            <div className="mob-act-agent-name-row">
                              <span className="mob-act-rank">#{idx + 1}</span>
                              <span className="mob-act-agent-name">{m.agentName}</span>
                              {isSelected && <span className="mob-act-selected-tag">Focused</span>}
                            </div>
                            <div className="mob-act-cell-sub">
                              {m.branchName ?? "Unassigned branch"}
                              {m.rapidBurstFlag && (
                                <span
                                  className="mob-act-burst-tag"
                                  title=">=60% of collections logged inside a single 15-minute burst"
                                >
                                  ⚠ Rapid burst ({m.rapidBurstDays}d)
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td data-label="Collections">
                        <div className="mob-act-cell-strong">{formatGhs(m.totalCollected)}</div>
                        <div className="mob-act-cell-sub">
                          {m.collectionCount} tx · {m.activeDays} active day
                          {m.activeDays === 1 ? "" : "s"}
                        </div>
                      </td>
                      <td data-label="Field hours">
                        <div className="mob-act-cell-strong">
                          {m.firstCollectionTime && m.lastCollectionTime
                            ? `${m.firstCollectionTime} – ${m.lastCollectionTime}`
                            : "—"}
                        </div>
                        <div className="mob-act-cell-sub">
                          {m.attendanceDays > 0
                            ? `${m.attendanceDays}d attendance`
                            : "From collection times"}
                        </div>
                      </td>
                      <td data-label="Portfolio coverage">
                        <div className="mob-act-coverage">
                          <span className="mob-act-cell-strong">{m.collectionCoveragePct}%</span>
                          <span className="mob-act-cell-sub">
                            ({m.uniqueCustomersCollected}/{m.assignedActiveCustomers})
                          </span>
                        </div>
                        <div className="mob-act-progress">
                          <div
                            className="mob-act-progress-fill"
                            style={{ width: `${m.collectionCoveragePct}%` }}
                          />
                        </div>
                      </td>
                      <td data-label="New accounts">
                        <div className="mob-act-cell-strong">
                          {m.newAccountsCreated}
                          {m.newAccountsCreated > 0 && (
                            <span className="mob-act-approval-pill">
                              {m.approvalRatePct}% active
                            </span>
                          )}
                        </div>
                        <div className="mob-act-cell-sub">
                          {m.newAccountsPending > 0 ? `${m.newAccountsPending} pending` : ""}
                          {m.newAccountsRejected > 0 ? ` · ${m.newAccountsRejected} rejected` : ""}
                          {m.newAccountsInitialDeposits > 0
                            ? `${m.newAccountsPending || m.newAccountsRejected ? " · " : ""}Init ${formatGhs(m.newAccountsInitialDeposits)}`
                            : m.newAccountsCreated === 0
                              ? "None in period"
                              : ""}
                        </div>
                      </td>
                      <td data-label="Withdrawals (created)">
                        <div
                          className={`mob-act-cell-strong${
                            m.withdrawalsOnCreatedAccountsTotal > 0 ? " mob-act-tone-danger" : ""
                          }`}
                        >
                          {formatGhs(m.withdrawalsOnCreatedAccountsTotal)}
                        </div>
                        <div className="mob-act-cell-sub">
                          {m.withdrawalsOnCreatedAccountsCount} withdrawal
                          {m.withdrawalsOnCreatedAccountsCount === 1 ? "" : "s"}
                        </div>
                      </td>
                      <td data-label="Net mobilization">
                        <div
                          className={`mob-act-cell-strong ${
                            m.netMobilization >= 0
                              ? "mob-act-tone-success"
                              : "mob-act-tone-danger"
                          }`}
                        >
                          {formatGhs(m.netMobilization)}
                        </div>
                      </td>
                      <td data-label="Discipline & actions">
                        <div className="mob-act-cell-strong">{m.totalEventsCount} actions</div>
                        <div className="mob-act-cell-sub">
                          {m.varianceCount > 0 ? (
                            <span className="mob-act-tone-danger">
                              {m.varianceCount} variance ({formatGhs(m.varianceTotal)})
                            </span>
                          ) : (
                            "0 variances"
                          )}
                          {m.fieldAuditsCount > 0 ? ` · ${m.fieldAuditsCount} audits` : ""}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Complete Chronological Activity Feed */}
      <section className="card mob-act-panel">
        <div className="mob-act-panel-head">
          <div>
            <h3>Complete system activity log</h3>
            <p className="muted mob-act-panel-desc">
              Every collection, batch submission, new account registration, withdrawal on created
              accounts, balance/withdrawal request, variance, field audit, attendance, and system
              action.
            </p>
          </div>
          <div className="mob-act-search-wrap">
            <input
              type="search"
              className="mob-act-search"
              placeholder="Search customer, account #, agent, notes…"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
          </div>
        </div>

        <div className="mob-act-filter-pills">
          {activityFilterPills.map((pill) => (
            <button
              key={pill.id}
              type="button"
              className={`mob-act-pill${activityGroup === pill.id ? " is-active" : ""}`}
              onClick={() => setActivityGroup(pill.id)}
            >
              <span>{pill.label}</span>
              <span className="mob-act-pill-count">{groupCounts[pill.id]}</span>
            </button>
          ))}
        </div>

        {filteredActivities.length === 0 ? (
          <div className="mob-act-empty-inline muted">
            {loading
              ? "Loading activities…"
              : "No matching agent activities found for this filter and time period."}
          </div>
        ) : (
          <>
            <div className="mob-act-table-wrap">
              <table className="mob-act-table mob-act-timeline-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Activity</th>
                    <th>Agent</th>
                    <th>Customer / Account</th>
                    <th>Details</th>
                    <th>Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredActivities.slice(0, visibleLimit).map((ev) => {
                    const meta = EVENT_META[ev.type] ?? {
                      label: ev.type,
                      tone: "muted" as const
                    };
                    return (
                      <tr key={ev.id}>
                        <td className="mob-act-time-cell" data-label="Time">
                          <div className="mob-act-cell-strong">
                            {period === "day"
                              ? formatTimeLocal(ev.occurredAt)
                              : formatDateTimeShort(ev.occurredAt)}
                          </div>
                          {period === "day" && (
                            <div className="mob-act-cell-sub">{ev.businessDate}</div>
                          )}
                        </td>
                        <td data-label="Activity">
                          <span className={`mob-act-type-badge tone-${meta.tone}`}>
                            {meta.label}
                          </span>
                          <div className="mob-act-event-title">{ev.title}</div>
                        </td>
                        <td data-label="Agent">
                          <div className="mob-act-cell-strong">{ev.agentName}</div>
                          {ev.branchName && <div className="mob-act-cell-sub">{ev.branchName}</div>}
                        </td>
                        <td data-label="Customer / Account">
                          {ev.customerName ? (
                            <>
                              <div className="mob-act-cell-strong">{ev.customerName}</div>
                              {ev.accountNumber && (
                                <div className="mob-act-acct-chip">{ev.accountNumber}</div>
                              )}
                            </>
                          ) : (
                            <span className="mob-act-cell-sub">—</span>
                          )}
                        </td>
                        <td className="mob-act-details-cell" data-label="Details">
                          {ev.subtitle || <span className="mob-act-cell-sub">—</span>}
                        </td>
                        <td className="mob-act-amount-cell" data-label="Amount">
                          {ev.amount != null ? (
                            <span
                              className={
                                ev.type === "created_account_withdrawal" ||
                                ev.type === "cash_variance"
                                  ? "mob-act-tone-danger"
                                  : "mob-act-tone-success"
                              }
                            >
                              {formatGhs(ev.amount)}
                            </span>
                          ) : (
                            <span className="mob-act-cell-sub">—</span>
                          )}
                        </td>
                        <td data-label="Status">
                          {ev.status ? (
                            <span className="mob-act-status-tag">
                              {ev.status.replace(/_/g, " ")}
                            </span>
                          ) : (
                            <span className="mob-act-cell-sub">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {filteredActivities.length > visibleLimit && (
              <div className="mob-act-load-more">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setVisibleLimit((prev) => prev + 100)}
                >
                  Show more ({filteredActivities.length - visibleLimit} remaining)
                </button>
              </div>
            )}

            {report?.activitiesTruncated && (
              <p className="mob-act-truncated-note muted">
                Showing the latest {report.activities.length} of {report.activitiesTotalCount} total
                activities for this range. Narrow the date range or select a specific agent to
                inspect earlier events.
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
