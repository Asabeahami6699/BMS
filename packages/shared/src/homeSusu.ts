import { z } from "zod";
import { formatAccountAmount } from "./money.js";
import { normalizeGhanaPhone, validateCustomerPhoneNumber } from "./sms.js";

export const homeSusuFrequencySchema = z.enum(["daily", "weekly", "monthly"]);
export type HomeSusuFrequency = z.infer<typeof homeSusuFrequencySchema>;

export const homeSusuGroupStatusSchema = z.enum([
  "draft",
  "recruiting",
  "active",
  "completed",
  "cancelled"
]);
export type HomeSusuGroupStatus = z.infer<typeof homeSusuGroupStatusSchema>;

export const homeSusuCycleStatusSchema = z.enum([
  "collecting",
  "ready_to_payout",
  "paid",
  "cancelled"
]);
export type HomeSusuCycleStatus = z.infer<typeof homeSusuCycleStatusSchema>;

export const homeSusuMemberStatusSchema = z.enum(["active", "left"]);
export type HomeSusuMemberStatus = z.infer<typeof homeSusuMemberStatusSchema>;

export const HOME_SUSU_FREQUENCIES: HomeSusuFrequency[] = ["daily", "weekly", "monthly"];

export const HOME_SUSU_FREQUENCY_LABELS: Record<HomeSusuFrequency, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly"
};

export function homeSusuExpectedPot(contributionAmount: number, memberCount: number): number {
  const amount = Number.isFinite(contributionAmount) ? contributionAmount : 0;
  const n = Number.isFinite(memberCount) ? memberCount : 0;
  return Math.round(amount * n * 100) / 100;
}

export function homeSusuPayoutPosition(cycleNumber: number, memberCount: number): number {
  if (memberCount < 1) {
    return 1;
  }
  const cycle = Math.max(1, cycleNumber);
  return ((cycle - 1) % memberCount) + 1;
}

const optionalBlank = (value: unknown) => {
  if (value == null) return undefined;
  if (typeof value === "string" && (value.trim() === "" || value.trim().toLowerCase() === "all")) {
    return undefined;
  }
  return value;
};

export const createHomeSusuGroupSchema = z.object({
  name: z.string().trim().min(2).max(80),
  branchId: z.preprocess(optionalBlank, z.string().min(1).optional()),
  contributionAmount: z.coerce.number().positive(),
  frequency: homeSusuFrequencySchema,
  meetingDay: z.preprocess(optionalBlank, z.string().trim().max(24).optional().nullable()),
  startDate: z.preprocess(optionalBlank, z.string().min(8).max(32).optional().nullable()),
  waitForAllPaid: z.boolean().optional(),
  smsEnabled: z.boolean().optional(),
  leaderUserId: z.preprocess(optionalBlank, z.string().min(1).optional().nullable())
});
export type CreateHomeSusuGroupInput = z.infer<typeof createHomeSusuGroupSchema>;

export const updateHomeSusuGroupSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  contributionAmount: z.number().positive().optional(),
  frequency: homeSusuFrequencySchema.optional(),
  meetingDay: z.string().trim().max(24).optional().nullable(),
  startDate: z.string().min(8).max(32).optional().nullable(),
  waitForAllPaid: z.boolean().optional(),
  smsEnabled: z.boolean().optional(),
  leaderUserId: z.string().min(1).optional().nullable(),
  status: z.enum(["draft", "recruiting", "cancelled"]).optional()
});
export type UpdateHomeSusuGroupInput = z.infer<typeof updateHomeSusuGroupSchema>;

export const addHomeSusuMemberSchema = z
  .object({
    fullName: z.string().trim().min(2).max(80),
    phone: z.string().trim().min(9).max(20)
  })
  .superRefine((value, ctx) => {
    const phoneError = validateCustomerPhoneNumber(value.phone);
    if (phoneError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["phone"], message: phoneError });
    }
  });
export type AddHomeSusuMemberInput = z.infer<typeof addHomeSusuMemberSchema>;

