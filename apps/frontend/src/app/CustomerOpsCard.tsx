import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { formatAccountAmount } from "@bms/shared";
import type { AppRole, Branch, Customer } from "./api";
import {
  deleteCustomer,
  getRuntimeBranchId,
  resetCustomerAccount,
  updateCustomerStatus
} from "./api";
import { AdminDataTable, filterRowsBySearch } from "../components/AdminDataTable";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { useToast } from "../components/Toast";
import { useConfirmDialog } from "../hooks/useConfirmDialog";
import { downloadCustomersCsv } from "../lib/customersCsv";
import { formatFieldAgent } from "../lib/formatFieldAgent";
import { toUserFacingError } from "../lib/networkError";
import { RegistrationModal } from "../agent/RegistrationModal";
import { CustomerAccountStatementModal } from "./CustomerAccountStatementModal";
import { CustomerDetailModal } from "./CustomerDetailModal";
import { EditCustomerModal } from "./EditCustomerModal";
import { useCustomersLiveSync } from "./hooks/useCustomersLiveSync";
import { useAgentsStore } from "./stores/agentsStore";
import { useCustomersStore } from "./stores/customersStore";
import { useSusuRiskAlertsStore } from "./stores/susuRiskAlertsStore";
import { formatBranchLabel } from "./branchDisplay";

type Props = { role: AppRole };

type ManagedStatus = "active" | "inactive" | "dormant" | "closed";

const STATUS_CLASS: Record<Customer["status"], string> = {
  pending_activation: "pending",
  active: "active",
  rejected: "inactive",
  suspended: "inactive",
  inactive: "inactive",
  dormant: "dormant",
  closed: "failed"
};

const STATUS_LABEL: Record<Customer["status"], string> = {
  pending_activation: "Pending",
  active: "Active",
  rejected: "Rejected",
  suspended: "Suspended",
  inactive: "Inactive",
  dormant: "Dormant",
  closed: "Closed"
};

const PAGE_SIZE = 50;
const UNASSIGNED_MOBILIZER = "__unassigned__";
const NO_LOCATION = "__no_location__";

function branchLabel(branchId: string, branches: Branch[]): string {
  return formatBranchLabel(branchId, branches);
}

function customerMobilizerId(customer: Customer): string {
  return (customer.assignedFieldAgentId ?? customer.createdByFieldAgentId ?? "").trim();
}

