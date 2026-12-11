import { randomBytes, randomUUID } from "node:crypto";
import {
  addHomeSusuMemberSchema,
  createHomeSusuGroupSchema,
  homeSusuAdminCanEditRoster,
  homeSusuExpectedPot,
  homeSusuPayoutPosition,
  normalizeHomeSusuPhone,
  proposeHomeSusuMemberSchema,
  recordHomeSusuContributionSchema,
  recordHomeSusuPayoutSchema,
  returnHomeSusuCollectionSchema,
  reviewHomeSusuMemberProposalSchema,
  submitHomeSusuCollectionSchema,
  updateHomeSusuGroupSchema,
  type AddHomeSusuMemberInput,
  type CreateHomeSusuGroupInput,
  type HomeSusuCollectBook,
  type HomeSusuCollectionBatch,
  type HomeSusuCollectionLine,
  type HomeSusuCollectionStatus,
  type HomeSusuContribution,
  type HomeSusuCycle,
  type HomeSusuCycleStatus,
  type HomeSusuDirectoryMember,
  type HomeSusuFrequency,
  type HomeSusuGroup,
  type HomeSusuGroupDetail,
  type HomeSusuGroupStatus,
  type HomeSusuMember,
  type HomeSusuMemberProposal,
  type HomeSusuMemberProposalStatus,
  type HomeSusuPublicView,
  type HomeSusuSummary,
  type ProposeHomeSusuMemberInput,
  type RecordHomeSusuContributionInput,
  type RecordHomeSusuPayoutInput,
  type ReturnHomeSusuCollectionInput,
  type ReviewHomeSusuMemberProposalInput,
  type SubmitHomeSusuCollectionInput,
  type UpdateHomeSusuGroupInput
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { listBranches, resolveBranchId } from "./branchService.js";
import { fetchTenantUserNameMap, userDisplayName } from "./userNameResolver.js";
import {
  notifyHomeSusuContribution,
  notifyHomeSusuCycleStart,
  notifyHomeSusuInvite,
  notifyHomeSusuPayout
} from "./homeSusuSmsService.js";

type Actor = {
  tenantId: string;
  userId: string;
  role: string;
  permissions: string[];
  scopeType: "head_office" | "branch";
  branchId?: string;
};

function requireDb() {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    throw new Error("Database is not configured");
  }
  return supabase;
}

function num(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function canSeeAllGroups(actor: Actor): boolean {
  return actor.role === "admin" || actor.role === "coordinator" || actor.role === "auditor" || actor.role === "accountant";
}

function isCollector(actor: Actor): boolean {
  return actor.role === "field_agent";
}

function assertGroupAccess(actor: Actor, group: { leader_user_id: string; branch_id: string }): void {
  if (canSeeAllGroups(actor) || isCollector(actor)) {
    if (actor.scopeType === "branch" && actor.branchId && actor.branchId !== String(group.branch_id)) {
      throw new Error("You do not have access to this Home Susu group");
    }
    return;
  }
  if (String(group.leader_user_id) !== actor.userId) {
    throw new Error("You do not have access to this Home Susu group");
  }
}

function newAccessToken(): string {
  return randomBytes(18).toString("base64url");
}

function mapMember(row: Record<string, unknown>): HomeSusuMember {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    fullName: String(row.full_name),
    phone: String(row.phone),
    position: num(row.position, 1),
    status: row.status === "left" ? "left" : "active"
  };
}

function mapCycleStatus(value: unknown): HomeSusuCycleStatus {
  const status = String(value);
  if (status === "ready_to_payout" || status === "paid" || status === "cancelled") {
    return status;
  }
  return "collecting";
}

function assertAdminMayAddMembers(open: Record<string, unknown> | null): void {
  const status = open ? mapCycleStatus(open.status) : null;
  if (!homeSusuAdminCanEditRoster(status)) {
    throw new Error("Admin can add members only when this cycle is due");
  }
}

function mapCycle(row: Record<string, unknown>): HomeSusuCycle {
  const status = String(row.status);
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    cycleNumber: num(row.cycle_number, 1),
    memberCountSnapshot: num(row.member_count_snapshot, 0),
    contributionAmountSnapshot: num(row.contribution_amount_snapshot, 0),
    expectedPot: num(row.expected_pot, 0),
    status:
      status === "ready_to_payout" || status === "paid" || status === "cancelled"
        ? status
        : "collecting",
    payoutMemberId: row.payout_member_id ? String(row.payout_member_id) : null,
    payoutRecordedAt: row.payout_recorded_at ? String(row.payout_recorded_at) : null,
    payoutOverride: Boolean(row.payout_override),
    payoutOverrideReason: row.payout_override_reason ? String(row.payout_override_reason) : null,
    startedAt: String(row.started_at),
    closedAt: row.closed_at ? String(row.closed_at) : null
  };
}

function mapContribution(row: Record<string, unknown>): HomeSusuContribution {
  return {
    id: String(row.id),
    cycleId: String(row.cycle_id),
    memberId: String(row.member_id),
    amount: num(row.amount, 0),
    collectedAt: String(row.collected_at),
    collectedBy: String(row.collected_by),
    note: row.note ? String(row.note) : null
  };
}

function mapGroup(
  row: Record<string, unknown>,
  extras: {
    memberCount: number;
    paidThisCycle: number;
    activeCycleId?: string | null;
    activeCycleStatus?: HomeSusuCycle["status"] | null;
  }
): HomeSusuGroup {
  const amount = num(row.contribution_amount, 0);
  const frequency = String(row.frequency) as HomeSusuFrequency;
  const status = String(row.status) as HomeSusuGroupStatus;
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    branchId: String(row.branch_id),
    name: String(row.name),
    contributionAmount: amount,
    frequency: frequency === "weekly" || frequency === "monthly" ? frequency : "daily",
    meetingDay: row.meeting_day ? String(row.meeting_day) : null,
    startDate: row.start_date ? String(row.start_date) : null,
    waitForAllPaid: row.wait_for_all_paid !== false,
    smsEnabled: row.sms_enabled !== false,
    status:
      status === "recruiting" ||
      status === "active" ||
      status === "completed" ||
      status === "cancelled"
        ? status
        : "draft",
    currentCycleNumber: num(row.current_cycle_number, 0),
    leaderUserId: String(row.leader_user_id),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    memberCount: extras.memberCount,
    activeCycleId: extras.activeCycleId ?? null,
    activeCycleStatus: extras.activeCycleStatus ?? null,
    paidThisCycle: extras.paidThisCycle,
    expectedPot: homeSusuExpectedPot(amount, extras.memberCount)
  };
}

