import { z } from "zod";
import type { MobilizerAuditCadence } from "./approvalWorkflow.js";

export const createMobilizerFieldAuditSchema = z.object({
  agentUserId: z.string().min(1, "Select a mobilizer"),
  auditDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Audit date must be YYYY-MM-DD")
    .optional(),
  customersVerified: z.number().int().min(0).max(5000).default(0),
  passbooksChecked: z.number().int().min(0).max(5000).default(0),
  discrepancyFound: z.boolean().default(false),
  notes: z.string().trim().max(2000).optional()
});

export type CreateMobilizerFieldAuditInput = z.infer<typeof createMobilizerFieldAuditSchema>;

export type MobilizerAuditStatus = "overdue" | "due_soon" | "up_to_date";

export type MobilizerFieldAuditRecord = {
  id: string;
  tenantId: string;
  branchId: string | null;
  branchName: string | null;
  agentUserId: string;
  agentName: string;
  coordinatorUserId: string;
  coordinatorName: string;
  auditDate: string;
  customersVerified: number;
  passbooksChecked: number;
  discrepancyFound: boolean;
  notes: string | null;
  createdAt: string;
};

export type MobilizerAuditItem = {
  agentUserId: string;
  agentName: string;
  email: string;
  branchId: string | null;
  branchName: string | null;
  lastAuditDate: string | null;
  lastAuditedByName: string | null;
  lastDiscrepancyFound: boolean;
  daysSinceLastAudit: number | null;
  daysUntilNextAudit: number | null;
  nextDueDate: string;
  status: MobilizerAuditStatus;
};

export type MobilizerFieldAuditSummary = {
  cadence: MobilizerAuditCadence;
  cadenceDays: number;
  asOfDate: string;
  storageReady: boolean;
  totalMobilizers: number;
  overdueCount: number;
  dueSoonCount: number;
  upToDateCount: number;
  mobilizers: MobilizerAuditItem[];
  recentAudits: MobilizerFieldAuditRecord[];
};

export type MobilizerAuditCustomerBalance = {
  customerId: string;
  accountBalance: number;
  withdrawableBalance: number;
  lockedBalance?: number;
  loanReserveAmount?: number;
};

export type MobilizerAuditBalancesResponse = {
  agentUserId: string;
  asOf: string;
  balances: Record<string, MobilizerAuditCustomerBalance>;
};

export function mobilizerAuditCadenceDays(cadence: MobilizerAuditCadence): number {
  return cadence === "monthly" ? 30 : 7;
}

export function mobilizerAuditDueSoonWindowDays(cadence: MobilizerAuditCadence): number {
  return cadence === "monthly" ? 5 : 2;
}
