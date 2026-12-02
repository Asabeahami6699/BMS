export type MobilizerActivityPeriod = "day" | "week" | "month" | "year" | "custom";

export type MobilizerActivityEventType =
  | "collection"
  | "batch_submitted"
  | "batch_posted"
  | "account_created"
  | "created_account_withdrawal"
  | "balance_request"
  | "withdrawal_request"
  | "withdrawal_delivered"
  | "cash_variance"
  | "field_audit"
  | "attendance"
  | "system_action";

export type MobilizerActivityEvent = {
  id: string;
  occurredAt: string;
  businessDate: string;
  agentId: string;
  agentName: string;
  branchId: string | null;
  branchName: string | null;
  type: MobilizerActivityEventType;
  title: string;
  subtitle?: string;
  amount?: number;
  status?: string;
  customerId?: string;
  customerName?: string;
  accountNumber?: string;
};

export type MobilizerHourlyBucket = {
  hour: number;
  count: number;
  amount: number;
};

export type MobilizerDailyTrendPoint = {
  date: string;
  collected: number;
  collectionCount: number;
  newAccounts: number;
  withdrawals: number;
  withdrawalCount: number;
};

export type MobilizerPerformanceRow = {
  agentId: string;
  agentName: string;
  agentEmail: string;
  branchId: string | null;
  branchName: string | null;
  totalCollected: number;
  collectionCount: number;
  uniqueCustomersCollected: number;
  assignedActiveCustomers: number;
  collectionCoveragePct: number;
  activeDays: number;
  firstCollectionTime: string | null;
  lastCollectionTime: string | null;
  /** True when >= 5 collections on a single day were entered >= 60% inside a 15-minute window (suggests notebook batch-dumping). */
  rapidBurstFlag: boolean;
  rapidBurstDays: number;
  newAccountsCreated: number;
  newAccountsActive: number;
  newAccountsPending: number;
  newAccountsRejected: number;
  newAccountsInitialDeposits: number;
  approvalRatePct: number;
  withdrawalsOnCreatedAccountsTotal: number;
  withdrawalsOnCreatedAccountsCount: number;
  netMobilization: number;
  requestsCount: number;
  varianceCount: number;
  varianceTotal: number;
  fieldAuditsCount: number;
  auditDiscrepanciesCount: number;
  attendanceDays: number;
  totalEventsCount: number;
};

export type MobilizerActivityKpis = {
  totalCollected: number;
  collectionCount: number;
  activeMobilizers: number;
  totalMobilizers: number;
  newAccountsCreated: number;
  newAccountsActive: number;
  newAccountsPending: number;
  newAccountsRejected: number;
  newAccountsInitialDeposits: number;
  withdrawalsOnCreatedAccountsTotal: number;
  withdrawalsOnCreatedAccountsCount: number;
  netMobilization: number;
  requestsCount: number;
  varianceCount: number;
  varianceTotal: number;
  fieldAuditsCount: number;
  auditDiscrepanciesCount: number;
  rapidBurstMobilizers: number;
  earliestCollectionTime: string | null;
  latestCollectionTime: string | null;
};

export type MobilizerActivityReport = {
  period: {
    mode: MobilizerActivityPeriod;
    from: string;
    to: string;
    label: string;
  };
  kpis: MobilizerActivityKpis;
  hourlyDistribution: MobilizerHourlyBucket[];
  dailyTrend: MobilizerDailyTrendPoint[];
  mobilizers: MobilizerPerformanceRow[];
  activities: MobilizerActivityEvent[];
  activitiesTotalCount: number;
  activitiesTruncated: boolean;
};