async function writeAudit(input: {
  tenantId: string;
  groupId: string;
  cycleId?: string | null;
  actorId: string;
  action: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  const supabase = requireDb();
  await supabase.from("home_susu_audit").insert({
    id: randomUUID(),
    tenant_id: input.tenantId,
    group_id: input.groupId,
    cycle_id: input.cycleId ?? null,
    actor_user_id: input.actorId,
    action: input.action,
    payload: input.payload ?? {}
  });
}

async function loadGroupRow(tenantId: string, groupId: string): Promise<Record<string, unknown>> {
  const supabase = requireDb();
  const { data, error } = await supabase
    .from("home_susu_groups")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("id", groupId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!data) {
    throw new Error("Home Susu group not found");
  }
  return data as Record<string, unknown>;
}

async function listActiveMembers(groupId: string): Promise<Record<string, unknown>[]> {
  const supabase = requireDb();
  const { data, error } = await supabase
    .from("home_susu_members")
    .select("*")
    .eq("group_id", groupId)
    .eq("status", "active")
    .order("position", { ascending: true });
  if (error) {
    throw new Error(error.message);
  }
  return (data ?? []) as Record<string, unknown>[];
}

async function activeCollectingCycle(groupId: string): Promise<Record<string, unknown> | null> {
  const supabase = requireDb();
  const { data, error } = await supabase
    .from("home_susu_cycles")
    .select("*")
    .eq("group_id", groupId)
    .in("status", ["collecting", "ready_to_payout"])
    .order("cycle_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  return (data as Record<string, unknown> | null) ?? null;
}

function enrichFromCycles(
  groupId: string,
  memberCount: number,
  cycles: Record<string, unknown>[],
  contribs: Record<string, unknown>[]
): {
  memberCount: number;
  paidThisCycle: number;
  activeCycleId: string | null;
  activeCycleStatus: HomeSusuCycle["status"] | null;
} {
  const open = cycles.find(
    (c) => String(c.group_id) === groupId && (c.status === "collecting" || c.status === "ready_to_payout")
  );
  const paidThisCycle = open
    ? contribs.filter((c) => String(c.cycle_id) === String(open.id)).length
    : 0;
  return {
    memberCount,
    paidThisCycle,
    activeCycleId: open ? String(open.id) : null,
    activeCycleStatus: open
      ? open.status === "ready_to_payout"
        ? "ready_to_payout"
        : "collecting"
      : null
  };
}

export async function listHomeSusuGroups(
  actor: Actor,
  branchFilter?: string
): Promise<{ groups: HomeSusuGroup[]; summary: HomeSusuSummary }> {
  const supabase = requireDb();
  let query = supabase.from("home_susu_groups").select("*").eq("tenant_id", actor.tenantId);
  if (actor.scopeType === "branch" && actor.branchId) {
    query = query.eq("branch_id", actor.branchId);
  } else if (branchFilter) {
    query = query.eq("branch_id", branchFilter);
  }
  if (!canSeeAllGroups(actor) && !isCollector(actor)) {
    query = query.eq("leader_user_id", actor.userId);
  }
  const { data, error } = await query.order("created_at", { ascending: false });
  if (error) {
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const ids = rows.map((r) => String(r.id));
  const { data: memberRows } = ids.length
    ? await supabase
        .from("home_susu_members")
        .select("group_id, status")
        .eq("tenant_id", actor.tenantId)
        .in("group_id", ids)
    : { data: [] };
  const { data: cycleRows } = ids.length
    ? await supabase
        .from("home_susu_cycles")
        .select("*")
        .eq("tenant_id", actor.tenantId)
        .in("group_id", ids)
        .in("status", ["collecting", "ready_to_payout"])
    : { data: [] };
  const cycleIds = ((cycleRows ?? []) as Record<string, unknown>[]).map((c) => String(c.id));
  const { data: contribRows } = cycleIds.length
    ? await supabase.from("home_susu_contributions").select("cycle_id").in("cycle_id", cycleIds)
    : { data: [] };

  const memberCountByGroup = new Map<string, number>();
  for (const row of (memberRows ?? []) as { group_id: string; status: string }[]) {
    if (row.status !== "active") continue;
    memberCountByGroup.set(row.group_id, (memberCountByGroup.get(row.group_id) ?? 0) + 1);
  }
  const groups = rows.map((row) => {
    const id = String(row.id);
    return mapGroup(
      row,
      enrichFromCycles(
        id,
        memberCountByGroup.get(id) ?? 0,
        (cycleRows ?? []) as Record<string, unknown>[],
        (contribRows ?? []) as Record<string, unknown>[]
      )
    );
  });
  const summary: HomeSusuSummary = {
    groups: groups.length,
    activeGroups: groups.filter((g) => g.status === "active" || g.status === "recruiting").length,
    collectingCycles: groups.filter((g) => g.activeCycleStatus === "collecting" || g.activeCycleStatus === "ready_to_payout")
      .length,
    members: groups.reduce((sum, g) => sum + g.memberCount, 0)
  };
  return { groups, summary };
}

export async function listHomeSusuMembers(
  actor: Actor,
  branchFilter?: string
): Promise<{ members: HomeSusuDirectoryMember[] }> {
  const { groups } = await listHomeSusuGroups(actor, branchFilter);
  if (groups.length === 0) {
    return { members: [] };
  }
  const supabase = requireDb();
  const { data, error } = await supabase
    .from("home_susu_members")
    .select("*")
    .eq("tenant_id", actor.tenantId)
    .eq("status", "active")
    .in(
      "group_id",
      groups.map((g) => g.id)
    )
    .order("full_name", { ascending: true });
  if (error) {
    throw new Error(error.message);
  }
  const groupById = new Map(groups.map((g) => [g.id, g]));
  return {
    members: ((data ?? []) as Record<string, unknown>[]).map((row) => {
      const member = mapMember(row);
      const group = groupById.get(member.groupId);
      return {
        ...member,
        groupName: group?.name ?? "Group",
        groupStatus: group?.status ?? "draft"
      };
    })
  };
}

export async function getHomeSusuGroupDetail(actor: Actor, groupId: string): Promise<HomeSusuGroupDetail> {
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  const members = (await listActiveMembers(groupId)).map(mapMember);
  const cycleRow = await activeCollectingCycle(groupId);
  const supabase = requireDb();
  let contributions: HomeSusuContribution[] = [];
  if (cycleRow) {
    const { data, error } = await supabase
      .from("home_susu_contributions")
      .select("*")
      .eq("cycle_id", String(cycleRow.id));
    if (error) {
      throw new Error(error.message);
    }
    contributions = ((data ?? []) as Record<string, unknown>[]).map(mapContribution);
  }
  const extras = enrichFromCycles(
    groupId,
    members.length,
    cycleRow ? [cycleRow] : [],
    contributions.map((c) => ({ cycle_id: c.cycleId }))
  );
  const group = mapGroup(row, extras);
  const cycle = cycleRow ? mapCycle(cycleRow) : null;
  const payoutRecipient =
    cycle?.payoutMemberId ? members.find((m) => m.id === cycle.payoutMemberId) ?? null : null;
  return { group, members, cycle, contributions, payoutRecipient };
}

async function resolveHomeSusuBranchId(actor: Actor, requested?: string | null): Promise<string> {
  if (actor.scopeType === "branch" && actor.branchId) {
    return actor.branchId;
  }
  const ref = requested?.trim();
  if (ref && ref.toLowerCase() !== "all") {
    const resolved = await resolveBranchId(actor.tenantId, ref);
    if (resolved) {
      return resolved;
    }
  }
  const branches = await listBranches(actor.tenantId);
  const first = branches[0]?.id;
  if (!first) {
    throw new Error("Create a branch before starting Home Susu groups");
  }
  return first;
}

export async function createHomeSusuGroup(
  actor: Actor,
  input: CreateHomeSusuGroupInput
): Promise<HomeSusuGroup> {
  const parsed = createHomeSusuGroupSchema.parse(input);
  const supabase = requireDb();
  const branchId = await resolveHomeSusuBranchId(actor, parsed.branchId);
  const leaderUserId = parsed.leaderUserId?.trim() || actor.userId;
  const now = new Date().toISOString();
  const row = {
    id: randomUUID(),
    tenant_id: actor.tenantId,
    branch_id: branchId,
    name: parsed.name,
    contribution_amount: parsed.contributionAmount,
    frequency: parsed.frequency,
    meeting_day: parsed.meetingDay ?? null,
    start_date: parsed.startDate ?? null,
    wait_for_all_paid: parsed.waitForAllPaid ?? true,
    sms_enabled: parsed.smsEnabled ?? true,
    status: "recruiting",
    current_cycle_number: 0,
    leader_user_id: leaderUserId,
    created_by: actor.userId,
    created_at: now,
    updated_at: now
  };
  const { error } = await supabase.from("home_susu_groups").insert(row);
  if (error) {
    throw new Error(error.message);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId: row.id,
    actorId: actor.userId,
    action: "group.create",
    payload: { name: parsed.name, amount: parsed.contributionAmount }
  });
  return mapGroup(row, {
    memberCount: 0,
    paidThisCycle: 0,
    activeCycleId: null,
    activeCycleStatus: null
  });
}

export async function updateHomeSusuGroup(
  actor: Actor,
  groupId: string,
  input: UpdateHomeSusuGroupInput
): Promise<HomeSusuGroupDetail> {
  const parsed = updateHomeSusuGroupSchema.parse(input);
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  const open = await activeCollectingCycle(groupId);
  if (open && parsed.contributionAmount != null) {
    throw new Error("Cannot change contribution amount while a cycle is collecting");
  }
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (parsed.name) patch.name = parsed.name;
  if (parsed.contributionAmount != null) patch.contribution_amount = parsed.contributionAmount;
  if (parsed.frequency) patch.frequency = parsed.frequency;
  if (parsed.meetingDay !== undefined) patch.meeting_day = parsed.meetingDay;
  if (parsed.startDate !== undefined) patch.start_date = parsed.startDate;
  if (parsed.waitForAllPaid != null) patch.wait_for_all_paid = parsed.waitForAllPaid;
  if (parsed.smsEnabled != null) patch.sms_enabled = parsed.smsEnabled;
  if (parsed.leaderUserId) patch.leader_user_id = parsed.leaderUserId;
  if (parsed.status) patch.status = parsed.status;
  const supabase = requireDb();
  const { error } = await supabase
    .from("home_susu_groups")
    .update(patch)
    .eq("id", groupId)
    .eq("tenant_id", actor.tenantId);
  if (error) {
    throw new Error(error.message);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    actorId: actor.userId,
    action: "group.update",
    payload: parsed
  });
  return getHomeSusuGroupDetail(actor, groupId);
}

async function insertHomeSusuMemberRow(
  actor: Actor,
  groupRow: Record<string, unknown>,
  input: { fullName: string; phone: string }
): Promise<{ memberId: string; accessToken: string }> {
  const groupId = String(groupRow.id);
  if (String(groupRow.status) === "completed" || String(groupRow.status) === "cancelled") {
    throw new Error("This group is closed");
  }
  const open = await activeCollectingCycle(groupId);
  assertAdminMayAddMembers(open);
  const phoneKey = normalizeHomeSusuPhone(input.phone);
  if (!phoneKey) {
    throw new Error("Enter a valid Ghana phone number");
  }
  const existing = await listActiveMembers(groupId);
  const position = existing.length + 1;
  const accessToken = newAccessToken();
  const supabase = requireDb();
  const memberId = randomUUID();
  const { error } = await supabase.from("home_susu_members").insert({
    id: memberId,
    tenant_id: actor.tenantId,
    group_id: groupId,
    full_name: input.fullName,
    phone: input.phone.trim(),
    phone_key: phoneKey,
    position,
    access_token: accessToken,
    status: "active"
  });
  if (error) {
    if (/unique|duplicate/i.test(error.message)) {
      throw new Error("That phone number is already in this group");
    }
    throw new Error(error.message);
  }
  if (open && mapCycleStatus(open.status) === "collecting") {
    const count = existing.length + 1;
    const amount = num(open.contribution_amount_snapshot);
    const { error: cycleError } = await supabase
      .from("home_susu_cycles")
      .update({
        member_count_snapshot: count,
        expected_pot: homeSusuExpectedPot(amount, count)
      })
      .eq("id", String(open.id));
    if (cycleError) {
      throw new Error(cycleError.message);
    }
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    actorId: actor.userId,
    action: "member.add",
    payload: { memberId, fullName: input.fullName }
  });
  void notifyHomeSusuInvite({
    tenantId: actor.tenantId,
    groupSmsEnabled: groupRow.sms_enabled !== false,
    groupName: String(groupRow.name),
    amount: num(groupRow.contribution_amount),
    frequency: (String(groupRow.frequency) as HomeSusuFrequency) || "daily",
    phone: input.phone,
    accessToken,
    memberId
  });
  return { memberId, accessToken };
}