export const proposeHomeSusuMemberSchema = z
  .object({
    groupId: z.string().uuid(),
    fullName: z.string().trim().min(2).max(80),
    phone: z.string().trim().min(9).max(20)
  })
  .superRefine((value, ctx) => {
    const phoneError = validateCustomerPhoneNumber(value.phone);
    if (phoneError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["phone"], message: phoneError });
    }
  });
export type ProposeHomeSusuMemberInput = z.infer<typeof proposeHomeSusuMemberSchema>;

export const reviewHomeSusuMemberProposalSchema = z
  .object({
    action: z.enum(["approve", "reject"]),
    reason: z.string().trim().max(240).optional()
  })
  .superRefine((value, ctx) => {
    if (value.action === "reject" && (value.reason ?? "").trim().length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "Enter a reason"
      });
    }
  });
export type ReviewHomeSusuMemberProposalInput = z.infer<typeof reviewHomeSusuMemberProposalSchema>;

export type HomeSusuMemberProposalStatus = "pending" | "approved" | "rejected";

export type HomeSusuMemberProposal = {
  id: string;
  groupId: string;
  groupName: string;
  fullName: string;
  phone: string;
  status: HomeSusuMemberProposalStatus;
  submittedBy: string;
  submittedByName: string;
  submittedAt: string;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  memberId?: string | null;
};

/** Admin may add members before a cycle starts, or while collection is due. Frozen at payout. */
export function homeSusuAdminCanEditRoster(
  cycleStatus: HomeSusuCycleStatus | null | undefined
): boolean {
  return cycleStatus == null || cycleStatus === "collecting";
}

export const recordHomeSusuContributionSchema = z.object({
  memberId: z.string().uuid(),
  amount: z.number().positive().optional(),
  note: z.string().trim().max(200).optional()
});
export type RecordHomeSusuContributionInput = z.infer<typeof recordHomeSusuContributionSchema>;

export const submitHomeSusuCollectionSchema = z.object({
  groupId: z.string().uuid(),
  memberIds: z.array(z.string().uuid()).min(1).max(80),
  note: z.string().trim().max(200).optional()
});
export type SubmitHomeSusuCollectionInput = z.infer<typeof submitHomeSusuCollectionSchema>;

export const returnHomeSusuCollectionSchema = z.object({
  reason: z.string().trim().min(2).max(240)
});
export type ReturnHomeSusuCollectionInput = z.infer<typeof returnHomeSusuCollectionSchema>;

export type HomeSusuCollectionStatus = "submitted" | "posted" | "returned";

export type HomeSusuCollectionLine = {
  id: string;
  memberId: string;
  fullName: string;
  phone: string;
  amount: number;
  note?: string | null;
};

export type HomeSusuCollectionBatch = {
  id: string;
  groupId: string;
  groupName: string;
  cycleId: string;
  cycleNumber: number;
  collectorUserId: string;
  collectorName: string;
  status: HomeSusuCollectionStatus;
  submittedAt: string;
  reviewedAt?: string | null;
  reviewedBy?: string | null;
  reviewNote?: string | null;
  amount: number;
  memberCount: number;
  lines: HomeSusuCollectionLine[];
};

export type HomeSusuCollectDueMember = {
  memberId: string;
  fullName: string;
  phone: string;
  position: number;
  amount: number;
};

export type HomeSusuCollectGroupBook = {
  groupId: string;
  groupName: string;
  cycleId: string;
  cycleNumber: number;
  amount: number;
  due: HomeSusuCollectDueMember[];
};

export type HomeSusuCollectBook = {
  groups: HomeSusuCollectGroupBook[];
  batches: HomeSusuCollectionBatch[];
};

export const recordHomeSusuPayoutSchema = z.object({
  override: z.boolean().optional(),
  overrideReason: z.string().trim().max(240).optional()
});
export type RecordHomeSusuPayoutInput = z.infer<typeof recordHomeSusuPayoutSchema>;

export type HomeSusuMember = {
  id: string;
  groupId: string;
  fullName: string;
  phone: string;
  position: number;
  status: HomeSusuMemberStatus;
};

export type HomeSusuDirectoryMember = HomeSusuMember & {
  groupName: string;
  groupStatus: HomeSusuGroupStatus;
};

