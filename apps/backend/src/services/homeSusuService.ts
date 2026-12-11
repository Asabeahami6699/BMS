import { randomBytes, randomUUID } from "node:crypto";
import {
  addHomeSusuMemberSchema,
  createHomeSusuGroupSchema,
  homeSusuExpectedPot,
  homeSusuPayoutPosition,
  normalizeHomeSusuPhone,
  recordHomeSusuContributionSchema,
  recordHomeSusuPayoutSchema,
  updateHomeSusuGroupSchema,
  type AddHomeSusuMemberInput,
  type CreateHomeSusuGroupInput,
  type HomeSusuContribution,
  type HomeSusuCycle,
  type HomeSusuFrequency,
  type HomeSusuGroup,
  type HomeSusuGroupDetail,
  type HomeSusuGroupStatus,
  type HomeSusuMember,
  type HomeSusuPublicView,
  type HomeSusuSummary,
  type RecordHomeSusuContributionInput,
  type RecordHomeSusuPayoutInput,
  type UpdateHomeSusuGroupInput
} from "@bms/shared";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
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

function assertGroupAccess(actor: Actor, group: { leader_user_id: string; branch_id: string }): void {
  if (canSeeAllGroups(actor)) {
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
  if (!canSeeAllGroups(actor)) {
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

export async function createHomeSusuGroup(
  actor: Actor,
  input: CreateHomeSusuGroupInput
): Promise<HomeSusuGroup> {
  const parsed = createHomeSusuGroupSchema.parse(input);
  const supabase = requireDb();
  const branchId =
    actor.scopeType === "branch" && actor.branchId ? actor.branchId : parsed.branchId;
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

export async function addHomeSusuMember(
  actor: Actor,
  groupId: string,
  input: AddHomeSusuMemberInput
): Promise<HomeSusuGroupDetail> {
  const parsed = addHomeSusuMemberSchema.parse(input);
  const row = await loadGroupRow(actor.tenantId, groupId);
  assertGroupAccess(actor, { leader_user_id: String(row.leader_user_id), branch_id: String(row.branch_id) });
  if (String(row.status) === "completed" || String(row.status) === "cancelled") {
    throw new Error("This group is closed");
  }
  const open = await activeCollectingCycle(groupId);
  if (open) {
    throw new Error("Roster is frozen while a cycle is in progress");
  }
  const phoneKey = normalizeHomeSusuPhone(parsed.phone);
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
    full_name: parsed.fullName,
    phone: parsed.phone.trim(),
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
  await writeAudit({
    tenantId: actor.tenantId,
    groupId,
    actorId: actor.userId,
    action: "member.add",
    payload: { memberId, fullName: parsed.fullName }
  });
  void notifyHomeSusuInvite({
    tenantId: actor.tenantId,
    groupSmsEnabled: row.sms_enabled !== false,
    groupName: String(row.name),
    amount: num(row.contribution_amount),
    frequency: (String(row.frequency) as HomeSusuFrequency) || "daily",
    phone: parsed.phone,
    accessToken,
    memberId
  });
  return getHomeSusuGroupDetail(actor, groupId);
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
    phones: members.map((m) => String(m.phone)),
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