export async function addHomeSusuMember(
  actor: Actor,
  groupId: string,
  input: AddHomeSusuMemberInput
): Promise<HomeSusuGroupDetail> {
  const parsed = addHomeSusuMemberSchema.parse(input);
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  await insertHomeSusuMemberRow(actor, row, parsed);
  return getHomeSusuGroupDetail(actor, groupId);
}

function mapProposalStatus(value: unknown): HomeSusuMemberProposalStatus {
  if (value === "approved" || value === "rejected") {
    return value;
  }
  return "pending";
}

function mapProposal(
  row: Record<string, unknown>,
  extras: { groupName: string; submittedByName: string }
): HomeSusuMemberProposal {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    groupName: extras.groupName,
    fullName: String(row.full_name),
    phone: String(row.phone),
    status: mapProposalStatus(row.status),
    submittedBy: String(row.submitted_by),
    submittedByName: extras.submittedByName,
    submittedAt: String(row.submitted_at),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
    reviewNote: row.review_note ? String(row.review_note) : null,
    memberId: row.member_id ? String(row.member_id) : null
  };
}

export async function listHomeSusuMemberProposals(
  actor: Actor
): Promise<{ proposals: HomeSusuMemberProposal[] }> {
  const supabase = requireDb();
  let query = supabase
    .from("home_susu_member_proposals")
    .select("*")
    .eq("tenant_id", actor.tenantId)
    .order("submitted_at", { ascending: false })
    .limit(120);
  if (isCollector(actor) && !actor.permissions.includes("home_susu.members.manage")) {
    query = query.eq("submitted_by", actor.userId);
  }
  const { data, error } = await query;
  if (error) {
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const visible: Record<string, unknown>[] = [];
  const groupCache = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    try {
      const groupId = String(row.group_id);
      let group = groupCache.get(groupId);
      if (!group) {
        group = await loadGroupRow(actor.tenantId, groupId);
        groupCache.set(groupId, group);
      }
      assertGroupAccess(actor, { leader_user_id: String(group.leader_user_id), branch_id: String(group.branch_id) });
      visible.push(row);
    } catch {
      // skip
    }
  }
  const names = await fetchTenantUserNameMap(actor.tenantId);
  return {
    proposals: visible.map((row) => {
      const group = groupCache.get(String(row.group_id));
      const submitter = String(row.submitted_by);
      return mapProposal(row, {
        groupName: group ? String(group.name) : "Group",
        submittedByName: names.get(submitter) ?? userDisplayName(null, null, submitter)
      });
    })
  };
}

