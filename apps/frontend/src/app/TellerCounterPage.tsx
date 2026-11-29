import { useEffect, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  hasAnyPermission,
  isBuiltinRole,
  type Permission,
  type TenantProductModule
} from "@bms/shared";
import type { AppRole } from "./api";
import { BranchCounterCard } from "./BranchCounterCard";
import { AgencyDepositsPage } from "./banking/AgencyDepositsPage";
import { TellerDeskPage } from "./banking/TellerDeskPage";
import { useBranchCounterStore } from "./stores/branchCounterStore";
import { useAgencyTellerStore } from "./stores/agencyTellerStore";
import { useRoleWorkspaceStore } from "./stores/roleWorkspaceStore";
import { useTellerReconciliationStore } from "./stores/tellerReconciliationStore";
import { useAuth } from "../auth/AuthContext";

export type TellerCounterTab = "susu" | "deposits" | "payouts";

type Props = {
  role: AppRole;
  displayName?: string;
  permissions?: Permission[];
  modules?: TenantProductModule[];
  defaultTab?: TellerCounterTab;
};

function isValidTab(raw: string | null): raw is TellerCounterTab {
  return raw === "susu" || raw === "deposits" || raw === "payouts";
}

export function TellerCounterPage({
  role,
  displayName,
  permissions,
  modules,
  defaultTab = "susu"
}: Props) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();

  const canSusuCounter = useMemo(() => {
    if (isBuiltinRole(role)) {
      return (
        role === "admin" ||
        role === "teller" ||
        role === "coordinator" ||
        role === "field_agent"
      );
    }
    return hasAnyPermission(permissions, [
      "transactions.read",
      "transactions.create.deposit",
      "transactions.create.withdrawal"
    ]);
  }, [role, permissions]);

  const canAgencyDeposits = useMemo(() => {
    if (role === "admin") {
      return true;
    }
    if (isBuiltinRole(role) && role !== "teller") {
      return false;
    }
    return hasAnyPermission(permissions, ["agency.deposits.record"]);
  }, [role, permissions]);

  const canAgencyPayouts = useMemo(() => {
    if (role === "admin") {
      return true;
    }
    if (isBuiltinRole(role) && role !== "teller") {
      return false;
    }
    return hasAnyPermission(permissions, [
      "agency.deposits.record",
      "agency.withdrawals.pay"
    ]);
  }, [role, permissions]);

  const canCallover = useMemo(() => {
    if (role === "admin" || role === "coordinator" || role === "teller") {
      return true;
    }
    return !isBuiltinRole(role) && hasAnyPermission(permissions, ["transactions.read"]);
  }, [role, permissions]);

  const canReconciliation = useMemo(() => {
    if (role === "admin" || role === "teller" || role === "coordinator") {
      return hasAnyPermission(permissions, ["agency.deposits.record"]);
    }
    return !isBuiltinRole(role) && hasAnyPermission(permissions, ["agency.deposits.record"]);
  }, [role, permissions]);

  const canTillDaybook = useMemo(() => {
    if (role === "admin" || role === "teller") {
      return hasAnyPermission(permissions, ["agency.deposits.record"]);
    }
    return !isBuiltinRole(role) && hasAnyPermission(permissions, ["agency.deposits.record"]);
  }, [role, permissions]);

  const pendingFieldPayoutCount = useBranchCounterStore((s) => s.pendingFieldPayouts.length);
  const branchCounterLastFetchedAt = useBranchCounterStore((s) => s.lastFetchedAt);
  const agencyQueue = useRoleWorkspaceStore((s) => s.agency?.queue);
  const pendingAgencyPayoutCount = agencyQueue?.withdrawalsPendingTeller ?? 0;
  const pendingBackOfficeDepositsCount = agencyQueue?.depositsPendingBank ?? 0;

  // Pre-warm adjacent tab stores using Zustand cache so switching tabs is instant (0ms spinner).
  useEffect(() => {
    if (canAgencyPayouts) {
      const store = useRoleWorkspaceStore.getState();
      store.setKind("teller");
      void store.hydrate();
      void useTellerReconciliationStore.getState().hydrate({ fallbackBranchId: user?.branchId });
    }
  }, [canAgencyPayouts, user?.branchId]);

  // Once Susu counter finishes its single bootstrap, reuse its catalog in AgencyTellerStore (0 duplicate bootstrap calls)
  // so switching to the Agency deposits tab renders instantaneously.
  useEffect(() => {
    if (canAgencyDeposits && branchCounterLastFetchedAt != null) {
      const agencyStore = useAgencyTellerStore.getState();
      if (agencyStore.lastFetchedAt == null && !agencyStore.loading) {
        agencyStore.hydrate();
      }
    }
  }, [canAgencyDeposits, branchCounterLastFetchedAt]);

  function prewarmTab(tabId: TellerCounterTab) {
    if (tabId === "susu" && canSusuCounter) {
      useBranchCounterStore.getState().hydrate();
    } else if (tabId === "deposits" && canAgencyDeposits) {
      useAgencyTellerStore.getState().hydrate();
    } else if (tabId === "payouts" && canAgencyPayouts) {
      const store = useRoleWorkspaceStore.getState();
      store.setKind("teller");
      store.hydrate();
      useTellerReconciliationStore.getState().hydrate({ fallbackBranchId: user?.branchId });
    }
  }

  const tabs = useMemo(() => {
    const list: Array<{
      id: TellerCounterTab;
      label: string;
      hint: string;
      badge?: number;
    }> = [];
    if (canSusuCounter) {
      list.push({
        id: "susu",
        label: "Susu & Savings",
        hint: "Walk-in deposits, withdrawals & till float",
        badge: pendingFieldPayoutCount > 0 ? pendingFieldPayoutCount : undefined
      });
    }
    if (canAgencyDeposits) {
      list.push({
        id: "deposits",
        label: "Agency deposits",
        hint: "Partner bank slips & account lookup",
        badge: pendingBackOfficeDepositsCount > 0 ? pendingBackOfficeDepositsCount : undefined
      });
    }
    if (canAgencyPayouts) {
      list.push({
        id: "payouts",
        label: "Payouts & reconciliation",
        hint: "Approved agency withdrawals & till summary",
        badge: pendingAgencyPayoutCount > 0 ? pendingAgencyPayoutCount : undefined
      });
    }
    return list;
  }, [
    canSusuCounter,
    canAgencyDeposits,
    canAgencyPayouts,
    pendingFieldPayoutCount,
    pendingBackOfficeDepositsCount,
    pendingAgencyPayoutCount
  ]);

  const requestedTab = searchParams.get("tab");
  const activeTab: TellerCounterTab = useMemo(() => {
    if (isValidTab(requestedTab) && tabs.some((t) => t.id === requestedTab)) {
      return requestedTab;
    }
    if (tabs.some((t) => t.id === defaultTab)) {
      return defaultTab;
    }
    return tabs[0]?.id ?? "susu";
  }, [requestedTab, defaultTab, tabs]);

  function selectTab(nextTab: TellerCounterTab) {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("tab", nextTab);
    if (nextTab !== "susu") {
      nextParams.delete("customerId");
    }
    setSearchParams(nextParams, { replace: true });
  }

  return (
    <div className="teller-counter">
      <header className="card teller-counter__header">
        <div className="teller-counter__header-top">
          <div>
            <p className="role-workspace__eyebrow">Susu &amp; Agency Banking · Unified Desk</p>
            <h2 className="teller-counter__title">Teller counter</h2>
            <p className="muted teller-counter__subtitle">
              Susu &amp; Savings branch counter, agency bank deposits, cash payout queue, and daily reconciliation in one place.
            </p>
          </div>
          <div className="teller-counter__quick-links">
            {canCallover ? (
              <Link to="/app/susu/teller-callover" className="button secondary">
                Teller call-over
              </Link>
            ) : null}
            {canReconciliation ? (
              <Link to="/app/banking/reconciliation" className="button secondary">
                Reconciliation
              </Link>
            ) : null}
            {canTillDaybook ? (
              <Link to="/app/banking/till-daybook" className="button secondary">
                Till daybook
              </Link>
            ) : null}
          </div>
        </div>

        {tabs.length > 1 ? (
          <div className="teller-counter__tabs" role="tablist" aria-label="Teller counter sections">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`teller-counter__tab${active ? " teller-counter__tab--active" : ""}`}
                  onMouseEnter={() => prewarmTab(tab.id)}
                  onFocus={() => prewarmTab(tab.id)}
                  onClick={() => selectTab(tab.id)}
                >
                  <span className="teller-counter__tab-head">
                    <strong>{tab.label}</strong>
                    {tab.badge ? (
                      <span className="teller-counter__badge">{tab.badge}</span>
                    ) : null}
                  </span>
                  <span className="teller-counter__tab-hint">{tab.hint}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </header>

      <div className="teller-counter__body" role="tabpanel">
        {activeTab === "susu" && canSusuCounter ? (
          <BranchCounterCard
            role={role}
            permissions={permissions}
            modules={modules}
            embedded
          />
        ) : null}
        {activeTab === "deposits" && canAgencyDeposits ? (
          <AgencyDepositsPage embedded />
        ) : null}
        {activeTab === "payouts" && canAgencyPayouts ? (
          <TellerDeskPage displayName={displayName} embedded />
        ) : null}
      </div>
    </div>
  );
}
