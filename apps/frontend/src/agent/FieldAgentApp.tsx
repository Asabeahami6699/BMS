import { useCallback, useEffect, useState } from "react";
import { Navigate, Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { getAuthSession, setRuntimeBranchId } from "../app/api";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { useAgentCollectionStore } from "./stores/agentCollectionStore";
import { useToast } from "../components/Toast";
import { getPendingCount, OFFLINE_QUEUE_EVENT } from "../lib/offlineQueue";
import { toUserFacingError } from "../lib/networkError";
import { isHomeSusuOnlyTenant, usesHomeSusuCollectorApp } from "@bms/shared";
import { useAgentCustomerLiveSync } from "./hooks/useAgentCustomerLiveSync";
import { useAgentRequestToasts } from "./hooks/useAgentRequestToasts";
import { useFieldAgentCapabilities } from "./hooks/useFieldAgentCapabilities";
import { flushOfflineQueue } from "./agentSync";
import { FieldAgentShell } from "./FieldAgentShell";
import { AgentAlertsPage } from "./pages/AgentAlertsPage";
import { AgentCallOverPage } from "./pages/AgentCallOverPage";
import { AgentCollectPage } from "./pages/AgentCollectPage";
import { AgentCustomersPage } from "./pages/AgentCustomersPage";
import { AgentHomePage } from "./pages/AgentHomePage";
import { AgentWithdrawalsPage } from "./pages/AgentWithdrawalsPage";
import { HomeSusuGroupsPage } from "../app/homeSusu/HomeSusuGroupsPage";
import { HomeSusuGroupPage } from "../app/homeSusu/HomeSusuGroupPage";
import { HomeSusuMembersPage } from "../app/homeSusu/HomeSusuMembersPage";
import { useNotificationsStore } from "../app/stores/notificationsStore";
import { useAgentBalanceStore } from "./stores/agentBalanceStore";
import { useAgentCustomerStore } from "./stores/agentCustomerStore";
import { useAgentWithdrawalActivityStore } from "./stores/agentWithdrawalActivityStore";

export function FieldAgentApp() {
  const { user, logout, refreshMe } = useAuth();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [pendingCount, setPendingCount] = useState(getPendingCount());
  const [syncing, setSyncing] = useState(false);
  const [registerOpen, setRegisterOpen] = useState(false);

  const { online } = useNetworkStatus();
  const { canRegisterCustomers } = useFieldAgentCapabilities();
  const homeSusuOnly = isHomeSusuOnlyTenant(user?.subscribedModules);
  const homeSusuCollector = usesHomeSusuCollectorApp(user?.role, user?.subscribedModules);

  useAgentCustomerLiveSync(user?.tenantId);
  useAgentRequestToasts();

  useEffect(() => {
    useNotificationsStore.getState().hydrate();
    useNotificationsStore.getState().startLiveSync();
    return () => useNotificationsStore.getState().stopLiveSync();
  }, []);

  const refreshPending = useCallback(() => setPendingCount(getPendingCount()), []);

  useEffect(() => {
    window.addEventListener(OFFLINE_QUEUE_EVENT, refreshPending);
    window.addEventListener("storage", refreshPending);
    return () => {
      window.removeEventListener(OFFLINE_QUEUE_EVENT, refreshPending);
      window.removeEventListener("storage", refreshPending);
    };
  }, [refreshPending]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    try {
      const result = await flushOfflineQueue();
      await useAgentCustomerStore.getState().refreshSilent();
      await useAgentCollectionStore.getState().refreshToday();
      refreshPending();
      if (result.synced > 0) {
        showToast(`Synced ${result.synced} item(s)`, "success");
      }
      if (result.failed > 0) {
        showToast(`${result.failed} item(s) failed to sync`, "error");
      }
      if (result.synced === 0 && result.failed === 0) {
        showToast("Nothing to sync", "info");
      }
    } catch (error) {
      showToast(toUserFacingError(error, "Sync failed"), "error");
    } finally {
      setSyncing(false);
    }
  }, [refreshPending, showToast]);

  useEffect(() => {
    const cached = getAuthSession()?.user;
    if (cached?.branchId) {
      setRuntimeBranchId(cached.branchId, { silent: true });
    }
    if (online) {
      void refreshMe()
        .then((me) => {
          if (me?.branchId) {
            setRuntimeBranchId(me.branchId, { silent: true });
          }
        })
        .catch(() => undefined);
      void useAgentCollectionStore.getState().refreshToday();
      void useAgentBalanceStore.getState().refreshSilent();
      void useAgentWithdrawalActivityStore.getState().refreshSilent();
    }
  }, [online, refreshMe]);

  useEffect(() => {
    function onOnline() {
      if (getPendingCount() > 0) {
        void handleSync();
      }
    }
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [handleSync]);

  if (homeSusuCollector) {
    return <Navigate to="/app/home-susu/collect" replace />;
  }

  async function handleLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  function handleCreateAccount() {
    if (!canRegisterCustomers) {
      return;
    }
    setRegisterOpen(true);
    navigate("/app/agent/customers");
  }

  return (
    <FieldAgentShell
      onLogout={handleLogout}
      onSync={handleSync}
      syncing={syncing}
      pendingCount={pendingCount}
      online={online}
      canCreateAccount={homeSusuOnly ? false : canRegisterCustomers}
      onCreateAccount={handleCreateAccount}
      homeSusuOnly={homeSusuOnly}
    >
      <Routes>
        <Route index element={<Navigate to={homeSusuOnly ? "home-susu" : "home"} replace />} />
        <Route path="home" element={<AgentHomePage />} />
        <Route
          path="customers"
          element={
            <AgentCustomersPage
              onQueueChange={refreshPending}
              registerOpen={registerOpen}
              onRegisterOpenChange={setRegisterOpen}
            />
          }
        />
        <Route path="register" element={<Navigate to="/app/agent/customers" replace />} />
        <Route
          path="collect"
          element={
            <AgentCollectPage
              onQueueChange={refreshPending}
              onSync={handleSync}
              syncing={syncing}
              pendingCount={pendingCount}
            />
          }
        />
        <Route path="callover" element={<AgentCallOverPage />} />
        <Route path="alerts" element={<AgentAlertsPage />} />
        <Route path="withdrawals" element={<AgentWithdrawalsPage />} />
        <Route path="home-susu" element={<Outlet />}>
          <Route index element={<HomeSusuGroupsPage basePath="/app/agent/home-susu" />} />
          <Route path="members" element={<HomeSusuMembersPage basePath="/app/agent/home-susu" />} />
          <Route path=":groupId" element={<HomeSusuGroupPage basePath="/app/agent/home-susu" />} />
        </Route>
        <Route path="*" element={<Navigate to="home" replace />} />
      </Routes>
    </FieldAgentShell>
  );
}