export async function proposeHomeSusuMember(
  actor: Actor,
  input: ProposeHomeSusuMemberInput
): Promise<HomeSusuMemberProposal> {
  const parsed = proposeHomeSusuMemberSchema.parse(input);
  const group = await loadGroupRow(actor.tenantId, parsed.groupId);
  assertGroupAccess(actor, { leader_user_id: String(group.leader_user_id), branch_id: String(group.branch_id) });
  if (String(group.status) === "completed" || String(group.status) === "cancelled") {
    throw new Error("This group is closed");
  }
  const phoneKey = normalizeHomeSusuPhone(parsed.phone);
  if (!phoneKey) {
    throw new Error("Enter a valid Ghana phone number");
  }
  const supabase = requireDb();
  const { data: existingMember } = await supabase
    .from("home_susu_members")
    .select("id")
    .eq("group_id", parsed.groupId)
    .eq("phone_key", phoneKey)
    .eq("status", "active")
    .maybeSingle();
  if (existingMember) {
    throw new Error("That phone number is already in this group");
  }
  const id = randomUUID();
  const { error } = await supabase.from("home_susu_member_proposals").insert({
    id,
    tenant_id: actor.tenantId,
    group_id: parsed.groupId,
    full_name: parsed.fullName,
    phone: parsed.phone.trim(),
    phone_key: phoneKey,
    status: "pending",
    submitted_by: actor.userId
  });
  if (error) {
    if (/unique|duplicate/i.test(error.message)) {
      throw new Error("That person is already waiting for admin");
    }
    throw new Error(error.message);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId: parsed.groupId,
    actorId: actor.userId,
    action: "member.propose",
    payload: { proposalId: id, fullName: parsed.fullName }
  });
  const { proposals } = await listHomeSusuMemberProposals(actor);
  const created = proposals.find((row) => row.id === id);
  if (!created) {
    throw new Error("Registration was sent but could not be reloaded");
  }
  return created;
}

export async function reviewHomeSusuMemberProposal(
  actor: Actor,
  proposalId: string,
  input: ReviewHomeSusuMemberProposalInput
): Promise<HomeSusuMemberProposal> {
  if (isCollector(actor)) {
    throw new Error("Only admin can approve a member registration");
  }
  const parsed = reviewHomeSusuMemberProposalSchema.parse(input);
  const supabase = requireDb();
  const { data: row, error } = await supabase
    .from("home_susu_member_proposals")
    .select("*")
    .eq("id", proposalId)
    .eq("tenant_id", actor.tenantId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!row) {
    throw new Error("Registration not found");
  }
  if (String(row.status) !== "pending") {
    throw new Error("This registration was already reviewed");
  }
  const group = await loadGroupRow(actor.tenantId, String(row.group_id));
  assertGroupAccess(actor, { leader_user_id: String(group.leader_user_id), branch_id: String(group.branch_id) });
  let memberId: string | null = null;
  if (parsed.action === "approve") {
    const inserted = await insertHomeSusuMemberRow(actor, group, {
      fullName: String(row.full_name),
      phone: String(row.phone)
    });
    memberId = inserted.memberId;
  }
  const { error: updateError } = await supabase
    .from("home_susu_member_proposals")
    .update({
      status: parsed.action === "approve" ? "approved" : "rejected",
      reviewed_by: actor.userId,
      reviewed_at: new Date().toISOString(),
      review_note: parsed.reason?.trim() || null,
      member_id: memberId
    })
    .eq("id", proposalId);
  if (updateError) {
    throw new Error(updateError.message);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId: String(row.group_id),
    actorId: actor.userId,
    action: parsed.action === "approve" ? "member.propose.approve" : "member.propose.reject",
    payload: { proposalId, memberId }
  });
  const { proposals } = await listHomeSusuMemberProposals(actor);
  const updated = proposals.find((item) => item.id === proposalId);
  if (!updated) {
    throw new Error("Reviewed registration could not be reloaded");
  }
  return updated;
}

