import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { formatAccountAmount, type MobilizerAuditItem } from "@bms/shared";
import type { AppRole, Customer, DormantSusuCustomerAlert, FieldRoute } from "./api";
import { useAuth } from "../auth/AuthContext";
import { filterRowsBySearch } from "../components/AdminDataTable";
import { useToast } from "../components/Toast";
import { toUserFacingError } from "../lib/networkError";
import { CustomerAccountStatementModal } from "./CustomerAccountStatementModal";
import { CustomerDetailModal } from "./CustomerDetailModal";
import { formatBranchLabel } from "./branchDisplay";
import {
  downloadFieldAuditCsv,
  printFieldAuditSheet,
  type FieldAuditSheetRow
} from "./fieldAuditSheetDocument";
import { useCustomersStore } from "./stores/customersStore";
import {
  useMobilizerAuditStore,
  type AuditCheckStatus,
  type CustomerAuditCheck
} from "./stores/mobilizerAuditStore";
import { useRoutesStore } from "./stores/routesStore";
import { useSusuRiskAlertsStore } from "./stores/susuRiskAlertsStore";

type Props = {
  role: AppRole;
  displayName?: string;
  companyName?: string;
};

type CheckFilter = "all" | "risk_first" | "pending" | "matched" | "discrepancy" | "not_met";
type HistoryScope = "selected" | "all" | "discrepancies";

const PAGE_SIZE = 50;
const NO_ROUTE_FILTER = "__no_route__";
const NO_LOCATION_FILTER = "__no_location__";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function customerMobilizerId(c: Customer): string {
  return (c.assignedFieldAgentId ?? c.createdByFieldAgentId ?? "").trim();
}