export type HomeSusuContribution = {
  id: string;
  cycleId: string;
  memberId: string;
  amount: number;
  collectedAt: string;
  collectedBy: string;
  note?: string | null;
};

export type HomeSusuCycle = {
  id: string;
  groupId: string;
  cycleNumber: number;
  memberCountSnapshot: number;
  contributionAmountSnapshot: number;
  expectedPot: number;
  status: HomeSusuCycleStatus;
  payoutMemberId?: string | null;
  payoutRecordedAt?: string | null;
  payoutOverride: boolean;
  payoutOverrideReason?: string | null;
  startedAt: string;
  closedAt?: string | null;
};

export type HomeSusuGroup = {
  id: string;
  tenantId: string;
  branchId: string;
  name: string;
  contributionAmount: number;
  frequency: HomeSusuFrequency;
  meetingDay?: string | null;
  startDate?: string | null;
  waitForAllPaid: boolean;
  smsEnabled: boolean;
  status: HomeSusuGroupStatus;
  currentCycleNumber: number;
  leaderUserId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  memberCount: number;
  activeCycleId?: string | null;
  activeCycleStatus?: HomeSusuCycleStatus | null;
  paidThisCycle: number;
  expectedPot: number;
};

export type HomeSusuGroupDetail = {
  group: HomeSusuGroup;
  members: HomeSusuMember[];
  cycle: HomeSusuCycle | null;
  contributions: HomeSusuContribution[];
  payoutRecipient: HomeSusuMember | null;
};

export type HomeSusuPublicView = {
  groupName: string;
  frequency: HomeSusuFrequency;
  contributionAmount: number;
  cycleNumber: number;
  expectedPot: number;
  memberCount: number;
  waitForAllPaid: boolean;
  yourName: string;
  yourPosition: number;
  youHavePaid: boolean;
  paidCount: number;
  payoutRecipientName: string | null;
  cycleStatus: HomeSusuCycleStatus | "none";
  members: Array<{
    position: number;
    displayName: string;
    paid: boolean;
    isYou: boolean;
  }>;
};

export type HomeSusuSummary = {
  groups: number;
  activeGroups: number;
  collectingCycles: number;
  members: number;
};

export function normalizeHomeSusuPhone(raw: string): string | null {
  return normalizeGhanaPhone(raw);
}

export function buildHomeSusuInviteMessage(input: {
  brand: string;
  groupName: string;
  amount: number;
  frequency: HomeSusuFrequency;
  trackUrl: string;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatAccountAmount(input.amount);
  return `${brand}: You joined ${input.groupName} Home Susu. Pay GHS ${amt} ${input.frequency}. Track: ${input.trackUrl}`;
}

export function buildHomeSusuContributionMessage(input: {
  brand: string;
  groupName: string;
  amount: number;
  paidCount: number;
  memberCount: number;
  expectedPot: number;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatAccountAmount(input.amount);
  const pot = formatAccountAmount(input.expectedPot);
  return `${brand}: ${input.groupName} — contribution GHS ${amt} recorded. ${input.paidCount}/${input.memberCount} paid. Pot GHS ${pot}.`;
}

export function buildHomeSusuPayoutMessage(input: {
  brand: string;
  groupName: string;
  recipientName: string;
  amount: number;
  cycleNumber: number;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatAccountAmount(input.amount);
  return `${brand}: ${input.groupName} cycle ${input.cycleNumber} paid GHS ${amt} to ${input.recipientName}.`;
}

export function buildHomeSusuCycleStartMessage(input: {
  brand: string;
  groupName: string;
  cycleNumber: number;
  recipientName: string;
  amount: number;
  memberCount: number;
}): string {
  const brand = input.brand.trim().slice(0, 36);
  const amt = formatAccountAmount(input.amount);
  const pot = formatAccountAmount(homeSusuExpectedPot(input.amount, input.memberCount));
  return `${brand}: ${input.groupName} cycle ${input.cycleNumber} started. This round pays ${input.recipientName}. Contribution GHS ${amt}; pot GHS ${pot}.`;
}