export async function removeHomeSusuMember(
  actor: Actor,
  groupId: string,
  memberId: string
): Promise<HomeSusuGroupDetail> {
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  const open = await activeCollectingCycle(groupId);
  if (open) {
    throw new Error("Roster is frozen while a cycle is in progress");
  }
  const supabase = requireDb();
  const { error } = await supabase
    .from("home_susu_members")
    .update({ status: "left" })
    .eq("id", memberId)
    .eq("group_id", groupId);
  if (error) {
    throw new Error(error.message);
  }
  const remaining = await listActiveMembers(groupId);
  for (let i = 0; i < remaining.length; i += 1) {
    const id = String(remaining[i]!.id);
    await supabase.from("home_susu_members").update({ position: i + 1 }).eq("id", id);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    actorId: actor.userId,
    action: "member.remove",
    payload: { memberId }
  });
  return getHomeSusuGroupDetail(actor, groupId);
}

export async function startHomeSusuCycle(actor: Actor, groupId: string): Promise<HomeSusuGroupDetail> {
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  if (String(row.status) === "cancelled" || String(row.status) === "completed") {
    throw new Error("This group is closed");
  }
  const open = await activeCollectingCycle(groupId);
  if (open) {
    throw new Error("A cycle is already in progress");
  }
  const members = await listActiveMembers(groupId);
  if (members.length < 2) {
    throw new Error("Add at least two members before starting a cycle");
  }
  const cycleNumber = num(row.current_cycle_number, 0) + 1;
  const amount = num(row.contribution_amount);
  const expectedPot = homeSusuExpectedPot(amount, members.length);
  const payoutPos = homeSusuPayoutPosition(cycleNumber, members.length);
  const recipient = members.find((m) => num(m.position) === payoutPos) ?? members[0]!;
  const cycleId = randomUUID();
  const supabase = requireDb();
  const { error } = await supabase.from("home_susu_cycles").insert({
    id: cycleId,
    tenant_id: actor.tenantId,
    group_id: groupId,
    cycle_number: cycleNumber,
    member_count_snapshot: members.length,
    contribution_amount_snapshot: amount,
    expected_pot: expectedPot,
    status: "collecting",
    payout_member_id: String(recipient.id),
    payout_override: false
  });
  if (error) {
    throw new Error(error.message);
  }
  await supabase
    .from("home_susu_groups")
    .update({
      status: "active",
      current_cycle_number: cycleNumber,
      updated_at: new Date().toISOString()
    })
    .eq("id", groupId);
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    cycleId,
    actorId: actor.userId,
    action: "cycle.start",
    payload: { cycleNumber, expectedPot, payoutMemberId: recipient.id }
  });
  void notifyHomeSusuCycleStart({
    tenantId: actor.tenantId,
    groupSmsEnabled: row.sms_enabled !== false,
    groupName: String(row.name),
    cycleNumber,
    recipientName: String(recipient.full_name),
    amount,
    memberCount: members.length,
    phones: members.map((m) => String(m.phone)),
    cycleId
  });
  return getHomeSusuGroupDetail(actor, groupId);
}

export async function recordHomeSusuContribution(
  actor: Actor,
  groupId: string,
  input: RecordHomeSusuContributionInput
): Promise<HomeSusuGroupDetail> {
  if (isCollector(actor)) {
    throw new Error("Collectors send rounds to admin for review instead of marking paid");
  }
  const parsed = recordHomeSusuContributionSchema.parse(input);
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  const cycleRow = await activeCollectingCycle(groupId);
  if (!cycleRow) {
    throw new Error("Start a cycle before recording contributions");
  }
  const members = await listActiveMembers(groupId);
  const member = members.find((m) => String(m.id) === parsed.memberId);
  if (!member) {
    throw new Error("Member is not in this group");
  }
  const amount = parsed.amount ?? num(cycleRow.contribution_amount_snapshot);
  const contributionId = randomUUID();
  const supabase = requireDb();
  const { error } = await supabase.from("home_susu_contributions").insert({
    id: contributionId,
    tenant_id: actor.tenantId,
    cycle_id: String(cycleRow.id),
    member_id: parsed.memberId,
    amount,
    collected_by: actor.userId,
    note: parsed.note ?? null
  });
  if (error) {
    if (/unique|duplicate/i.test(error.message)) {
      throw new Error("This member has already paid for this cycle");
    }
    throw new Error(error.message);
  }
  const { count } = await supabase
    .from("home_susu_contributions")
    .select("id", { count: "exact", head: true })
    .eq("cycle_id", String(cycleRow.id));
  const paidCount = count ?? 0;
  const memberCount = num(cycleRow.member_count_snapshot);
  if (paidCount >= memberCount && cycleRow.status === "collecting") {
    await supabase
      .from("home_susu_cycles")
      .update({ status: "ready_to_payout" })
      .eq("id", String(cycleRow.id));
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    cycleId: String(cycleRow.id),
    actorId: actor.userId,
    action: "contribution.record",
    payload: { memberId: parsed.memberId, amount }
  });
  void notifyHomeSusuContribution({
    tenantId: actor.tenantId,
    groupSmsEnabled: row.sms_enabled !== false,
    groupName: String(row.name),
    amount,
    paidCount,
    memberCount,
    expectedPot: num(cycleRow.expected_pot),
    phone: String(member.phone),
    contributionId
  });
  return getHomeSusuGroupDetail(actor, groupId);
}