function parsePassbookBalance(raw?: string): number | null {
  if (!raw || !raw.trim()) return null;
  const cleaned = raw.replace(/,/g, "").trim();
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

function statusBadgeLabel(item: MobilizerAuditItem): string {
  if (item.status === "overdue") {
    if (item.lastAuditDate == null) return "Never audited";
    return `Overdue (${item.daysSinceLastAudit ?? 0}d ago)`;
  }
  if (item.status === "due_soon") {
    return `Due in ${item.daysUntilNextAudit ?? 0}d`;
  }
  return `Up to date · ${item.lastAuditDate}`;
}

export function FieldAuditWorkspacePage({ displayName, companyName }: Props) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const checklistTopRef = useRef<HTMLDivElement | null>(null);
  const submitPanelRef = useRef<HTMLElement | null>(null);

  const {
    summary,
    loading: auditLoading,
    saving,
    error: auditError,
    lastFetchedAt,
    selectedAgentId,
    draftByAgent,
    balancesByAgent,
    balancesLoadingByAgent,
    balancesErrorByAgent,
    hydrate: hydrateAudits,
    refresh: refreshAudits,
    ensureAgentBalances,
    recordAudit,
    setSelectedAgentId,
    setCustomerCheck,
    clearAgentDraft,
    startLiveSync: startAuditLiveSync,
    stopLiveSync: stopAuditLiveSync
  } = useMobilizerAuditStore(
    useShallow((s) => ({
      summary: s.summary,
      loading: s.loading,
      saving: s.saving,
      error: s.error,
      lastFetchedAt: s.lastFetchedAt,
      selectedAgentId: s.selectedAgentId,
      draftByAgent: s.draftByAgent,
      balancesByAgent: s.balancesByAgent,
      balancesLoadingByAgent: s.balancesLoadingByAgent,
      balancesErrorByAgent: s.balancesErrorByAgent,
      hydrate: s.hydrate,
      refresh: s.refresh,
      ensureAgentBalances: s.ensureAgentBalances,
      recordAudit: s.recordAudit,
      setSelectedAgentId: s.setSelectedAgentId,
      setCustomerCheck: s.setCustomerCheck,
      clearAgentDraft: s.clearAgentDraft,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync
    }))
  );

  const {
    customers,
    branches,
    loading: customersLoading,
    hydrate: hydrateCustomers,
    refresh: refreshCustomers,
    startLiveSync: startCustomersLiveSync,
    stopLiveSync: stopCustomersLiveSync
  } = useCustomersStore(
    useShallow((s) => ({
      customers: s.customers,
      branches: s.branches,
      loading: s.loading,
      hydrate: s.hydrate,
      refresh: s.refresh,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync
    }))
  );

  const {
    routes,
    hydrate: hydrateRoutes,
    refreshSilent: refreshRoutesSilent,
    startLiveSync: startRoutesLiveSync,
    stopLiveSync: stopRoutesLiveSync
  } = useRoutesStore(
    useShallow((s) => ({
      routes: s.routes,
      hydrate: s.hydrate,
      refreshSilent: s.refreshSilent,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync
    }))
  );

  const {
    dormantDays,
    dormantCustomers,
    zeroCollectionAgents,
    loading: riskLoading,
    setDormantDays,
    hydrate: hydrateRiskAlerts,
    refresh: refreshRiskAlerts
  } = useSusuRiskAlertsStore(
    useShallow((s) => ({
      dormantDays: s.dormantDays,
      dormantCustomers: s.dormantCustomers,
      zeroCollectionAgents: s.zeroCollectionAgents,
      loading: s.loading,
      setDormantDays: s.setDormantDays,
      hydrate: s.hydrate,
      refresh: s.refresh
    }))
  );

  // Local ephemeral UI state
  const [queueSearch, setQueueSearch] = useState("");
  const [queueBranchFilter, setQueueBranchFilter] = useState("");
  const [queueStatusFilter, setQueueStatusFilter] = useState<"all" | "overdue" | "due_soon" | "up_to_date">("all");
  const [customerSearch, setCustomerSearch] = useState("");
  const [routeFilter, setRouteFilter] = useState("");
  const [locationFilter, setLocationFilter] = useState("");
  const [checkFilter, setCheckFilter] = useState<CheckFilter>("risk_first");
  const [pageIndex, setPageIndex] = useState(0);
  const [historyScope, setHistoryScope] = useState<HistoryScope>("selected");

  // Modals for inspecting a customer on the spot without leaving the workspace
  const [statementCustomerId, setStatementCustomerId] = useState<string | null>(null);
  const [detailCustomerId, setDetailCustomerId] = useState<string | null>(null);

  // Submit form state
  const [auditDate, setAuditDate] = useState(todayIso);
  const [manualOverride, setManualOverride] = useState(false);
  const [customersVerifiedInput, setCustomersVerifiedInput] = useState("0");
  const [passbooksCheckedInput, setPassbooksCheckedInput] = useState("0");
  const [discrepancyFoundInput, setDiscrepancyFoundInput] = useState(false);
  const [notesInput, setNotesInput] = useState("");

  useEffect(() => {
    hydrateAudits();
    hydrateCustomers();
    hydrateRoutes();
    hydrateRiskAlerts();
    startAuditLiveSync();
    startCustomersLiveSync();
    startRoutesLiveSync();
    return () => {
      stopAuditLiveSync();
      stopCustomersLiveSync();
      stopRoutesLiveSync();
    };
  }, [
    hydrateAudits,
    hydrateCustomers,
    hydrateRoutes,
    hydrateRiskAlerts,
    startAuditLiveSync,
    startCustomersLiveSync,
    startRoutesLiveSync,
    stopAuditLiveSync,
    stopCustomersLiveSync,
    stopRoutesLiveSync
  ]);

  // Honor ?agent= query parameter when coming from dashboard prompt
  const queryAgentId = searchParams.get("agent")?.trim() ?? "";
  useEffect(() => {
    if (queryAgentId && queryAgentId !== selectedAgentId) {
      setSelectedAgentId(queryAgentId);
    }
  }, [queryAgentId, selectedAgentId, setSelectedAgentId]);

  const mobilizers = useMemo(() => summary?.mobilizers ?? [], [summary]);

  // Default to first priority mobilizer when roster loads and nothing valid is selected
  useEffect(() => {
    if (mobilizers.length === 0) return;
    if (selectedAgentId && mobilizers.some((m) => m.agentUserId === selectedAgentId)) {
      return;
    }
    setSelectedAgentId(mobilizers[0].agentUserId);
  }, [mobilizers, selectedAgentId, setSelectedAgentId]);

  const approvedCustomers = useMemo(
    () =>
      customers.filter((c) => c.status !== "rejected" && c.status !== "pending_activation"),
    [customers]
  );

  const dormantByCustomerId = useMemo(() => {
    const map = new Map<string, DormantSusuCustomerAlert>();
    for (const d of dormantCustomers) {
      map.set(d.customerId, d);
    }
    return map;
  }, [dormantCustomers]);

  const zeroTodayByAgentId = useMemo(() => {
    const map = new Map<string, (typeof zeroCollectionAgents)[number]>();
    for (const z of zeroCollectionAgents) {
      map.set(z.agentId, z);
    }
    return map;
  }, [zeroCollectionAgents]);

  const routeById = useMemo(() => new Map<string, FieldRoute>(routes.map((r) => [r.id, r])), [routes]);

  // Pre-compute counts per mobilizer for the left queue rail
  const agentStatsMap = useMemo(() => {
    const map = new Map<string, { total: number; active: number; dormant: number }>();
    for (const c of approvedCustomers) {
      const id = customerMobilizerId(c);
      if (!id) continue;
      let stats = map.get(id);
      if (!stats) {
        stats = { total: 0, active: 0, dormant: 0 };
        map.set(id, stats);
      }
      stats.total += 1;
      if (c.status === "active") stats.active += 1;
      if (dormantByCustomerId.has(c.id) || c.status === "dormant") stats.dormant += 1;
    }
    return map;
  }, [approvedCustomers, dormantByCustomerId]);

  const filteredQueue = useMemo(() => {
    let list = mobilizers;
    if (queueBranchFilter) {
      list = list.filter((m) => m.branchId === queueBranchFilter);
    }
    if (queueStatusFilter !== "all") {
      list = list.filter((m) => m.status === queueStatusFilter);
    }
    const q = queueSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (m) =>
          m.agentName.toLowerCase().includes(q) ||
          m.email.toLowerCase().includes(q) ||
          (m.branchName ?? "").toLowerCase().includes(q)
      );
    }
    return list;
  }, [mobilizers, queueBranchFilter, queueStatusFilter, queueSearch]);

  const selectedMobilizer = useMemo(
    () => mobilizers.find((m) => m.agentUserId === selectedAgentId) ?? mobilizers[0] ?? null,
    [mobilizers, selectedAgentId]
  );

  const activeAgentId = selectedMobilizer?.agentUserId ?? "";
  const activeDraft = useMemo(
    () => (activeAgentId ? draftByAgent[activeAgentId] ?? {} : {}),
    [activeAgentId, draftByAgent]
  );
  const activeBalances = activeAgentId ? balancesByAgent[activeAgentId] : undefined;
  const activeBalancesLoading = activeAgentId ? Boolean(balancesLoadingByAgent[activeAgentId]) : false;
  const activeBalancesError = activeAgentId ? balancesErrorByAgent[activeAgentId] ?? null : null;
  const balancesReady = activeBalances !== undefined;

  // Fetch exact live ledger balances for the selected mobilizer (customer bootstrap uses light mode without balances)
  useEffect(() => {
    if (!activeAgentId) return;
    void ensureAgentBalances(activeAgentId);
  }, [activeAgentId, ensureAgentBalances]);

  // Reset per-mobilizer filter/form state when switching mobilizers
  useEffect(() => {
    setCustomerSearch("");
    setRouteFilter("");
    setLocationFilter("");
    setCheckFilter("risk_first");
    setPageIndex(0);
    setManualOverride(false);
    setAuditDate(todayIso());
    setNotesInput("");
  }, [activeAgentId]);

  const mobilizerCustomers = useMemo(() => {
    if (!activeAgentId) return [];
    return approvedCustomers
      .filter((c) => customerMobilizerId(c) === activeAgentId)
      .map((c) => {
        const live = activeBalances?.[c.id];
        if (!live) return c;
        return {
          ...c,
          accountBalance: live.accountBalance,
          withdrawableBalance: live.withdrawableBalance,
          ...(live.lockedBalance != null ? { lockedBalance: live.lockedBalance } : {}),
          ...(live.loanReserveAmount != null ? { loanReserveAmount: live.loanReserveAmount } : {})
        };
      });
  }, [approvedCustomers, activeAgentId, activeBalances]);

  const mobilizerRoutes = useMemo(() => {
    if (!activeAgentId) return [];
    const byId = new Map<string, FieldRoute>();
    for (const r of routes) {
      if (r.assignedFieldAgentId === activeAgentId) {
        byId.set(r.id, r);
      }
    }
    for (const c of mobilizerCustomers) {
      if (c.routeId && routeById.has(c.routeId)) {
        byId.set(c.routeId, routeById.get(c.routeId)!);
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [activeAgentId, routes, mobilizerCustomers, routeById]);

  const { locationOptions, noLocationCount } = useMemo(() => {
    const map = new Map<string, { label: string; count: number }>();
    let missing = 0;
    for (const c of mobilizerCustomers) {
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
    return {
      locationOptions: Array.from(map.entries())
        .map(([value, info]) => ({ value, label: info.label, count: info.count }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      noLocationCount: missing
    };
  }, [mobilizerCustomers]);

  const noRouteCount = useMemo(
    () => mobilizerCustomers.filter((c) => !c.routeId).length,
    [mobilizerCustomers]
  );

  // Live snapshot metrics for the selected mobilizer
  const mobilizerSnapshot = useMemo(() => {
    let activeCount = 0;
    let dormantCount = 0;
    let totalBalance = 0;
    let totalDailyPlan = 0;
    for (const c of mobilizerCustomers) {
      if (c.status === "active") activeCount += 1;
      if (dormantByCustomerId.has(c.id) || c.status === "dormant") dormantCount += 1;
      totalBalance += Number(c.accountBalance ?? 0) || 0;
      totalDailyPlan += Number(c.dailyContributionAmount ?? 0) || 0;
    }
    return {
      total: mobilizerCustomers.length,
      activeCount,
      dormantCount,
      totalBalance,
      totalDailyPlan,
      zeroToday: activeAgentId ? zeroTodayByAgentId.get(activeAgentId) ?? null : null
    };
  }, [mobilizerCustomers, dormantByCustomerId, activeAgentId, zeroTodayByAgentId]);

  // Live checklist tally for the selected mobilizer
  const checklistTally = useMemo(() => {
    let matched = 0;
    let discrepancies = 0;
    let notMet = 0;
    let passbooksChecked = 0;
    let totalVariance = 0;
    const discrepancyDetails: string[] = [];

    for (const c of mobilizerCustomers) {
      const entry = activeDraft[c.id];
      if (!entry) continue;
      const pbBal = parsePassbookBalance(entry.passbookBalance);
      const sysBal = Number(c.accountBalance ?? 0) || 0;
      const variance = pbBal !== null ? pbBal - sysBal : null;

      if (entry.status === "matched") {
        matched += 1;
        passbooksChecked += 1;
      } else if (entry.status === "discrepancy") {
        discrepancies += 1;
        passbooksChecked += 1;
        if (variance !== null) {
          totalVariance += variance;
        }
        const acct = c.accountNumber ? ` (${c.accountNumber})` : "";
        const varText =
          variance !== null
            ? ` [Sys GHS ${formatAccountAmount(sysBal)} vs Passbook GHS ${formatAccountAmount(pbBal!)} = ${variance >= 0 ? "+" : ""}${formatAccountAmount(variance)}]`
            : "";
        const noteText = entry.note.trim() ? ` — ${entry.note.trim()}` : "";
        discrepancyDetails.push(`${c.fullName}${acct}${varText}${noteText}`);
      } else if (entry.status === "not_met") {
        notMet += 1;
      } else if (pbBal !== null) {
        passbooksChecked += 1;
      }
    }

    const customersVerified = matched + discrepancies;
    const checkedTotal = matched + discrepancies + notMet;
    const remaining = Math.max(0, mobilizerCustomers.length - checkedTotal);

    return {
      matched,
      discrepancies,
      notMet,
      customersVerified,
      passbooksChecked,
      checkedTotal,
      remaining,
      totalVariance,
      discrepancyDetails
    };
  }, [mobilizerCustomers, activeDraft]);

  // Keep form inputs synced with checklist unless coordinator manually edits counts
  useEffect(() => {
    if (manualOverride) return;
    setCustomersVerifiedInput(String(checklistTally.customersVerified));
    setPassbooksCheckedInput(String(checklistTally.passbooksChecked));
    setDiscrepancyFoundInput(checklistTally.discrepancies > 0);
  }, [
    manualOverride,
    checklistTally.customersVerified,
    checklistTally.passbooksChecked,
    checklistTally.discrepancies
  ]);

  const filteredCustomers = useMemo(() => {
    let rows = mobilizerCustomers;
    if (routeFilter) {
      rows =
        routeFilter === NO_ROUTE_FILTER
          ? rows.filter((c) => !c.routeId)
          : rows.filter((c) => c.routeId === routeFilter);
    }
    if (locationFilter) {
      rows =
        locationFilter === NO_LOCATION_FILTER
          ? rows.filter((c) => !(c.location ?? "").trim())
          : rows.filter((c) => (c.location ?? "").trim().toLowerCase() === locationFilter);
    }
    if (checkFilter === "pending") {
      rows = rows.filter((c) => (activeDraft[c.id]?.status ?? "pending") === "pending");
    } else if (checkFilter === "matched") {
      rows = rows.filter((c) => activeDraft[c.id]?.status === "matched");
    } else if (checkFilter === "discrepancy") {
      rows = rows.filter((c) => activeDraft[c.id]?.status === "discrepancy");
    } else if (checkFilter === "not_met") {
      rows = rows.filter((c) => activeDraft[c.id]?.status === "not_met");
    }

    rows = filterRowsBySearch(rows, customerSearch, [
      "fullName",
      "phone",
      "accountNumber",
      "location",
      "houseNumber",
      "idCardNumber"
    ] as (keyof Customer)[]);

    if (checkFilter === "risk_first") {
      rows = [...rows].sort((a, b) => {
        const aDisc = activeDraft[a.id]?.status === "discrepancy" ? 1 : 0;
        const bDisc = activeDraft[b.id]?.status === "discrepancy" ? 1 : 0;
        if (aDisc !== bDisc) return bDisc - aDisc;
        const aDorm = dormantByCustomerId.get(a.id)?.daysInactive ?? (a.status === "dormant" ? 1 : 0);
        const bDorm = dormantByCustomerId.get(b.id)?.daysInactive ?? (b.status === "dormant" ? 1 : 0);
        if (aDorm !== bDorm) return bDorm - aDorm;
        return a.fullName.localeCompare(b.fullName);
      });
    } else {
      rows = [...rows].sort((a, b) => a.fullName.localeCompare(b.fullName));
    }

    return rows;
  }, [
    mobilizerCustomers,
    routeFilter,
    locationFilter,
    checkFilter,
    customerSearch,
    activeDraft,
    dormantByCustomerId
  ]);

  useEffect(() => {
    setPageIndex(0);
  }, [routeFilter, locationFilter, checkFilter, customerSearch]);

  const totalPages = Math.max(1, Math.ceil(filteredCustomers.length / PAGE_SIZE));
  const safePageIndex = Math.min(pageIndex, totalPages - 1);
  const pageStart = safePageIndex * PAGE_SIZE;
  const visibleCustomers = useMemo(
    () => filteredCustomers.slice(pageStart, pageStart + PAGE_SIZE),
    [filteredCustomers, pageStart]
  );
  const showingFrom = filteredCustomers.length === 0 ? 0 : pageStart + 1;
  const showingTo = pageStart + visibleCustomers.length;
  const remainingAfterPage = Math.max(0, filteredCustomers.length - showingTo);
  const nextBatchCount = Math.min(PAGE_SIZE, remainingAfterPage);

  const detailCustomer = useMemo(
    () => (detailCustomerId ? customers.find((c) => c.id === detailCustomerId) ?? null : null),
    [customers, detailCustomerId]
  );
  const statementCustomer = useMemo(
    () => (statementCustomerId ? customers.find((c) => c.id === statementCustomerId) ?? null : null),
    [customers, statementCustomerId]
  );

  const recentDiscrepancyCount = useMemo(
    () => (summary?.recentAudits ?? []).filter((r) => r.discrepancyFound).length,
    [summary]
  );

  const visibleHistory = useMemo(() => {
    const all = summary?.recentAudits ?? [];
    if (historyScope === "discrepancies") {
      return all.filter((r) => r.discrepancyFound);
    }
    if (historyScope === "selected" && activeAgentId) {
      return all.filter((r) => r.agentUserId === activeAgentId);
    }
    return all;
  }, [summary, historyScope, activeAgentId]);

  function handleSelectMobilizer(agentId: string) {
    setSelectedAgentId(agentId);
    if (searchParams.get("agent") !== agentId) {
      const next = new URLSearchParams(searchParams);
      next.set("agent", agentId);
      setSearchParams(next, { replace: true });
    }
  }

  function handleToggleCheckStatus(customerId: string, nextStatus: AuditCheckStatus) {
    if (!activeAgentId) return;
    const current = activeDraft[customerId]?.status ?? "pending";
    setCustomerCheck(activeAgentId, customerId, {
      status: current === nextStatus ? "pending" : nextStatus
    });
  }

  function buildSheetOptions(): {
    companyName?: string;
    coordinatorName?: string;
    mobilizerName: string;
    branchName?: string;
    auditDate: string;
    scopeNote?: string;
    rows: FieldAuditSheetRow[];
  } | null {
    if (!selectedMobilizer) return null;
    const scopeParts: string[] = [];
    if (routeFilter) {
      if (routeFilter === NO_ROUTE_FILTER) scopeParts.push("No route");
      else {
        const r = routeById.get(routeFilter);
        if (r) scopeParts.push(r.name);
      }
    }
    if (locationFilter) {
      if (locationFilter === NO_LOCATION_FILTER) scopeParts.push("No location");
      else {
        const l = locationOptions.find((x) => x.value === locationFilter);
        if (l) scopeParts.push(l.label);
      }
    }
    const rows: FieldAuditSheetRow[] = filteredCustomers.map((c) => ({
      customer: c,
      routeName: c.routeId ? routeById.get(c.routeId)?.name : undefined,
      dormant: dormantByCustomerId.get(c.id),
      check: activeDraft[c.id]
    }));
    return {
      companyName: companyName || user?.tenantName,
      coordinatorName: displayName || user?.fullName || user?.email,
      mobilizerName: selectedMobilizer.agentName,
      branchName: selectedMobilizer.branchName ?? undefined,
      auditDate,
      scopeNote: scopeParts.length > 0 ? scopeParts.join(" · ") : undefined,
      rows
    };
  }

  function handlePrintSheet() {
    const opts = buildSheetOptions();
    if (!opts) return;
    try {
      printFieldAuditSheet(opts);
    } catch (err) {
      showToast(toUserFacingError(err, "Could not print field audit sheet"), "error");
    }
  }

  function handleDownloadCsv() {
    const opts = buildSheetOptions();
    if (!opts || opts.rows.length === 0) {
      showToast("No customers in the current view to export", "info");
      return;
    }
    downloadFieldAuditCsv(opts);
    showToast(
      `Exported ${opts.rows.length.toLocaleString()} customer${opts.rows.length === 1 ? "" : "s"} for ${opts.mobilizerName}`,
      "success"
    );
  }

  function buildAutoChecklistSummary(): string {
    const lines: string[] = [];
    lines.push(
      `Checklist: ${checklistTally.matched} matched, ${checklistTally.discrepancies} discrepancy, ${checklistTally.notMet} not met (out of ${mobilizerCustomers.length} assigned).`
    );
    if (checklistTally.discrepancyDetails.length > 0) {
      lines.push("Discrepancies:");
      for (const detail of checklistTally.discrepancyDetails) {
        lines.push(`- ${detail}`);
      }
    }
    return lines.join("\n").slice(0, 1950);
  }

  function handleInsertChecklistNotes() {
    const autoText = buildAutoChecklistSummary();
    setNotesInput((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return autoText;
      return `${trimmed}\n\n${autoText}`.slice(0, 2000);
    });
  }

  async function handleSubmitAudit(event: FormEvent) {
    event.preventDefault();
    if (!selectedMobilizer) return;

    const custCount = Math.max(0, Math.floor(Number(customersVerifiedInput) || 0));
    const bookCount = Math.max(0, Math.floor(Number(passbooksCheckedInput) || 0));
    let finalNotes = notesInput.trim();
    if (!finalNotes && checklistTally.checkedTotal > 0) {
      finalNotes = buildAutoChecklistSummary();
    }

    try {
      await recordAudit({
        agentUserId: selectedMobilizer.agentUserId,
        auditDate,
        customersVerified: custCount,
        passbooksChecked: bookCount,
        discrepancyFound: discrepancyFoundInput,
        notes: finalNotes || undefined
      });
      setNotesInput("");
      setManualOverride(false);
      showToast(
        discrepancyFoundInput
          ? `Field audit saved for ${selectedMobilizer.agentName} — discrepancy alert sent to Admin & Auditor`
          : `Field audit completed for ${selectedMobilizer.agentName}`,
        discrepancyFoundInput ? "info" : "success"
      );
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to save mobilizer field audit"), "error");
    }
  }

  function handleRefreshAll() {
    const tasks: Promise<unknown>[] = [
      refreshAudits(),
      refreshCustomers(),
      refreshRoutesSilent(),
      refreshRiskAlerts()
    ];
    if (activeAgentId) {
      tasks.push(ensureAgentBalances(activeAgentId, { force: true }));
    }
    void Promise.allSettled(tasks).then(() =>
      showToast("Field audit workspace refreshed", "success")
    );
  }

  function goToPage(nextPage: number) {
    setPageIndex(Math.max(0, Math.min(nextPage, totalPages - 1)));
    const el = checklistTopRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.top < 0) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }

  const cadenceLabel = summary?.cadence === "monthly" ? "Monthly (30d)" : "Weekly (7d)";
  const updatedLabel = lastFetchedAt
    ? `Updated ${new Date(lastFetchedAt).toLocaleTimeString()}`
    : "Loading audit schedule…";
  const initialLoading = auditLoading && summary == null;

  return (
    <div className="field-audit-page">
      <header className="agents-page__header field-audit-header">
        <div>
          <div className="field-audit-eyebrow">
            <span className="mobilizer-audit-cadence">{cadenceLabel} audit schedule</span>
            <span className="muted">{updatedLabel}</span>
          </div>
          <h2>Coordinator Field Audit Workspace</h2>
          <p className="muted">
            Everything needed to accompany mobilizers on route — inspect assigned customers,
            system balances, Susu passbooks, dormant alerts, verify physical passbooks, print
            clipboard sheets, and log field audit findings in one place.
          </p>
        </div>
        <div className="agents-page__header-actions">
          <button
            type="button"
            className="button secondary"
            disabled={auditLoading || customersLoading}
            onClick={handleRefreshAll}
          >
            {auditLoading || customersLoading ? "Refreshing…" : "↻ Refresh data"}
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={!selectedMobilizer || (activeBalancesLoading && !balancesReady)}
            onClick={handlePrintSheet}
          >
            Print audit sheet
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={
              !selectedMobilizer ||
              filteredCustomers.length === 0 ||
              (activeBalancesLoading && !balancesReady)
            }
            onClick={handleDownloadCsv}
          >
            Download CSV
          </button>
        </div>
      </header>

      {auditError ? (
        <p className="customers-card-error" role="alert">
          {auditError}
        </p>
      ) : null}

      <section className="kpi-grid field-audit-kpis" aria-label="Field audit overview">
        <article className="kpi-card kpi-card--warning">
          <span className="kpi-label">Overdue mobilizers</span>
          <p className="kpi-value">{initialLoading ? "…" : summary?.overdueCount ?? 0}</p>
          <p className="kpi-meta muted">Never audited or past {cadenceLabel.toLowerCase()}</p>
        </article>
        <article className="kpi-card kpi-card--primary">
          <span className="kpi-label">Due soon</span>
          <p className="kpi-value">{initialLoading ? "…" : summary?.dueSoonCount ?? 0}</p>
          <p className="kpi-meta muted">Schedule joint route visit</p>
        </article>
        <article className="kpi-card kpi-card--success">
          <span className="kpi-label">Up to date</span>
          <p className="kpi-value">{initialLoading ? "…" : summary?.upToDateCount ?? 0}</p>
          <p className="kpi-meta muted">
            Of {summary?.totalMobilizers ?? 0} active mobilizers
          </p>
        </article>
        <article className="kpi-card kpi-card--purple">
          <span className="kpi-label">Discrepancies logged</span>
          <p className="kpi-value">{initialLoading ? "…" : recentDiscrepancyCount}</p>
          <p className="kpi-meta muted">
            Across {summary?.recentAudits.length ?? 0} recorded field audits
          </p>
        </article>
      </section>

      {initialLoading ? (
        <section className="card">
          <p className="muted">Loading mobilizer field audit workspace…</p>
        </section>
      ) : mobilizers.length === 0 ? (
        <section className="card">
          <h3>No active mobilizers found</h3>
          <p className="muted">
            Once active field agents / mobilizers are registered in this branch scope, they will
            appear here with their customer rosters and field audit schedules.
          </p>
        </section>
      ) : (
        <div className="field-audit-layout">
          {/* Left Queue Rail: All mobilizers sorted by priority */}
          <aside className="card field-audit-rail" aria-label="Mobilizer audit queue">
            <div className="field-audit-rail__head">
              <h3>Mobilizer queue ({filteredQueue.length})</h3>
              <p className="muted">Overdue &amp; never-audited mobilizers appear first.</p>
            </div>

            <div className="field-audit-rail__filters">
              <input
                type="search"
                className="field-audit-rail__search"
                value={queueSearch}
                onChange={(e) => setQueueSearch(e.target.value)}
                placeholder="Search mobilizer or branch…"
                aria-label="Search mobilizer"
              />
              {branches.length > 1 ? (
                <select
                  value={queueBranchFilter}
                  onChange={(e) => setQueueBranchFilter(e.target.value)}
                  aria-label="Filter queue by branch"
                >
                  <option value="">All branches</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              ) : null}
              <div className="field-audit-rail__pills" role="tablist" aria-label="Filter by audit status">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "overdue", label: `Overdue (${summary?.overdueCount ?? 0})` },
                    { id: "due_soon", label: `Due (${summary?.dueSoonCount ?? 0})` },
                    { id: "up_to_date", label: "OK" }
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={queueStatusFilter === tab.id}
                    className={`statements-filter-pill${
                      queueStatusFilter === tab.id ? " statements-filter-pill--active" : ""
                    }`}
                    onClick={() => setQueueStatusFilter(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <ul className="field-audit-queue">
              {filteredQueue.length === 0 ? (
                <li className="muted field-audit-queue__empty">
                  No mobilizers match this filter.
                </li>
              ) : (
                filteredQueue.map((item) => {
                  const selected = item.agentUserId === activeAgentId;
                  const counts = agentStatsMap.get(item.agentUserId) ?? {
                    total: 0,
                    active: 0,
                    dormant: 0
                  };
                  const draftCount = Object.values(draftByAgent[item.agentUserId] ?? {}).filter(
                    (c) => c.status !== "pending"
                  ).length;
                  const zeroToday = zeroTodayByAgentId.has(item.agentUserId);
                  return (
                    <li key={item.agentUserId}>
                      <button
                        type="button"
                        className={`field-audit-queue__item${selected ? " is-selected" : ""}`}
                        onClick={() => handleSelectMobilizer(item.agentUserId)}
                      >
                        <div className="field-audit-queue__row-top">
                          <strong>{item.agentName}</strong>
                          <span
                            className={`mobilizer-audit-status mobilizer-audit-status--${item.status}`}
                          >
                            {item.status === "overdue"
                              ? item.lastAuditDate == null
                                ? "Never"
                                : `${item.daysSinceLastAudit ?? 0}d`
                              : item.status === "due_soon"
                                ? `Due ${item.daysUntilNextAudit ?? 0}d`
                                : "OK"}
                          </span>
                        </div>
                        <div className="field-audit-queue__meta muted">
                          {item.branchName ? `${item.branchName} · ` : ""}
                          {counts.total.toLocaleString()} customers
                          {counts.dormant > 0 ? ` · ${counts.dormant} dormant` : ""}
                        </div>
                        <div className="field-audit-queue__badges">
                          {zeroToday ? (
                            <span className="field-audit-tag field-audit-tag--warn">
                              GHS 0 today
                            </span>
                          ) : null}
                          {item.lastDiscrepancyFound ? (
                            <span className="field-audit-tag field-audit-tag--danger">
                              Last audit had discrepancy
                            </span>
                          ) : null}
                          {draftCount > 0 ? (
                            <span className="field-audit-tag field-audit-tag--primary">
                              {draftCount} checked in session
                            </span>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
          </aside>

          {/* Main Audit Bench */}
          <div className="field-audit-main">
            {selectedMobilizer ? (
              <>
                {/* Mobilizer Briefing & Risk Snapshot */}
                <section className="card field-audit-briefing">
                  <div className="field-audit-briefing__head">
                    <div>
                      <div className="field-audit-briefing__title-row">
                        <h3>{selectedMobilizer.agentName}</h3>
                        <span
                          className={`mobilizer-audit-status mobilizer-audit-status--${selectedMobilizer.status}`}
                        >
                          {statusBadgeLabel(selectedMobilizer)}
                        </span>
                      </div>
                      <p className="muted field-audit-briefing__sub">
                        {selectedMobilizer.branchName ?? "Branch unassigned"}
                        {selectedMobilizer.email ? ` · ${selectedMobilizer.email}` : ""} ·{" "}
                        {selectedMobilizer.lastAuditDate
                          ? `Last audited ${selectedMobilizer.lastAuditDate}${
                              selectedMobilizer.lastAuditedByName
                                ? ` by ${selectedMobilizer.lastAuditedByName}`
                                : ""
                            }`
                          : "Never audited yet"}{" "}
                        · Next due {selectedMobilizer.nextDueDate}
                      </p>
                    </div>
                    <div className="field-audit-briefing__actions">
                      <button
                        type="button"
                        className="button primary"
                        onClick={() =>
                          submitPanelRef.current?.scrollIntoView({
                            behavior: "smooth",
                            block: "start"
                          })
                        }
                      >
                        Complete &amp; save audit
                      </button>
                    </div>
                  </div>

                  {mobilizerSnapshot.zeroToday || selectedMobilizer.lastDiscrepancyFound ? (
                    <div className="field-audit-alerts">
                      {mobilizerSnapshot.zeroToday ? (
                        <div className="field-audit-alert field-audit-alert--warn">
                          <strong>Zero collections recorded today:</strong>{" "}
                          {mobilizerSnapshot.zeroToday.activeCustomerCount} active customer
                          {mobilizerSnapshot.zeroToday.activeCustomerCount === 1 ? "" : "s"} with
                          expected daily target GHS{" "}
                          {formatAccountAmount(mobilizerSnapshot.zeroToday.expectedDailyTarget)} —
                          verify passbooks for unrecorded cash.
                        </div>
                      ) : null}
                      {selectedMobilizer.lastDiscrepancyFound ? (
                        <div className="field-audit-alert field-audit-alert--danger">
                          <strong>Prior discrepancy flagged:</strong> The last field audit on{" "}
                          {selectedMobilizer.lastAuditDate} recorded a discrepancy. Double-check
                          affected customers in the audit history below.
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="field-audit-snapshot-grid">
                    <div className="field-audit-stat">
                      <span>Assigned customers</span>
                      <strong>{mobilizerSnapshot.total.toLocaleString()}</strong>
                      <small className="muted">
                        {mobilizerSnapshot.activeCount.toLocaleString()} active
                      </small>
                    </div>
                    <div className="field-audit-stat">
                      <span>Total system balances</span>
                      <strong>
                        {activeBalancesLoading && !balancesReady
                          ? "Loading…"
                          : `GHS ${formatAccountAmount(mobilizerSnapshot.totalBalance)}`}
                      </strong>
                      <small className="muted">
                        {activeBalancesError
                          ? activeBalancesError
                          : activeBalancesLoading && !balancesReady
                            ? "Fetching live ledger balances…"
                            : "Live ledger balances across assigned accounts"}
                      </small>
                    </div>
                    <div className="field-audit-stat">
                      <span>Daily Susu plan</span>
                      <strong>GHS {formatAccountAmount(mobilizerSnapshot.totalDailyPlan)}</strong>
                      <small className="muted">Expected daily collection</small>
                    </div>
                    <div className="field-audit-stat">
                      <span>Dormant alerts ({dormantDays}d+)</span>
                      <strong
                        className={
                          mobilizerSnapshot.dormantCount > 0 ? "field-audit-stat__warn" : undefined
                        }
                      >
                        {mobilizerSnapshot.dormantCount.toLocaleString()}
                      </strong>
                      <div className="field-audit-dormant-days">
                        {[7, 14, 30].map((d) => (
                          <button
                            key={d}
                            type="button"
                            className={`field-audit-mini-pill${dormantDays === d ? " is-active" : ""}`}
                            disabled={riskLoading}
                            onClick={() => setDormantDays(d)}
                          >
                            {d}d
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {mobilizerRoutes.length > 0 ? (
                    <div className="field-audit-routes">
                      <span className="muted">Assigned routes &amp; territories:</span>
                      <div className="field-audit-route-chips">
                        {mobilizerRoutes.map((route) => (
                          <button
                            key={route.id}
                            type="button"
                            className={`field-audit-route-chip${
                              routeFilter === route.id ? " is-active" : ""
                            }`}
                            onClick={() =>
                              setRouteFilter((cur) => (cur === route.id ? "" : route.id))
                            }
                            title="Click to filter checklist to this route"
                          >
                            <strong>{route.name}</strong>
                            <span>
                              {route.area}
                              {route.communities?.length
                                ? ` · ${route.communities.slice(0, 3).join(", ")}${
                                    route.communities.length > 3 ? "…" : ""
                                  }`
                                : ""}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </section>

                {/* Live Verification Progress & Customer Checklist */}
                <section className="card field-audit-checklist" ref={checklistTopRef}>
                  <div className="field-audit-checklist__head">
                    <div>
                      <h3>Field passbook verification checklist</h3>
                      <p className="muted">
                        Verify each customer&apos;s physical passbook against the system balance.
                        Click <strong>Passbook</strong> on any row to inspect full ledger entries
                        and daily Susu boxes.
                      </p>
                    </div>
                    {checklistTally.checkedTotal > 0 ? (
                      <button
                        type="button"
                        className="button secondary button--sm"
                        onClick={() => {
                          clearAgentDraft(activeAgentId);
                          setManualOverride(false);
                          showToast("Cleared checklist marks for this mobilizer", "info");
                        }}
                      >
                        Reset checklist
                      </button>
                    ) : null}
                  </div>

                  {/* Live Session Tally Strip */}
                  <div className="field-audit-tally">
                    <div className="field-audit-tally__item">
                      <span>Matched</span>
                      <strong className="field-audit-num--ok">{checklistTally.matched}</strong>
                    </div>
                    <div className="field-audit-tally__item">
                      <span>Discrepancies</span>
                      <strong
                        className={
                          checklistTally.discrepancies > 0 ? "field-audit-num--danger" : undefined
                        }
                      >
                        {checklistTally.discrepancies}
                      </strong>
                    </div>
                    <div className="field-audit-tally__item">
                      <span>Not met</span>
                      <strong>{checklistTally.notMet}</strong>
                    </div>
                    <div className="field-audit-tally__item">
                      <span>Remaining</span>
                      <strong>{checklistTally.remaining}</strong>
                    </div>
                    <div className="field-audit-tally__item">
                      <span>Net variance</span>
                      <strong
                        className={
                          Math.abs(checklistTally.totalVariance) >= 0.01
                            ? "field-audit-num--danger"
                            : undefined
                        }
                      >
                        {checklistTally.totalVariance >= 0 ? "+" : ""}GHS{" "}
                        {formatAccountAmount(checklistTally.totalVariance)}
                      </strong>
                    </div>
                  </div>

                  {/* Checklist Filters */}
                  <div className="customers-filters field-audit-filters">
                    <label className="field customers-filters__field">
                      <span>Search customer</span>
                      <input
                        type="search"
                        value={customerSearch}
                        onChange={(e) => setCustomerSearch(e.target.value)}
                        placeholder="Name, phone, account, location…"
                      />
                    </label>

                    <label className="field customers-filters__field">
                      <span>Route</span>
                      <select value={routeFilter} onChange={(e) => setRouteFilter(e.target.value)}>
                        <option value="">All routes</option>
                        {mobilizerRoutes.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name} ({r.area})
                          </option>
                        ))}
                        {noRouteCount > 0 ? (
                          <option value={NO_ROUTE_FILTER}>No route ({noRouteCount})</option>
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
                            {loc.label} ({loc.count})
                          </option>
                        ))}
                        {noLocationCount > 0 ? (
                          <option value={NO_LOCATION_FILTER}>
                            No location ({noLocationCount})
                          </option>
                        ) : null}
                      </select>
                    </label>

                    <label className="field customers-filters__field">
                      <span>View / status</span>
                      <select
                        value={checkFilter}
                        onChange={(e) => setCheckFilter(e.target.value as CheckFilter)}
                      >
                        <option value="risk_first">Risk / Dormant first</option>
                        <option value="all">All alphabetically</option>
                        <option value="pending">Pending check only</option>
                        <option value="matched">Matched only ({checklistTally.matched})</option>
                        <option value="discrepancy">
                          Discrepancies only ({checklistTally.discrepancies})
                        </option>
                        <option value="not_met">Not met only ({checklistTally.notMet})</option>
                      </select>
                    </label>
                  </div>

                  <div className="field-audit-table-meta">
                    <span className="customers-table-count">
                      {filteredCustomers.length === 0
                        ? `0 of ${mobilizerCustomers.length.toLocaleString()} assigned customers`
                        : `Showing ${showingFrom.toLocaleString()}–${showingTo.toLocaleString()} of ${filteredCustomers.length.toLocaleString()} customers`}
                    </span>
                  </div>

                  {/* Checklist Rows */}
                  <div className="admin-table-scroll">
                    <table className="admin-table field-audit-table">
                      <thead>
                        <tr>
                          <th>Customer &amp; Location</th>
                          <th>Account &amp; Plan</th>
                          <th className="field-audit-num-col">System Balance</th>
                          <th>Passbook Balance &amp; Variance</th>
                          <th>Verification &amp; Note</th>
                          <th>Inspect</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleCustomers.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="admin-table-empty">
                              {mobilizerCustomers.length === 0
                                ? "No approved customers are currently assigned to this mobilizer."
                                : "No customers match your current filters."}
                            </td>
                          </tr>
                        ) : (
                          visibleCustomers.map((customer) => {
                            const check: CustomerAuditCheck | undefined = activeDraft[customer.id];
                            const status: AuditCheckStatus = check?.status ?? "pending";
                            const dormant = dormantByCustomerId.get(customer.id);
                            const routeName = customer.routeId
                              ? routeById.get(customer.routeId)?.name
                              : undefined;
                            const sysBal = Number(customer.accountBalance ?? 0) || 0;
                            const pbBal = parsePassbookBalance(check?.passbookBalance);
                            const variance = balancesReady && pbBal !== null ? pbBal - sysBal : null;
                            const hasVariance = variance !== null && Math.abs(variance) >= 0.01;

                            return (
                              <tr
                                key={customer.id}
                                className={`field-audit-row field-audit-row--${status}${
                                  dormant ? " is-dormant" : ""
                                }`}
                              >
                                <td>
                                  <div className="customers-table-name">
                                    <strong>{customer.fullName}</strong>
                                    {customer.phone ? (
                                      <a
                                        href={`tel:${customer.phone}`}
                                        className="field-audit-phone"
                                      >
                                        {customer.phone}
                                      </a>
                                    ) : (
                                      <small>No phone</small>
                                    )}
                                    <small>
                                      {customer.location?.trim() || "No location"}
                                      {customer.houseNumber?.trim()
                                        ? ` · ${customer.houseNumber.trim()}`
                                        : ""}
                                      {routeName ? ` · ${routeName}` : ""}
                                    </small>
                                    {dormant ? (
                                      <span className="field-audit-tag field-audit-tag--warn">
                                        {dormant.daysInactive}d inactive
                                        {dormant.lastContributionAt
                                          ? ` (last ${new Date(
                                              dormant.lastContributionAt
                                            ).toLocaleDateString()})`
                                          : " (no contribution)"}
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td>
                                  <div>
                                    <span>{customer.accountNumber ?? "—"}</span>
                                    <small className="customers-table-sub">
                                      {customer.accountType?.replace(/_/g, " ") ?? "—"}
                                    </small>
                                    <small className="customers-table-sub">
                                      Daily: GHS {formatAccountAmount(customer.dailyContributionAmount)}
                                    </small>
                                  </div>
                                </td>
                                <td className="field-audit-num-col">
                                  {activeBalancesLoading && !balancesReady ? (
                                    <span className="muted">Loading…</span>
                                  ) : (
                                    <>
                                      <strong>GHS {formatAccountAmount(sysBal)}</strong>
                                      {customer.withdrawableBalance != null ? (
                                        <small className="customers-table-sub">
                                          Avail: {formatAccountAmount(customer.withdrawableBalance)}
                                        </small>
                                      ) : null}
                                    </>
                                  )}
                                </td>
                                <td>
                                  <div className="field-audit-passbook-cell">
                                    <input
                                      type="number"
                                      step="0.01"
                                      inputMode="decimal"
                                      className="field-audit-balance-input"
                                      placeholder="Passbook GHS"
                                      aria-label={`Passbook balance for ${customer.fullName}`}
                                      value={check?.passbookBalance ?? ""}
                                      onChange={(e) =>
                                        setCustomerCheck(activeAgentId, customer.id, {
                                          passbookBalance: e.target.value
                                        })
                                      }
                                    />
                                    {variance !== null ? (
                                      <span
                                        className={`field-audit-variance${
                                          hasVariance ? " is-mismatch" : " is-match"
                                        }`}
                                      >
                                        {hasVariance
                                          ? `Diff: ${variance >= 0 ? "+" : ""}GHS ${formatAccountAmount(variance)}`
                                          : "Exact match"}
                                      </span>
                                    ) : null}
                                  </div>
                                </td>
                                <td>
                                  <div className="field-audit-verify-cell">
                                    <div
                                      className="field-audit-status-btns"
                                      role="group"
                                      aria-label={`Audit status for ${customer.fullName}`}
                                    >
                                      <button
                                        type="button"
                                        className={`field-audit-btn field-audit-btn--match${
                                          status === "matched" ? " is-active" : ""
                                        }`}
                                        onClick={() =>
                                          handleToggleCheckStatus(customer.id, "matched")
                                        }
                                      >
                                        Match
                                      </button>
                                      <button
                                        type="button"
                                        className={`field-audit-btn field-audit-btn--issue${
                                          status === "discrepancy" ? " is-active" : ""
                                        }`}
                                        onClick={() =>
                                          handleToggleCheckStatus(customer.id, "discrepancy")
                                        }
                                      >
                                        Discrepancy
                                      </button>
                                      <button
                                        type="button"
                                        className={`field-audit-btn field-audit-btn--absent${
                                          status === "not_met" ? " is-active" : ""
                                        }`}
                                        onClick={() =>
                                          handleToggleCheckStatus(customer.id, "not_met")
                                        }
                                      >
                                        Not met
                                      </button>
                                    </div>
                                    <input
                                      type="text"
                                      className="field-audit-note-input"
                                      placeholder="Quick note (optional)…"
                                      maxLength={160}
                                      aria-label={`Audit note for ${customer.fullName}`}
                                      value={check?.note ?? ""}
                                      onChange={(e) =>
                                        setCustomerCheck(activeAgentId, customer.id, {
                                          note: e.target.value
                                        })
                                      }
                                    />
                                  </div>
                                </td>
                                <td>
                                  <div className="field-audit-inspect-btns">
                                    <button
                                      type="button"
                                      className="button secondary button--sm"
                                      onClick={() => setStatementCustomerId(customer.id)}
                                    >
                                      Passbook
                                    </button>
                                    <button
                                      type="button"
                                      className="button secondary button--sm"
                                      onClick={() => setDetailCustomerId(customer.id)}
                                    >
                                      Details
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>

                  {filteredCustomers.length > PAGE_SIZE ? (
                    <div
                      className="customers-pagination"
                      role="navigation"
                      aria-label="Audit checklist pagination"
                    >
                      <span className="customers-pagination__info muted">
                        Showing {showingFrom.toLocaleString()}–{showingTo.toLocaleString()} of{" "}
                        {filteredCustomers.length.toLocaleString()} · Page{" "}
                        {(safePageIndex + 1).toLocaleString()} of {totalPages.toLocaleString()}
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
                </section>

                {/* Submit Joint Field Audit Form */}
                <section className="card field-audit-submit" ref={submitPanelRef}>
                  <div className="field-audit-submit__head">
                    <div>
                      <h3>Log &amp; complete field audit · {selectedMobilizer.agentName}</h3>
                      <p className="muted">
                        Counts sync automatically from your checklist above — or adjust them if you
                        also checked passbooks on a printed sheet.
                      </p>
                    </div>
                    <div className="field-audit-submit__tools">
                      {manualOverride ? (
                        <button
                          type="button"
                          className="button secondary button--sm"
                          onClick={() => setManualOverride(false)}
                        >
                          Sync from checklist
                        </button>
                      ) : null}
                      {checklistTally.checkedTotal > 0 ? (
                        <button
                          type="button"
                          className="button secondary button--sm"
                          onClick={handleInsertChecklistNotes}
                        >
                          Insert checklist summary into notes
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <form className="stack-form" onSubmit={(e) => void handleSubmitAudit(e)}>
                    <div className="field-audit-submit__grid">
                      <label className="field">
                        <span>Audit date</span>
                        <input
                          type="date"
                          required
                          max={todayIso()}
                          value={auditDate}
                          onChange={(e) => setAuditDate(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span>Customers visited / verified</span>
                        <input
                          type="number"
                          min={0}
                          max={5000}
                          required
                          value={customersVerifiedInput}
                          onChange={(e) => {
                            setManualOverride(true);
                            setCustomersVerifiedInput(e.target.value);
                          }}
                        />
                      </label>
                      <label className="field">
                        <span>Passbooks checked</span>
                        <input
                          type="number"
                          min={0}
                          max={5000}
                          required
                          value={passbooksCheckedInput}
                          onChange={(e) => {
                            setManualOverride(true);
                            setPassbooksCheckedInput(e.target.value);
                          }}
                        />
                      </label>
                    </div>

                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={discrepancyFoundInput}
                        onChange={(e) => {
                          setManualOverride(true);
                          setDiscrepancyFoundInput(e.target.checked);
                        }}
                      />
                      <span>
                        <strong>Discrepancy / missing collection found</strong> (immediately alerts
                        Admin &amp; Auditor and logs a high-risk audit entry)
                      </span>
                    </label>

                    <label className="field">
                      <span>Field observations &amp; discrepancy findings</span>
                      <textarea
                        rows={4}
                        maxLength={2000}
                        value={notesInput}
                        onChange={(e) => setNotesInput(e.target.value)}
                        placeholder="Summarize communities visited, passbook matches, or exact customers & amounts with discrepancies…"
                      />
                    </label>

                    <div className="form-actions">
                      <button type="submit" className="button primary" disabled={saving}>
                        {saving ? "Saving field audit…" : "Save & complete field audit"}
                      </button>
                    </div>
                  </form>
                </section>
              </>
            ) : null}

            {/* Audit History Trail */}
            <section className="card field-audit-history">
              <div className="field-audit-history__head">
                <div>
                  <h3>Field audit history</h3>
                  <p className="muted">
                    Permanent log of completed joint coordinator–mobilizer field audits.
                  </p>
                </div>
                <div className="field-audit-rail__pills" role="tablist" aria-label="Filter audit history">
                  {(
                    [
                      {
                        id: "selected",
                        label: selectedMobilizer
                          ? selectedMobilizer.agentName
                          : "Selected mobilizer"
                      },
                      { id: "all", label: "All mobilizers" },
                      { id: "discrepancies", label: `Discrepancies (${recentDiscrepancyCount})` }
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={historyScope === tab.id}
                      className={`statements-filter-pill${
                        historyScope === tab.id ? " statements-filter-pill--active" : ""
                      }`}
                      onClick={() => setHistoryScope(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="admin-table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Mobilizer</th>
                      <th>Branch</th>
                      <th>Coordinator</th>
                      <th>Verified</th>
                      <th>Finding &amp; Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleHistory.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="admin-table-empty">
                          No field audits recorded for this view yet.
                        </td>
                      </tr>
                    ) : (
                      visibleHistory.map((rec) => (
                        <tr key={rec.id}>
                          <td style={{ whiteSpace: "nowrap" }}>{rec.auditDate}</td>
                          <td>
                            <strong>{rec.agentName}</strong>
                          </td>
                          <td>{rec.branchName ?? "—"}</td>
                          <td>{rec.coordinatorName}</td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            {rec.customersVerified} cust · {rec.passbooksChecked} books
                          </td>
                          <td>
                            {rec.discrepancyFound ? (
                              <span className="mobilizer-audit-status mobilizer-audit-status--overdue">
                                Discrepancy
                              </span>
                            ) : (
                              <span className="mobilizer-audit-status mobilizer-audit-status--up_to_date">
                                Clear
                              </span>
                            )}
                            {rec.notes ? (
                              <div className="field-audit-history__notes muted">{rec.notes}</div>
                            ) : null}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}

      <CustomerAccountStatementModal
        open={statementCustomerId !== null && statementCustomer !== null}
        customer={statementCustomer}
        onClose={() => setStatementCustomerId(null)}
      />

      <CustomerDetailModal
        open={detailCustomerId !== null && detailCustomer !== null}
        customer={detailCustomer}
        branchLabel={
          detailCustomer ? formatBranchLabel(detailCustomer.homeBranchId, branches) : undefined
        }
        agentLabel={selectedMobilizer?.agentName}
        onClose={() => setDetailCustomerId(null)}
      />
    </div>
  );
}
