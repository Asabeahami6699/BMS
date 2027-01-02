import { useAccountantDeskStore } from "./stores/accountantDeskStore";
import { useAgencyStore } from "./stores/agencyStore";
import { useAgencyAccountsStore } from "./stores/agencyAccountsStore";
import { useAgencyTellerStore } from "./stores/agencyTellerStore";
import { useAgentsStore } from "./stores/agentsStore";
import { useAuditorDeskStore } from "./stores/auditorDeskStore";
import { useBackOfficeStore } from "./stores/backOfficeStore";
import { useBankProductsStore } from "./stores/bankProductsStore";
import { useBranchCounterStore } from "./stores/branchCounterStore";
import { useCommissionStore } from "./stores/commissionStore";
import { useSusuCycleCommissionStore } from "./stores/susuCycleCommissionStore";
import { useSusuRiskAlertsStore } from "./stores/susuRiskAlertsStore";
import { useCoordinatorStore } from "./stores/coordinatorStore";
import { useCoordinatorsStore } from "./stores/coordinatorsStore";
import { useCustomerLedgerStore } from "./stores/customerLedgerStore";
import { useCustomersStore } from "./stores/customersStore";
import { useCustomerFormScansStore } from "./stores/customerFormScansStore";
import { useGroupSavingsStore } from "./stores/groupSavingsStore";
import { useHrDeskStore } from "./stores/hrDeskStore";
import { useInvestmentStore } from "./stores/investmentStore";
import { useLoanQualificationStore } from "./stores/loanQualificationStore";
import { useLoansStore } from "./stores/loansStore";
import { useLoanCustomersStore } from "./stores/loanCustomersStore";
import { useAuditLogsStore } from "./stores/auditLogsStore";
import { usePlatformAdminStore } from "./stores/platformAdminStore";
import { usePlatformSmsUsageStore } from "./stores/platformSmsUsageStore";
import { useSmsUsageStore } from "./stores/smsUsageStore";
import { useSmsBroadcastStore } from "./stores/smsBroadcastStore";
import { usePlatformBackupsStore } from "./stores/platformBackupsStore";
import { usePlatformMigrationStore } from "./stores/platformMigrationStore";
import { useRoleManagementStore } from "./stores/roleManagementStore";
import { useSettingsWorkspaceStore } from "./stores/settingsWorkspaceStore";
import { useBranchesStore } from "./stores/branchesStore";
import { usePayrollStore } from "./stores/payrollStore";
import { useSiteManualStore } from "./stores/siteManualStore";
import { usePerformanceStore } from "./stores/performanceStore";
import { useReportsAnalyticsStore } from "./stores/reportsAnalyticsStore";
import { useRoleWorkspaceStore } from "./stores/roleWorkspaceStore";
import { useRoutesStore } from "./stores/routesStore";
import { useTellerReconciliationStore } from "./stores/tellerReconciliationStore";
import { useTreasuryStore } from "./stores/treasuryStore";
import { useInstitutionalIncomeStore } from "./stores/institutionalIncomeStore";
import { useUniversalOpsStore } from "./stores/universalOpsStore";
import { useCalloverBatchesStore } from "./stores/calloverBatchesStore";
import { useOveragesShortagesStore } from "./stores/overagesShortagesStore";
import { useSusuClosingBalancesStore } from "./stores/susuClosingBalancesStore";
import { useTillFloatAdminStore } from "./stores/tillFloatAdminStore";
import { useTellerTillDaybookStore } from "./stores/tellerTillDaybookStore";
import { useWithdrawalsStore } from "./stores/withdrawalsStore";
import { useUsersStore } from "./stores/usersStore";
import { useSubscriptionBillingStore } from "./stores/subscriptionBillingStore";
import { useSiteAnnouncementsStore } from "./stores/siteAnnouncementsStore";
import { useSystemLockStore } from "./stores/systemLockStore";
import { useMobilizerAuditStore } from "./stores/mobilizerAuditStore";
import { useMobilizerActivityStore } from "./stores/mobilizerActivityStore";
import { useHomeSusuStore } from "./stores/homeSusuStore";