export async function recordHomeSusuPayout(
  actor: Actor,
  groupId: string,
  input: RecordHomeSusuPayoutInput
): Promise<HomeSusuGroupDetail> {
  const parsed = recordHomeSusuPayoutSchema.parse(input);
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  const cycleRow = await activeCollectingCycle(groupId);
  if (!cycleRow) {
    throw new Error("No cycle is waiting for payout");
  }
  const supabase = requireDb();
  const { count } = await supabase
    .from("home_susu_contributions")
    .select("id", { count: "exact", head: true })
    .eq("cycle_id", String(cycleRow.id));
  const paidCount = count ?? 0;
  const memberCount = num(cycleRow.member_count_snapshot);
  const wait = row.wait_for_all_paid !== false;
  if (wait && paidCount < memberCount) {
    if (!parsed.override) {
      throw new Error("Wait until every member has paid, or record an audited override");
    }
    if (!actor.permissions.includes("home_susu.payout.override")) {
      throw new Error("You cannot override wait-for-all-paid");
    }
    if (!parsed.overrideReason?.trim()) {
      throw new Error("Enter a reason for paying before everyone has contributed");
    }
  }
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("home_susu_cycles")
    .update({
      status: "paid",
      payout_recorded_at: now,
      payout_override: Boolean(parsed.override && paidCount < memberCount),
      payout_override_reason: parsed.overrideReason?.trim() || null,
      closed_at: now
    })
    .eq("id", String(cycleRow.id));
  if (error) {
    throw new Error(error.message);
  }
  const members = await listActiveMembers(groupId);
  const recipient = members.find((m) => String(m.id) === String(cycleRow.payout_member_id));
  const completed = num(cycleRow.cycle_number) >= members.length;
  await supabase
    .from("home_susu_groups")
    .update({
      status: completed ? "completed" : "active",
      updated_at: now
    })
    .eq("id", groupId);
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    cycleId: String(cycleRow.id),
    actorId: actor.userId,
    action: "payout.record",
    payload: {
      override: parsed.override ?? false,
      reason: parsed.overrideReason ?? null,
      amount: num(cycleRow.expected_pot)
    }
  });
  void notifyHomeSusuPayout({
    tenantId: actor.tenantId,
    groupSmsEnabled: row.sms_enabled !== false,
    groupName: String(row.name),
    recipientName: recipient ? String(recipient.full_name) : "member",
    amount: num(cycleRow.expected_pot),
    cycleNumber: num(cycleRow.cycle_number),
    phones: members.map((m) => String(m.phone)),
    cycleId: String(cycleRow.id)
  });
  return getHomeSusuGroupDetail(actor, groupId);
}

export async function resendHomeSusuInvite(
  actor: Actor,
  groupId: string,
  memberId: string
): Promise<{ sent: boolean }> {
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  const supabase = requireDb();
  const { data, error } = await supabase
    .from("home_susu_members")
    .select("*")
    .eq("id", memberId)
    .eq("group_id", groupId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!data) {
    throw new Error("Member not found");
  }
  await notifyHomeSusuInvite({
    tenantId: actor.tenantId,
    groupSmsEnabled: row.sms_enabled !== false,
    groupName: String(row.name),
    amount: num(row.contribution_amount),
    frequency: (String(row.frequency) as HomeSusuFrequency) || "daily",
    phone: String(data.phone),
    accessToken: String(data.access_token),
    memberId,
    idempotencySuffix: new Date().toISOString().slice(0, 16)
  });
  return { sent: true };
}

export async function getHomeSusuPublicView(token: string): Promise<HomeSusuPublicView> {
  const supabase = requireDb();
  const { data: member, error } = await supabase
    .from("home_susu_members")
    .select("*")
    .eq("access_token", token)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!member) {
    throw new Error("Link is invalid or expired");
  }
  const { data: group } = await supabase
    .from("home_susu_groups")
    .select("*")
    .eq("id", String(member.group_id))
    .maybeSingle();
  if (!group) {
    throw new Error("Group not found");
  }
  const members = await listActiveMembers(String(group.id));
  const cycleRow = await activeCollectingCycle(String(group.id));
  let paidIds = new Set<string>();
  if (cycleRow) {
    const { data: contribs } = await supabase
      .from("home_susu_contributions")
      .select("member_id")
      .eq("cycle_id", String(cycleRow.id));
    paidIds = new Set(((contribs ?? []) as { member_id: string }[]).map((c) => c.member_id));
  }
  const youId = String(member.id);
  const recipient = cycleRow
    ? members.find((m) => String(m.id) === String(cycleRow.payout_member_id))
    : null;
  const frequency = String(group.frequency) as HomeSusuFrequency;
  return {
    groupName: String(group.name),
    frequency: frequency === "weekly" || frequency === "monthly" ? frequency : "daily",
    contributionAmount: num(group.contribution_amount),
    cycleNumber: cycleRow ? num(cycleRow.cycle_number) : num(group.current_cycle_number),
    expectedPot: cycleRow
      ? num(cycleRow.expected_pot)
      : homeSusuExpectedPot(num(group.contribution_amount), members.length),
    memberCount: members.length,
    waitForAllPaid: group.wait_for_all_paid !== false,
    yourName: String(member.full_name),
    yourPosition: num(member.position),
    youHavePaid: paidIds.has(youId),
    paidCount: paidIds.size,
    payoutRecipientName: recipient ? String(recipient.full_name) : null,
    cycleStatus: cycleRow
      ? cycleRow.status === "ready_to_payout"
        ? "ready_to_payout"
        : cycleRow.status === "paid"
          ? "paid"
          : "collecting"
      : "none",
    members: members.map((m) => {
      const id = String(m.id);
      const isYou = id === youId;
      const full = String(m.full_name);
      return {
        position: num(m.position),
        displayName: isYou ? full : `${full.slice(0, 1)}***`,
        paid: paidIds.has(id),
        isYou
      };
    })
  };
}

function mapCollectionStatus(value: unknown): HomeSusuCollectionStatus {
  if (value === "posted" || value === "returned") {
    return value;
  }
  return "submitted";
}