export function CustomerOpsCard({ role }: Props) {
  useCustomersLiveSync();
  const { showToast } = useToast();
  const { confirm, dialogProps } = useConfirmDialog();
  const canCreate = role === "admin" || role === "coordinator" || role === "field_agent";
  const canEdit =
    role === "admin" ||
    role === "super_admin" ||
    role === "coordinator" ||
    role === "customer_service";
  const canPurge = role === "super_admin";
  const canManageStatus = role === "admin" || role === "super_admin";
  const [searchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get("q") ?? "");
  const [branchFilter, setBranchFilter] = useState("");
  const [mobilizerFilter, setMobilizerFilter] = useState("");
  const [locationFilter, setLocationFilter] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const [purgeBusyId, setPurgeBusyId] = useState<string | null>(null);
  const tableTopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const q = searchParams.get("q");
    if (q != null) {
      setSearch(q);
    }
  }, [searchParams]);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailCustomerId, setDetailCustomerId] = useState<string | null>(null);
  const [editCustomerId, setEditCustomerId] = useState<string | null>(null);
  const [statementCustomerId, setStatementCustomerId] = useState<string | null>(null);
  const [dormantExpanded, setDormantExpanded] = useState(false);

  const {
    dormantDays,
    dormantCustomers,
    loading: dormantLoading,
    setDormantDays,
    hydrate: hydrateRiskAlerts
  } = useSusuRiskAlertsStore(
    useShallow((s) => ({
      dormantDays: s.dormantDays,
      dormantCustomers: s.dormantCustomers,
      loading: s.loading,
      setDormantDays: s.setDormantDays,
      hydrate: s.hydrate
    }))
  );

  useEffect(() => {
    hydrateRiskAlerts();
  }, [hydrateRiskAlerts]);

  const {
    customers,
    branches,
    loading,
    error,
    lastFetchedAt,
    liveSyncActive,
    refresh,
    refreshSilent
  } = useCustomersStore(
    useShallow((s) => ({
      customers: s.customers,
      branches: s.branches,
      loading: s.loading,
      error: s.error,
      lastFetchedAt: s.lastFetchedAt,
      liveSyncActive: s.liveSyncActive,
      refresh: s.refresh,
      refreshSilent: s.refreshSilent
    }))
  );

  const agentsRoster = useAgentsStore((s) => s.roster);

  useEffect(() => {
    useAgentsStore.getState().hydrate();
  }, []);

  const agentNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agentsRoster) {
      const label = (agent.displayName || agent.fullName || agent.email || "").trim();
      if (label && !/^user[_-]/i.test(label)) {
        map.set(agent.userId, label);
      }
    }
    return map;
  }, [agentsRoster]);

  const fieldAgentLabel = useCallback(
    (customer: Customer): string => {
      const fromApi = formatFieldAgent(customer);
      if (fromApi !== "—") {
        return fromApi;
      }
      const id = customerMobilizerId(customer);
      if (id && agentNameById.has(id)) {
        return agentNameById.get(id)!;
      }
      return "—";
    },
    [agentNameById]
  );

  const detailCustomer = useMemo(
    () => (detailCustomerId ? (customers.find((c) => c.id === detailCustomerId) ?? null) : null),
    [customers, detailCustomerId]
  );

  const editCustomer = useMemo(
    () => (editCustomerId ? (customers.find((c) => c.id === editCustomerId) ?? null) : null),
    [customers, editCustomerId]
  );

  const statementCustomer = useMemo(
    () =>
      statementCustomerId ? (customers.find((c) => c.id === statementCustomerId) ?? null) : null,
    [customers, statementCustomerId]
  );

  const approvedCustomers = useMemo(
    () =>
      customers.filter(
        (c) => c.status !== "rejected" && c.status !== "pending_activation"
      ),
    [customers]
  );

  const pendingRegistrationCount = useMemo(
    () => customers.filter((c) => c.status === "pending_activation").length,
    [customers]
  );

  const rejectedRegistrationCount = useMemo(
    () => customers.filter((c) => c.status === "rejected").length,
    [customers]
  );

  const customerSummary = useMemo(() => {
    let active = 0;
    let dormant = 0;
    let inactive = 0;
    let closed = 0;
    for (const c of approvedCustomers) {
      if (c.status === "active") {
        active += 1;
      } else if (c.status === "dormant") {
        dormant += 1;
      } else if (c.status === "closed") {
        closed += 1;
      } else {
        inactive += 1;
      }
    }
    return {
      total: approvedCustomers.length,
      active,
      dormant,
      inactive,
      closed,
      nonActive: approvedCustomers.length - active
    };
  }, [approvedCustomers]);

  const branchOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of approvedCustomers) {
      if (c.homeBranchId) {
        counts.set(c.homeBranchId, (counts.get(c.homeBranchId) ?? 0) + 1);
      }
    }
    const ids = new Set<string>([...branches.map((b) => b.id), ...counts.keys()]);
    return Array.from(ids)
      .map((id) => ({
        id,
        label: branchLabel(id, branches),
        count: counts.get(id) ?? 0
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [approvedCustomers, branches]);

  const { mobilizerOptions, unassignedMobilizerCount } = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    for (const agent of agentsRoster) {
      const label = (agent.displayName || agent.fullName || agent.email || "").trim();
      if (label && !/^user[_-]/i.test(label)) {
        map.set(agent.userId, { label, count: 0 });
      }
    }
    let unassigned = 0;
    for (const c of approvedCustomers) {
      const id = customerMobilizerId(c);
      if (!id) {
        unassigned += 1;
        continue;
      }
      const existing = map.get(id);
      if (existing) {
        existing.count += 1;
      } else {
        const resolved = fieldAgentLabel(c);
        map.set(id, { label: resolved !== "—" ? resolved : id, count: 1 });
      }
    }
    const options = Array.from(map.entries())
      .map(([id, info]) => ({ id, label: info.label, count: info.count }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return { mobilizerOptions: options, unassignedMobilizerCount: unassigned };
  }, [approvedCustomers, agentsRoster, fieldAgentLabel]);

  const { locationOptions, noLocationCount } = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    let missing = 0;
    for (const c of approvedCustomers) {
      const trimmed = (c.location ?? "").trim();
      if (!trimmed) {
        missing += 1;
        continue;
      }
      const key = trimmed.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { label: trimmed, count: 1 });
      }
    }
    const options = Array.from(map.entries())
      .map(([value, info]) => ({ value, label: info.label, count: info.count }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return { locationOptions: options, noLocationCount: missing };
  }, [approvedCustomers]);

  const filtered = useMemo(() => {
    let rows = approvedCustomers;
    if (branchFilter) {
      rows = rows.filter((c) => c.homeBranchId === branchFilter);
    }
    if (mobilizerFilter) {
      rows =
        mobilizerFilter === UNASSIGNED_MOBILIZER
          ? rows.filter((c) => !customerMobilizerId(c))
          : rows.filter((c) => customerMobilizerId(c) === mobilizerFilter);
    }
    if (locationFilter) {
      rows =
        locationFilter === NO_LOCATION
          ? rows.filter((c) => !(c.location ?? "").trim())
          : rows.filter((c) => (c.location ?? "").trim().toLowerCase() === locationFilter);
    }
    return filterRowsBySearch(rows, search, [
      "fullName",
      "phone",
      "accountNumber",
      "location",
      "houseNumber",
      "idCardNumber",
      "status",
      "createdByFieldAgentName",
      "assignedFieldAgentName"
    ] as (keyof Customer)[]);
  }, [approvedCustomers, branchFilter, mobilizerFilter, locationFilter, search]);

  const hasActiveFilters = Boolean(
    branchFilter || mobilizerFilter || locationFilter || search.trim()
  );

  useEffect(() => {
    setPageIndex(0);
  }, [branchFilter, mobilizerFilter, locationFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePageIndex = Math.min(pageIndex, totalPages - 1);
  const pageStartIndex = safePageIndex * PAGE_SIZE;
  const visibleRows = useMemo(
    () => filtered.slice(pageStartIndex, pageStartIndex + PAGE_SIZE),
    [filtered, pageStartIndex]
  );
  const showingFrom = filtered.length === 0 ? 0 : pageStartIndex + 1;
  const showingTo = pageStartIndex + visibleRows.length;
  const remainingAfterPage = Math.max(0, filtered.length - showingTo);
  const nextBatchCount = Math.min(PAGE_SIZE, remainingAfterPage);

  function goToPage(nextPage: number) {
    setPageIndex(Math.max(0, Math.min(nextPage, totalPages - 1)));
    const el = tableTopRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.top < 0) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }

  function handleClearFilters() {
    setBranchFilter("");
    setMobilizerFilter("");
    setLocationFilter("");
    setSearch("");
    setPageIndex(0);
  }

  function handleDownloadCsv() {
    if (filtered.length === 0) {
      showToast("No customers to download for the current filters", "info");
      return;
    }
    const suffixParts: string[] = [];
    if (branchFilter) {
      const match = branchOptions.find((b) => b.id === branchFilter);
      if (match) suffixParts.push(match.label);
    }
    if (mobilizerFilter) {
      if (mobilizerFilter === UNASSIGNED_MOBILIZER) {
        suffixParts.push("unassigned");
      } else {
        const match = mobilizerOptions.find((m) => m.id === mobilizerFilter);
        if (match) suffixParts.push(match.label);
      }
    }
    if (locationFilter) {
      if (locationFilter === NO_LOCATION) {
        suffixParts.push("no-location");
      } else {
        const match = locationOptions.find((l) => l.value === locationFilter);
        if (match) suffixParts.push(match.label);
      }
    }
    downloadCustomersCsv(filtered, {
      getMobilizerLabel: fieldAgentLabel,
      getBranchLabel: (id) => branchLabel(id, branches),
      getStatusLabel: (status) => STATUS_LABEL[status],
      filenameSuffix: suffixParts.length > 0 ? suffixParts.join("-") : undefined
    });
    showToast(
      `Downloaded ${filtered.length.toLocaleString()} customer${filtered.length === 1 ? "" : "s"}`,
      "success"
    );
  }

  const statusLine = useMemo(() => {
    if (!lastFetchedAt) {
      return "Loading customer records…";
    }
    const time = new Date(lastFetchedAt).toLocaleTimeString();
    return `Updated ${time}${liveSyncActive ? " · Live" : ""}`;
  }, [lastFetchedAt, liveSyncActive]);

  const initialLoad = loading && lastFetchedAt == null;

  async function handleResetAccount(customer: Customer) {
    const ok = await confirm({
      title: "Reset account",
      message: `Reset account for ${customer.fullName}? This clears ledger history and balances but keeps the customer profile.`,
      confirmLabel: "Reset account",
      danger: true
    });
    if (!ok) {
      return;
    }
    setPurgeBusyId(customer.id);
    try {
      await resetCustomerAccount(customer.id);
      showToast("Customer account reset", "success");
      await refreshSilent();
    } catch (error) {
      showToast(toUserFacingError(error, "Could not reset customer"), "error");
    } finally {
      setPurgeBusyId(null);
    }
  }

  async function handleDeleteCustomer(customer: Customer) {
    const ok = await confirm({
      title: "Delete customer",
      message: `Permanently delete ${customer.fullName}? This removes the customer and related transactions. This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true
    });
    if (!ok) {
      return;
    }
    setPurgeBusyId(customer.id);
    try {
      await deleteCustomer(customer.id);
      if (detailCustomerId === customer.id) {
        setDetailCustomerId(null);
      }
      showToast("Customer deleted", "success");
      await refreshSilent();
    } catch (error) {
      showToast(toUserFacingError(error, "Could not delete customer"), "error");
    } finally {
      setPurgeBusyId(null);
    }
  }

  async function handleSetStatus(customer: Customer, status: ManagedStatus) {
    const labels: Record<ManagedStatus, string> = {
      active: "ACTIVE",
      inactive: "INACTIVE",
      dormant: "DORMANT",
      closed: "CLOSED"
    };
    const ok = await confirm({
      title: status === "active" ? "Reactivate account" : "Change account status",
      message:
        status === "active"
          ? `Reactivate ${customer.fullName} to ACTIVE?`
          : `Flag ${customer.fullName} as ${labels[status]}?`,
      confirmLabel: status === "active" ? "Reactivate" : `Set ${labels[status]}`,
      danger: status === "closed"
    });
    if (!ok) {
      return;
    }
    setPurgeBusyId(customer.id);
    try {
      await updateCustomerStatus(customer.id, status);
      showToast(`Account marked ${labels[status].toLowerCase()}`, "success");
      await refreshSilent();
    } catch (error) {
      showToast(toUserFacingError(error, "Could not update status"), "error");
    } finally {
      setPurgeBusyId(null);
    }
  }

  function statusActions(row: Customer) {
    if (!canManageStatus) {
      return [];
    }
    if (row.status === "pending_activation" || row.status === "rejected") {
      return [];
    }
    const busy = purgeBusyId === row.id;
    const items: { label: string; onClick: () => void; danger?: boolean }[] = [];
    if (row.status !== "active") {
      items.push({
        label: busy ? "Working…" : "Reactivate (ACTIVE)",
        onClick: () => {
          if (purgeBusyId != null) return;
          void handleSetStatus(row, "active");
        }
      });
    }
    if (row.status !== "inactive") {
      items.push({
        label: busy ? "Working…" : "Flag Inactive",
        onClick: () => {
          if (purgeBusyId != null) return;
          void handleSetStatus(row, "inactive");
        }
      });
    }
    if (row.status !== "dormant") {
      items.push({
        label: busy ? "Working…" : "Flag Dormant",
        onClick: () => {
          if (purgeBusyId != null) return;
          void handleSetStatus(row, "dormant");
        }
      });
    }
    if (row.status !== "closed") {
      items.push({
        label: busy ? "Working…" : "Flag Closed",
        onClick: () => {
          if (purgeBusyId != null) return;
          void handleSetStatus(row, "closed");
        },
        danger: true
      });
    }
    return items;
  }

  return (
    <>
      {dormantCustomers.length > 0 ? (
        <section className="overview-panel eod-guard-panel" style={{ marginBottom: "1rem" }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.75rem"
            }}
          >
            <div>
              <h3 className="overview-panel__title">
                Dormant Susu customers ({dormantCustomers.length})
              </h3>
              <p className="muted" style={{ margin: "0.2rem 0 0", fontSize: "0.84rem" }}>
                Active Susu accounts with no posted contribution in the last {dormantDays}+ days —
                verify with the customer to prevent unrecorded collections.
              </p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
              {[7, 14, 30].map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`statements-filter-pill${
                    dormantDays === d ? " statements-filter-pill--active" : ""
                  }`}
                  disabled={dormantLoading}
                  onClick={() => setDormantDays(d)}
                >
                  {d}d+
                </button>
              ))}
              <button
                type="button"
                className="button secondary"
                onClick={() => setDormantExpanded((open) => !open)}
              >
                {dormantExpanded ? "Hide list" : "Review accounts"}
              </button>
            </div>
          </div>

          {dormantExpanded ? (
            <div className="eod-guard-list" style={{ marginTop: "0.75rem" }}>
              {dormantCustomers.slice(0, 25).map((item) => (
                <div key={item.customerId} className="eod-guard-list__row">
                  <div>
                    <strong>{item.fullName}</strong>
                    <span className="muted">
                      {" "}
                      · {item.accountNumber || "No acct"} · {item.phone} ·{" "}
                      <span className="eod-guard-date">{item.daysInactive} days inactive</span>
                      {item.lastContributionAt
                        ? ` (last ${new Date(item.lastContributionAt).toLocaleDateString()})`
                        : " (no contribution yet)"}
                    </span>
                  </div>
                  <Link
                    to={`/app/susu/account-statements?customerId=${encodeURIComponent(item.customerId)}`}
                    className="button secondary"
                  >
                    View statement
                  </Link>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="card customers-card">
        <div className="customers-card-head">
          <div>
            <h2>Customers</h2>
            <p className="muted">
              Approved customer accounts only. Pending and rejected registrations are managed under{" "}
              <Link to="/app/susu/pending-approvals?tab=registrations">Pending approvals</Link>.
              {canManageStatus
                ? " Admins can flag accounts closed, inactive, or dormant, and reactivate them."
                : ""}
              {canPurge ? " Super users can reset balances or permanently delete accounts." : ""}{" "}
              {statusLine}
            </p>
          </div>
          <div className="customers-card-head-actions">
            {rejectedRegistrationCount > 0 ? (
              <Link
                to="/app/susu/pending-approvals?tab=rejected"
                className="button secondary"
              >
                Rejected ({rejectedRegistrationCount})
              </Link>
            ) : null}
            {pendingRegistrationCount > 0 ? (
              <Link
                to="/app/susu/pending-approvals?tab=registrations"
                className="button secondary"
              >
                Pending ({pendingRegistrationCount})
              </Link>
            ) : null}
            <button
              type="button"
              className="button secondary"
              disabled={loading}
              onClick={() => {
                const tasks: Promise<unknown>[] = [
                  refresh(),
                  useAgentsStore.getState().refreshSilent()
                ];
                const openId = detailCustomerId ?? statementCustomerId;
                if (openId) {
                  void import("./stores/customerLedgerStore").then(({ useCustomerLedgerStore }) => {
                    const ledgerStore = useCustomerLedgerStore.getState();
                    void ledgerStore.ensureDetail(openId, { force: true });
                    void ledgerStore.ensureLedger(openId, { force: true });
                  });
                  void import("./stores/susuCycleCommissionStore").then(
                    ({ useSusuCycleCommissionStore }) => {
                      void useSusuCycleCommissionStore
                        .getState()
                        .ensureCustomerPassbook(openId, { force: true });
                    }
                  );
                }
                void Promise.allSettled(tasks);
              }}
            >
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            {canCreate ? (
              <button type="button" className="button" onClick={() => setCreateOpen(true)}>
                + Register customer
              </button>
            ) : null}
          </div>
        </div>

        {error ? (
          <p className="customers-card-error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="kpi-grid customers-card-kpis" aria-label="Customer totals">
          <article className="kpi-card kpi-card--primary">
            <span className="kpi-label">Total customers</span>
            <p className="kpi-value">
              {initialLoad ? "…" : customerSummary.total.toLocaleString()}
            </p>
            <p className="kpi-meta muted">
              {hasActiveFilters
                ? `Showing ${filtered.length.toLocaleString()} matching filters`
                : "Approved customer accounts"}
            </p>
          </article>
          <article className="kpi-card kpi-card--success">
            <span className="kpi-label">Active</span>
            <p className="kpi-value">
              {initialLoad ? "…" : customerSummary.active.toLocaleString()}
            </p>
            <p className="kpi-meta muted">
              {customerSummary.total > 0
                ? `${Math.round((customerSummary.active / customerSummary.total) * 100)}% of total`
                : "No approved accounts yet"}
            </p>
          </article>
          <article className="kpi-card kpi-card--warning">
            <span className="kpi-label">Dormant / Inactive</span>
            <p className="kpi-value">
              {initialLoad ? "…" : customerSummary.nonActive.toLocaleString()}
            </p>
            <p className="kpi-meta muted">
              {customerSummary.dormant} dormant · {customerSummary.inactive} inactive ·{" "}
              {customerSummary.closed} closed
            </p>
          </article>
          <article className="kpi-card kpi-card--purple">
            <span className="kpi-label">Pending approval</span>
            <p className="kpi-value">
              {initialLoad ? "…" : pendingRegistrationCount.toLocaleString()}
            </p>
            <p className="kpi-meta muted">
              {rejectedRegistrationCount > 0
                ? `${rejectedRegistrationCount.toLocaleString()} rejected`
                : "Awaiting coordinator review"}
            </p>
          </article>
        </div>

        {initialLoad ? <p className="muted">Loading customers…</p> : null}

        {!initialLoad ? (
          <div ref={tableTopRef}>
            <div className="customers-filters" role="region" aria-label="Filter customers">
              <label className="field customers-filters__field">
                <span>Branch</span>
                <select
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(e.target.value)}
                >
                  <option value="">All branches</option>
                  {branchOptions.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label} ({b.count.toLocaleString()})
                    </option>
                  ))}
                </select>
              </label>

              <label className="field customers-filters__field">
                <span>Mobilizer</span>
                <select
                  value={mobilizerFilter}
                  onChange={(e) => setMobilizerFilter(e.target.value)}
                >
                  <option value="">All mobilizers</option>
                  {mobilizerOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} ({m.count.toLocaleString()})
                    </option>
                  ))}
                  {unassignedMobilizerCount > 0 ? (
                    <option value={UNASSIGNED_MOBILIZER}>
                      Unassigned ({unassignedMobilizerCount.toLocaleString()})
                    </option>
                  ) : null}
                </select>
              </label>

              <label className="field customers-filters__field">
                <span>Location</span>
                <select
                  value={locationFilter}
                  onChange={(e) => setLocationFilter(e.target.value)}
                >
                  <option value="">All locations</option>
                  {locationOptions.map((loc) => (
                    <option key={loc.value} value={loc.value}>
                      {loc.label} ({loc.count.toLocaleString()})
                    </option>
                  ))}
                  {noLocationCount > 0 ? (
                    <option value={NO_LOCATION}>
                      No location ({noLocationCount.toLocaleString()})
                    </option>
                  ) : null}
                </select>
              </label>

              <div className="customers-filters__actions">
                {hasActiveFilters ? (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={handleClearFilters}
                  >
                    Clear filters
                  </button>
                ) : null}
                <button
                  type="button"
                  className="button secondary"
                  disabled={filtered.length === 0}
                  onClick={handleDownloadCsv}
                >
                  Download CSV ({filtered.length.toLocaleString()})
                </button>
              </div>
            </div>

            <AdminDataTable
              columns={[
                {
                  key: "name",
                  label: "Customer",
                  render: (row) => (
                    <div className="customers-table-name">
                      <strong>{row.fullName}</strong>
                      {row.loanQualificationBadge ? (
                        <span className="status-pill status-pill--active" style={{ marginLeft: "0.4rem" }}>
                          {row.loanQualificationBadge}
                        </span>
                      ) : null}
                      <small>{row.phone}</small>
                    </div>
                  )
                },
                {
                  key: "account",
                  label: "Account",
                  render: (row) => (
                    <div>
                      <span>{row.accountNumber ?? "—"}</span>
                      <small className="customers-table-sub">
                        {row.accountType?.replace(/_/g, " ") ?? "—"}
                      </small>
                    </div>
                  )
                },
                {
                  key: "agent",
                  label: "Mobilizer",
                  render: (row) => fieldAgentLabel(row)
                },
                {
                  key: "branch",
                  label: "Branch",
                  render: (row) => branchLabel(row.homeBranchId, branches)
                },
                {
                  key: "location",
                  label: "Location",
                  render: (row) => (
                    <div>
                      <span>{row.location?.trim() || "—"}</span>
                      {row.houseNumber?.trim() ? (
                        <small className="customers-table-sub">{row.houseNumber.trim()}</small>
                      ) : null}
                    </div>
                  )
                },
                {
                  key: "contribution",
                  label: "Daily (GHS)",
                  render: (row) => formatAccountAmount(row.dailyContributionAmount)
                },
                {
                  key: "status",
                  label: "Status",
                  render: (row) => (
                    <span className={`status-pill status-pill--${STATUS_CLASS[row.status]}`}>
                      {STATUS_LABEL[row.status]}
                    </span>
                  )
                }
              ]}
              rows={visibleRows}
              rowKey={(row) => row.id}
              search={search}
              onSearchChange={setSearch}
              searchPlaceholder="Search name, phone, account, location, mobilizer…"
              emptyMessage={
                hasActiveFilters
                  ? "No customers match your current filters."
                  : "No customers found."
              }
              toolbar={
                <span className="customers-table-count">
                  {filtered.length === 0
                    ? `0 of ${customerSummary.total.toLocaleString()} customers`
                    : `Showing ${showingFrom.toLocaleString()}–${showingTo.toLocaleString()} of ${filtered.length.toLocaleString()}${
                        hasActiveFilters
                          ? ` filtered (${customerSummary.total.toLocaleString()} total)`
                          : " customers"
                      }`}
                </span>
              }
              onRowClick={(row) => setDetailCustomerId(row.id)}
              actions={(row) => (
                <RowActionsMenu
                  items={[
                    {
                      label: "View details",
                      onClick: () => setDetailCustomerId(row.id)
                    },
                    ...(canEdit
                      ? [
                          {
                            label: "Update details",
                            onClick: () => setEditCustomerId(row.id)
                          }
                        ]
                      : []),
                    {
                      label: "Account statement",
                      onClick: () => setStatementCustomerId(row.id)
                    },
                    ...statusActions(row),
                    ...(canPurge
                      ? [
                          {
                            label: purgeBusyId === row.id ? "Working…" : "Reset account",
                            onClick: () => {
                              if (purgeBusyId != null) {
                                return;
                              }
                              void handleResetAccount(row);
                            }
                          },
                          {
                            label: purgeBusyId === row.id ? "Working…" : "Delete customer",
                            onClick: () => {
                              if (purgeBusyId != null) {
                                return;
                              }
                              void handleDeleteCustomer(row);
                            },
                            danger: true
                          }
                        ]
                      : [])
                  ]}
                />
              )}
            />

            {filtered.length > PAGE_SIZE ? (
              <div className="customers-pagination" role="navigation" aria-label="Customer list pagination">
                <span className="customers-pagination__info muted">
                  Showing {showingFrom.toLocaleString()}–{showingTo.toLocaleString()} of{" "}
                  {filtered.length.toLocaleString()} · Page {(safePageIndex + 1).toLocaleString()} of{" "}
                  {totalPages.toLocaleString()}
                </span>
                <div className="customers-pagination__actions">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={safePageIndex === 0}
                    onClick={() => goToPage(safePageIndex - 1)}
                  >
                    ← Previous {PAGE_SIZE}
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={remainingAfterPage === 0}
                    onClick={() => goToPage(safePageIndex + 1)}
                  >
                    {remainingAfterPage > 0
                      ? `View next ${nextBatchCount.toLocaleString()} →`
                      : "End of list"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <RegistrationModal
        open={createOpen}
        variant="office"
        defaultBranchId={getRuntimeBranchId()}
        branches={branches}
        onClose={() => setCreateOpen(false)}
        onSubmitted={() => void refreshSilent()}
      />

      <CustomerDetailModal
        open={detailCustomerId !== null && detailCustomer !== null}
        customer={detailCustomer}
        branchLabel={detailCustomer ? branchLabel(detailCustomer.homeBranchId, branches) : undefined}
        agentLabel={detailCustomer ? fieldAgentLabel(detailCustomer) : undefined}
        onEdit={canEdit ? (c) => setEditCustomerId(c.id) : undefined}
        onClose={() => setDetailCustomerId(null)}
      />

      <EditCustomerModal
        open={editCustomerId !== null && editCustomer !== null}
        customer={editCustomer}
        branches={branches}
        onClose={() => setEditCustomerId(null)}
      />

      <CustomerAccountStatementModal
        open={statementCustomerId !== null && statementCustomer !== null}
        customer={statementCustomer}
        onClose={() => setStatementCustomerId(null)}
      />

      <ConfirmDialog {...dialogProps} />
    </>
  );
}