function appPath(pathname: string): string {
  if (pathname.startsWith("/platform")) {
    return pathname.replace(/^\/platform\/?/, "") || "companies";
  }
  return pathname.replace(/^\/app\/?/, "") || "dashboard";
}

function any(...flags: boolean[]): boolean {
  return flags.some(Boolean);
}

function roleDeskLoading(): boolean {
  const s = useRoleWorkspaceStore.getState();
  return s.loading || s.busyId !== null;
}

function backOfficeLoading(): boolean {
  const s = useBackOfficeStore.getState();
  return s.loading || s.busyId !== null;
}

function branchCounterLoading(): boolean {
  const s = useBranchCounterStore.getState();
  return s.loading || s.refreshing || s.statementLoading || s.ledgerLoading;
}

function universalOpsLoading(path: string): boolean {
  const s = useUniversalOpsStore.getState();
  if (s.actionBusy) {
    return true;
  }
  if (path === "operations") {
    return s.summaryLoading;
  }
  if (path.startsWith("operations/attendance")) {
    return s.attendanceLoading;
  }
  if (path.startsWith("operations/leave")) {
    return s.leaveLoading;
  }
  if (path.startsWith("operations/staff-loans")) {
    return s.loansLoading;
  }
  if (path.startsWith("operations/announcements")) {
    return s.announcementsLoading;
  }
  if (path.startsWith("operations/documents")) {
    return s.documentsLoading;
  }
  if (path.startsWith("operations/incidents")) {
    return s.incidentsLoading;
  }
  return any(
    s.summaryLoading,
    s.attendanceLoading,
    s.leaveLoading,
    s.loansLoading,
    s.announcementsLoading,
    s.documentsLoading,
    s.incidentsLoading
  );
}

function hrDeskLoading(path: string): boolean {
  const s = useHrDeskStore.getState();
  if (path.includes("/attendance")) {
    return s.attendanceLoading;
  }
  if (path.includes("/leave")) {
    return s.leaveLoading;
  }
  if (path.includes("/training")) {
    return s.trainingLoading;
  }
  if (path.includes("/staff-loans")) {
    return s.staffLoansLoading;
  }
  if (path.includes("/policies")) {
    return s.policiesLoading;
  }
  if (path.includes("/profiles") || path.includes("/branches") || path === "banking/hrm") {
    return s.rosterLoading;
  }
  return any(
    s.rosterLoading,
    s.leaveLoading,
    s.attendanceLoading,
    s.trainingLoading,
    s.staffLoansLoading,
    s.policiesLoading
  );
}

function accountantDeskLoading(path: string): boolean {
  const s = useAccountantDeskStore.getState();
  if (path.includes("trial-balance")) {
    return s.trialLoading;
  }
  return s.dashboardLoading;
}

function auditorDeskLoading(path: string): boolean {
  const s = useAuditorDeskStore.getState();
  if (path.includes("exceptions")) {
    return s.exceptionsLoading;
  }
  return s.dashboardLoading;
}

function investmentLoading(path: string): boolean {
  const s = useInvestmentStore.getState();
  if (path.includes("reports")) {
    return s.reportsLoading;
  }
  return s.loading;
}

function settingsWorkspaceLoading(path: string): boolean {
  const s = useSettingsWorkspaceStore.getState();
  if (path === "settings/approval-workflows") {
    return s.section.approvalWorkflow.loading || s.savingApproval;
  }
  if (path === "settings/profile") {
    return s.section.companyProfile.loading || s.savingCompanyProfile;
  }
  if (path === "settings/form-setup") {
    return s.section.formSetup.loading || s.savingFormSetup;
  }
  if (path === "settings/notifications") {
    return (
      s.section.notifications.loading ||
      s.messageLogLoading ||
      s.savingNotifications ||
      useSmsUsageStore.getState().loading ||
      useSmsBroadcastStore.getState().loading
    );
  }
  if (path === "settings/subscription") {
    return useSubscriptionBillingStore.getState().loading || useSubscriptionBillingStore.getState().submitting;
  }
  if (path === "settings/announcements") {
    const ann = useSiteAnnouncementsStore.getState();
    return ann.managedLoading || ann.saving || ann.busyId !== null;
  }
  if (path === "settings/system-lock") {
    const sl = useSystemLockStore.getState();
    return sl.loading || sl.saving || sl.busyId !== null;
  }
  return any(
    s.section.approvalWorkflow.loading,
    s.section.companyProfile.loading,
    s.section.formSetup.loading,
    s.section.notifications.loading,
    s.messageLogLoading,
    s.savingApproval,
    s.savingCompanyProfile,
    s.savingFormSetup,
    s.savingNotifications
  );
}