async function hydrateCollectionBatches(
  actor: Actor,
  batchRows: Record<string, unknown>[]
): Promise<HomeSusuCollectionBatch[]> {
  if (batchRows.length === 0) {
    return [];
  }
  const supabase = requireDb();
  const batchIds = batchRows.map((row) => String(row.id));
  const groupIds = [...new Set(batchRows.map((row) => String(row.group_id)))];
  const cycleIds = [...new Set(batchRows.map((row) => String(row.cycle_id)))];
  const { data: lineRows, error: lineError } = await supabase
    .from("home_susu_collection_lines")
    .select("*")
    .in("batch_id", batchIds);
  if (lineError) {
    throw new Error(lineError.message);
  }
  const memberIds = [
    ...new Set(((lineRows ?? []) as Record<string, unknown>[]).map((row) => String(row.member_id)))
  ];
  const { data: memberRows } = memberIds.length
    ? await supabase
        .from("home_susu_members")
        .select("id, full_name, phone, group_id")
        .eq("tenant_id", actor.tenantId)
        .in("id", memberIds)
    : { data: [] };
  const { data: groupRows } = await supabase
    .from("home_susu_groups")
    .select("id, name")
    .in("id", groupIds);
  const { data: cycleRows } = await supabase
    .from("home_susu_cycles")
    .select("id, cycle_number")
    .in("id", cycleIds);
  const names = await fetchTenantUserNameMap(actor.tenantId);
  const memberById = new Map(
    ((memberRows ?? []) as Record<string, unknown>[]).map((row) => [String(row.id), row])
  );
  const groupById = new Map(((groupRows ?? []) as Record<string, unknown>[]).map((row) => [String(row.id), row]));
  const cycleById = new Map(((cycleRows ?? []) as Record<string, unknown>[]).map((row) => [String(row.id), row]));
  const linesByBatch = new Map<string, HomeSusuCollectionLine[]>();
  for (const row of (lineRows ?? []) as Record<string, unknown>[]) {
    const batchId = String(row.batch_id);
    const member = memberById.get(String(row.member_id));
    const line: HomeSusuCollectionLine = {
      id: String(row.id),
      memberId: String(row.member_id),
      fullName: member ? String(member.full_name) : "Member",
      phone: member ? String(member.phone) : "",
      amount: num(row.amount),
      note: row.note ? String(row.note) : null
    };
    const list = linesByBatch.get(batchId) ?? [];
    list.push(line);
    linesByBatch.set(batchId, list);
  }
  return batchRows.map((row) => {
    const lines = linesByBatch.get(String(row.id)) ?? [];
    const group = groupById.get(String(row.group_id));
    const cycle = cycleById.get(String(row.cycle_id));
    const collectorId = String(row.collector_user_id);
    return {
      id: String(row.id),
      groupId: String(row.group_id),
      groupName: group ? String(group.name) : "Group",
      cycleId: String(row.cycle_id),
      cycleNumber: cycle ? num(cycle.cycle_number, 1) : 1,
      collectorUserId: collectorId,
      collectorName: names.get(collectorId) ?? userDisplayName(null, null, collectorId),
      status: mapCollectionStatus(row.status),
      submittedAt: String(row.submitted_at),
      reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
      reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
      reviewNote: row.review_note ? String(row.review_note) : null,
      amount: lines.reduce((sum, line) => sum + line.amount, 0),
      memberCount: lines.length,
      lines
    };
  });
}

export async function listHomeSusuCollections(actor: Actor): Promise<{ batches: HomeSusuCollectionBatch[] }> {
  const supabase = requireDb();
  let query = supabase
    .from("home_susu_collection_batches")
    .select("*")
    .eq("tenant_id", actor.tenantId)
    .order("submitted_at", { ascending: false })
    .limit(80);
  if (isCollector(actor)) {
    query = query.eq("collector_user_id", actor.userId);
  }
  const { data, error } = await query;
  if (error) {
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Record<string, unknown>[];
  const visible = [];
  for (const row of rows) {
    try {
      const group = await loadGroupRow(actor.tenantId, String(row.group_id));
      assertGroupAccess(actor, { leader_user_id: String(group.leader_user_id), branch_id: String(group.branch_id) });
      visible.push(row);
    } catch {
      // skip out of scope
    }
  }
  return { batches: await hydrateCollectionBatches(actor, visible) };
}

export async function getHomeSusuCollectBook(actor: Actor): Promise<HomeSusuCollectBook> {
  const { groups } = await listHomeSusuGroups(actor);
  const open = groups.filter(
    (g) => g.activeCycleId && (g.activeCycleStatus === "collecting" || g.activeCycleStatus === "ready_to_payout")
  );
  const { batches } = await listHomeSusuCollections(actor);
  if (open.length === 0) {
    return { groups: [], batches };
  }
  const supabase = requireDb();
  const groupIds = open.map((g) => g.id);
  const cycleIds = open.map((g) => g.activeCycleId!).filter(Boolean);
  const { data: memberRows } = await supabase
    .from("home_susu_members")
    .select("*")
    .eq("tenant_id", actor.tenantId)
    .eq("status", "active")
    .in("group_id", groupIds)
    .order("position", { ascending: true });
  const { data: paidRows } = await supabase
    .from("home_susu_contributions")
    .select("cycle_id, member_id")
    .in("cycle_id", cycleIds);
  const { data: heldRows } = await supabase
    .from("home_susu_collection_batches")
    .select("id, cycle_id, status")
    .eq("tenant_id", actor.tenantId)
    .eq("status", "submitted")
    .in("cycle_id", cycleIds);
  const heldIds = ((heldRows ?? []) as { id: string }[]).map((row) => row.id);
  const { data: heldLines } = heldIds.length
    ? await supabase.from("home_susu_collection_lines").select("batch_id, member_id").in("batch_id", heldIds)
    : { data: [] };
  const paid = new Set(
    ((paidRows ?? []) as { cycle_id: string; member_id: string }[]).map((row) => `${row.cycle_id}:${row.member_id}`)
  );
  const held = new Set(
    ((heldLines ?? []) as { member_id: string }[]).map((row) => String(row.member_id))
  );
  const membersByGroup = new Map<string, Record<string, unknown>[]>();
  for (const row of (memberRows ?? []) as Record<string, unknown>[]) {
    const gid = String(row.group_id);
    const list = membersByGroup.get(gid) ?? [];
    list.push(row);
    membersByGroup.set(gid, list);
  }
  return {
    groups: open.map((group) => {
      const cycleId = group.activeCycleId!;
      const due = (membersByGroup.get(group.id) ?? [])
        .map(mapMember)
        .filter((member) => !paid.has(`${cycleId}:${member.id}`) && !held.has(member.id))
        .map((member) => ({
          memberId: member.id,
          fullName: member.fullName,
          phone: member.phone,
          position: member.position,
          amount: group.contributionAmount
        }));
      return {
        groupId: group.id,
        groupName: group.name,
        cycleId,
        cycleNumber: group.currentCycleNumber,
        amount: group.contributionAmount,
        due
      };
    }),
    batches
  };
}

export async function submitHomeSusuCollection(
  actor: Actor,
  input: SubmitHomeSusuCollectionInput
): Promise<HomeSusuCollectionBatch> {
  const parsed = submitHomeSusuCollectionSchema.parse(input);
  const uniqueIds = [...new Set(parsed.memberIds)];
  const groupRow = await loadGroupRow(actor.tenantId, parsed.groupId);
  assertGroupAccess(actor, { leader_user_id: String(groupRow.leader_user_id), branch_id: String(groupRow.branch_id) });
  const cycleRow = await activeCollectingCycle(parsed.groupId);
  if (!cycleRow) {
    throw new Error("Start a cycle before collecting");
  }
  const members = await listActiveMembers(parsed.groupId);
  const memberById = new Map(members.map((row) => [String(row.id), row]));
  for (const id of uniqueIds) {
    if (!memberById.has(id)) {
      throw new Error("One of the selected people is not in this group");
    }
  }
  const supabase = requireDb();
  const cycleId = String(cycleRow.id);
  const { data: paidRows } = await supabase
    .from("home_susu_contributions")
    .select("member_id")
    .eq("cycle_id", cycleId)
    .in("member_id", uniqueIds);
  if ((paidRows ?? []).length > 0) {
    throw new Error("One of the selected members is already marked paid");
  }
  const { data: heldBatches } = await supabase
    .from("home_susu_collection_batches")
    .select("id")
    .eq("cycle_id", cycleId)
    .eq("status", "submitted");
  const heldIds = ((heldBatches ?? []) as { id: string }[]).map((row) => row.id);
  if (heldIds.length > 0) {
    const { data: heldLines } = await supabase
      .from("home_susu_collection_lines")
      .select("member_id")
      .in("batch_id", heldIds)
      .in("member_id", uniqueIds);
    if ((heldLines ?? []).length > 0) {
      throw new Error("One of the selected members is already in a round waiting for admin");
    }
  }
  const batchId = randomUUID();
  const amount = num(cycleRow.contribution_amount_snapshot);
  const { error: batchError } = await supabase.from("home_susu_collection_batches").insert({
    id: batchId,
    tenant_id: actor.tenantId,
    group_id: parsed.groupId,
    cycle_id: cycleId,
    collector_user_id: actor.userId,
    status: "submitted",
    review_note: parsed.note ?? null
  });
  if (batchError) {
    throw new Error(batchError.message);
  }
  const { error: lineError } = await supabase.from("home_susu_collection_lines").insert(
    uniqueIds.map((memberId) => ({
      tenant_id: actor.tenantId,
      batch_id: batchId,
      member_id: memberId,
      amount,
      note: parsed.note ?? null
    }))
  );
  if (lineError) {
    await supabase.from("home_susu_collection_batches").delete().eq("id", batchId);
    throw new Error(lineError.message);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId: parsed.groupId,
    cycleId,
    actorId: actor.userId,
    action: "collection.submit",
    payload: { batchId, memberIds: uniqueIds }
  });
  const { batches } = await listHomeSusuCollections(actor);
  const created = batches.find((row) => row.id === batchId);
  if (!created) {
    throw new Error("Collection was sent but could not be reloaded");
  }
  return created;
}

export async function postHomeSusuCollection(actor: Actor, batchId: string): Promise<HomeSusuCollectionBatch> {
  if (isCollector(actor)) {
    throw new Error("Only admin can post a collector round");
  }
  const supabase = requireDb();
  const { data: batch, error } = await supabase
    .from("home_susu_collection_batches")
    .select("*")
    .eq("id", batchId)
    .eq("tenant_id", actor.tenantId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!batch) {
    throw new Error("Collection not found");
  }
  if (String(batch.status) !== "submitted") {
    throw new Error("This round is not waiting for review");
  }
  const groupId = String(batch.group_id);
  const groupRow = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(groupRow.leader_user_id), branch_id: String(groupRow.branch_id) });
  const { data: lines, error: lineError } = await supabase
    .from("home_susu_collection_lines")
    .select("*")
    .eq("batch_id", batchId);
  if (lineError) {
    throw new Error(lineError.message);
  }
  for (const line of (lines ?? []) as Record<string, unknown>[]) {
    try {
      await recordHomeSusuContribution(actor, groupId, {
        memberId: String(line.member_id),
        amount: num(line.amount),
        note: line.note ? String(line.note) : undefined
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to post collection";
      if (!/already paid/i.test(message)) {
        throw err;
      }
    }
  }
  const { error: updateError } = await supabase
    .from("home_susu_collection_batches")
    .update({
      status: "posted",
      reviewed_at: new Date().toISOString(),
      reviewed_by: actor.userId
    })
    .eq("id", batchId);
  if (updateError) {
    throw new Error(updateError.message);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    cycleId: String(batch.cycle_id),
    actorId: actor.userId,
    action: "collection.post",
    payload: { batchId }
  });
  const { batches } = await listHomeSusuCollections(actor);
  const posted = batches.find((row) => row.id === batchId);
  if (!posted) {
    throw new Error("Posted collection could not be reloaded");
  }
  return posted;
}

export async function returnHomeSusuCollection(
  actor: Actor,
  batchId: string,
  input: ReturnHomeSusuCollectionInput
): Promise<HomeSusuCollectionBatch> {
  if (isCollector(actor)) {
    throw new Error("Only admin can return a collector round");
  }
  const parsed = returnHomeSusuCollectionSchema.parse(input);
  const supabase = requireDb();
  const { data: batch, error } = await supabase
    .from("home_susu_collection_batches")
    .select("*")
    .eq("id", batchId)
    .eq("tenant_id", actor.tenantId)
    .maybeSingle();
  if (error) {
    throw new Error(error.message);
  }
  if (!batch) {
    throw new Error("Collection not found");
  }
  if (String(batch.status) !== "submitted") {
    throw new Error("This round is not waiting for review");
  }
  const groupRow = await loadGroupRow(actor.tenantId, String(batch.group_id));
  assertGroupAccess(actor, { leader_user_id: String(groupRow.leader_user_id), branch_id: String(groupRow.branch_id) });
  const { error: updateError } = await supabase
    .from("home_susu_collection_batches")
    .update({
      status: "returned",
      reviewed_at: new Date().toISOString(),
      reviewed_by: actor.userId,
      review_note: parsed.reason
    })
    .eq("id", batchId);
  if (updateError) {
    throw new Error(updateError.message);
  }
  await writeAudit({
    tenantId: actor.tenantId,
    groupId: String(batch.group_id),
    cycleId: String(batch.cycle_id),
    actorId: actor.userId,
    action: "collection.return",
    payload: { batchId, reason: parsed.reason }
  });
  const { batches } = await listHomeSusuCollections(actor);
  const returned = batches.find((row) => row.id === batchId);
  if (!returned) {
    throw new Error("Returned collection could not be reloaded");
  }
  return returned;
}