export function computeDashboardPageLoading(pathname: string): boolean {
  const path = appPath(pathname);

  if (path === "dashboard" || path === "susu/overview") {
    return any(
      useCoordinatorStore.getState().loading,
      usePerformanceStore.getState().loading,
      useWithdrawalsStore.getState().loading,
      useGroupSavingsStore.getState().loading
    );
  }

  if (path === "susu/pending-approvals") {
    return useCoordinatorStore.getState().loading;
  }

  if (path === "susu/account-statements") {
    const ledgerState = useCustomerLedgerStore.getState();
    const passbookState = useSusuCycleCommissionStore.getState();
    const anyLedgerLoading = Object.values(ledgerState.loadingByCustomer).some(Boolean);
    const anyPassbookLoading = Object.values(passbookState.summaryLoadingByCustomer).some(Boolean);
    return any(useCustomersStore.getState().loading, anyLedgerLoading, anyPassbookLoading);
  }

  if (path === "susu/customers" || path === "susu/onboarding") {
    return useCustomersStore.getState().loading;
  }

  if (path === "susu/customer-forms") {
    return any(useCustomersStore.getState().loading, useCustomerFormScansStore.getState().loading);
  }

  if (path === "teller-counter") {
    const counter = useBranchCounterStore.getState();
    const agencyTeller = useAgencyTellerStore.getState();
    const roleDesk = useRoleWorkspaceStore.getState();
    // Only show top-bar loading during initial cold load (not during background tab pre-warming or silent syncs).
    return any(
      counter.loading && counter.customers.length === 0,
      agencyTeller.loading && agencyTeller.bankProducts.length === 0,
      roleDesk.loading && roleDesk.agency == null
    );
  }

  if (path === "susu/collections" || path === "susu/teller-callover") {
    return branchCounterLoading();
  }

  if (path === "susu/cycle-commission") {
    return useSusuCycleCommissionStore.getState().loading || useSusuCycleCommissionStore.getState().saving;
  }

  if (path === "susu/commissions") {
    return useCommissionStore.getState().loading;
  }

  if (path === "susu/cycle-commission") {
    const s = useSusuCycleCommissionStore.getState();
    return s.loading || s.saving;
  }

  if (path === "susu/payroll") {
    const s = usePayrollStore.getState();
    return s.loading || s.refreshing;
  }

  if (path === "susu/agents") {
    return any(
      useAgentsStore.getState().loading,
      useMobilizerActivityStore.getState().loading,
      useBranchesStore.getState().loading
    );
  }

  if (path === "susu/coordinators") {
    return useCoordinatorsStore.getState().loading;
  }

  if (path === "susu/routes") {
    return useRoutesStore.getState().loading;
  }

  if (path === "susu/field-audit") {
    const audit = useMobilizerAuditStore.getState();
    const anyBalancesLoading = Object.values(audit.balancesLoadingByAgent).some(Boolean);
    return any(
      audit.loading,
      audit.saving,
      anyBalancesLoading,
      useCustomersStore.getState().loading,
      useRoutesStore.getState().loading
    );
  }

  if (path === "susu/mobilizer-activity") {
    return any(
      useMobilizerActivityStore.getState().loading,
      useBranchesStore.getState().loading
    );
  }

  if (path === "susu/withdrawals") {
    return useWithdrawalsStore.getState().loading;
  }

  if (path === "susu/group-savings") {
    return useGroupSavingsStore.getState().loading;
  }

  if (path === "susu/performance") {
    return usePerformanceStore.getState().loading;
  }

  if (path === "susu/closing-balances") {
    const s = useSusuClosingBalancesStore.getState();
    return s.loading || s.saving;
  }

  if (path === "susu/callover-batches") {
    const s = useCalloverBatchesStore.getState();
    return s.loading || s.busyId !== null;
  }

  if (path === "susu/overages-shortages") {
    const s = useOveragesShortagesStore.getState();
    return s.loading || s.busyId !== null;
  }

  if (path === "susu/till-float") {
    const s = useTillFloatAdminStore.getState();
    return s.loading || s.busy;
  }

  if (path === "reports" || path.includes("/reports")) {
    return useReportsAnalyticsStore.getState().loading;
  }

  if (path.startsWith("operations")) {
    return universalOpsLoading(path);
  }

  if (path === "banking" || path === "banking/") {
    return useAgencyStore.getState().loading;
  }

  if (path === "banking/deposits") {
    const s = useAgencyTellerStore.getState();
    return s.loading || s.depositsLoading;
  }

  if (path === "banking/account-opening") {
    const accounts = useAgencyAccountsStore.getState();
    return (
      accounts.loading ||
      accounts.openingProductsLoading ||
      accounts.posting ||
      useAgencyTellerStore.getState().loading
    );
  }

  if (path === "banking/till-daybook") {
    const s = useTellerTillDaybookStore.getState();
    return s.loading || s.posting;
  }

  if (path === "banking/reconciliation") {
    return useTellerReconciliationStore.getState().loading;
  }

  if (path === "banking/products") {
    return useBankProductsStore.getState().loading;
  }

  if (path === "banking/hrm/roles") {
    return useRoleManagementStore.getState().loading;
  }

  if (path.startsWith("banking/hrm")) {
    return hrDeskLoading(path);
  }

  if (path.startsWith("banking/accountant")) {
    return accountantDeskLoading(path);
  }

  if (path.startsWith("banking/auditor")) {
    return auditorDeskLoading(path);
  }

  if (path === "banking/back-office" || path.startsWith("banking/back-office/")) {
    return backOfficeLoading();
  }

  if (
    path === "banking/teller" ||
    path.startsWith("banking/teller/") ||
    path === "banking/customer-service" ||
    path.startsWith("banking/customer-service/") ||
    path.startsWith("banking/withdrawals")
  ) {
    return roleDeskLoading();
  }

  if (path.startsWith("banking/")) {
    return any(useAgencyStore.getState().loading, roleDeskLoading(), backOfficeLoading());
  }

  if (path === "loans/customers") {
    return useLoanCustomersStore.getState().loading;
  }

  const loanDetailMatch = path.match(/^loans\/applications\/([^/]+)$/);
  if (loanDetailMatch) {
    const loanId = loanDetailMatch[1];
    const loans = useLoansStore.getState();
    const detailLoading = Boolean(loans.detailLoadingByLoanId[loanId]);
    return detailLoading || useBranchesStore.getState().loading;
  }

  if (path.startsWith("loans")) {
    return useLoansStore.getState().loading;
  }

  if (
    path === "settings/roles" ||
    path === "roles" ||
    path === "role-management" ||
    path === "banking/hrm/roles"
  ) {
    return useRoleManagementStore.getState().loading;
  }

  if (path === "settings/audit-logs" || path === "audit-logs") {
    return any(useAuditLogsStore.getState().loading, useBranchesStore.getState().loading);
  }

  if (path === "settings/users") {
    return any(useHrDeskStore.getState().rosterLoading, useUsersStore.getState().loading);
  }

  if (path === "settings/branches") {
    return useBranchesStore.getState().loading;
  }

  if (path === "companies" || path === "subscriptions") {
    return usePlatformAdminStore.getState().loading;
  }

  if (path === "addons/sms") {
    const smsUsage = usePlatformSmsUsageStore.getState();
    return smsUsage.loading || smsUsage.saving;
  }

  if (path.startsWith("settings/loan-qualification")) {
    return useLoanQualificationStore.getState().loading;
  }

  if (path.startsWith("settings/")) {
    return settingsWorkspaceLoading(path);
  }

  if (path.startsWith("help/manual")) {
    return useSiteManualStore.getState().loading;
  }

  if (path.startsWith("investments")) {
    return investmentLoading(path);
  }

  if (path.startsWith("home-susu") || path.startsWith("agent/home-susu")) {
    const s = useHomeSusuStore.getState();
    const groupMatch = path.match(/home-susu\/([^/]+)/);
    if (
      groupMatch &&
      groupMatch[1] !== "members" &&
      groupMatch[1] !== "collect" &&
      groupMatch[1] !== "alerts"
    ) {
      return Boolean(s.detailLoadingById[groupMatch[1]!]) || s.loading;
    }
    if (groupMatch?.[1] === "collect") {
      return s.collectLoading || s.loading;
    }
    return s.loading;
  }

  if (path.startsWith("treasury")) {
    const s = useTreasuryStore.getState();
    return s.loading || s.posting;
  }

  if (path === "income" || path.startsWith("income/") || path === "susu/income") {
    return useInstitutionalIncomeStore.getState().loading;
  }

  if (path === "backups") {
    const bk = usePlatformBackupsStore.getState();
    return bk.loading || bk.downloadingKey !== null || bk.verifyingTenantId !== null;
  }

  if (path === "migrations") {
    const mg = usePlatformMigrationStore.getState();
    return (
      usePlatformAdminStore.getState().loading ||
      mg.loadingContext ||
      mg.previewing ||
      mg.committing
    );
  }

  if (path === "announcements") {
    const ann = useSiteAnnouncementsStore.getState();
    return ann.managedLoading || ann.saving || ann.busyId !== null;
  }

  if (path === "system-lock") {
    const sl = useSystemLockStore.getState();
    return sl.loading || sl.saving || sl.busyId !== null;
  }

  return false;
}

type StoreLike = {
  subscribe: (listener: () => void) => () => void;
};

const WATCHED_STORES: StoreLike[] = [
  useCoordinatorStore,
  usePerformanceStore,
  useWithdrawalsStore,
  useGroupSavingsStore,
  useReportsAnalyticsStore,
  useAgentsStore,
  useCoordinatorsStore,
  useRoutesStore,
  useCustomersStore,
  useCustomerFormScansStore,
  useCustomerLedgerStore,
  useCommissionStore,
  useSusuCycleCommissionStore,
  useSusuRiskAlertsStore,
  usePayrollStore,
  useBranchCounterStore,
  useAgencyStore,
  useRoleWorkspaceStore,
  useBackOfficeStore,
  useAgencyTellerStore,
  useAgencyAccountsStore,
  useTellerReconciliationStore,
  useAccountantDeskStore,
  useAuditorDeskStore,
  useHrDeskStore,
  useUniversalOpsStore,
  useLoansStore,
  useLoanCustomersStore,
  useBranchesStore,
  useLoanQualificationStore,
  useSiteManualStore,
  useInvestmentStore,
  useTreasuryStore,
  useInstitutionalIncomeStore,
  useBankProductsStore,
  useSusuClosingBalancesStore,
  useCalloverBatchesStore,
  useMobilizerAuditStore,
  useMobilizerActivityStore,
  useOveragesShortagesStore,
  useTillFloatAdminStore,
  useTellerTillDaybookStore,
  useRoleManagementStore,
  useAuditLogsStore,
  usePlatformAdminStore,
  usePlatformSmsUsageStore,
  useSmsUsageStore,
  useSmsBroadcastStore,
  usePlatformBackupsStore,
  usePlatformMigrationStore,
  useSettingsWorkspaceStore,
  useSubscriptionBillingStore,
  useSiteAnnouncementsStore,
  useSystemLockStore,
  useUsersStore,
  useHomeSusuStore
];

export function initDashboardPageLoadingSubscriptions(recompute: () => void): () => void {
  const unsubs = WATCHED_STORES.map((store) => store.subscribe(recompute));
  return () => {
    for (const unsub of unsubs) {
      unsub();
    }
  };
}
