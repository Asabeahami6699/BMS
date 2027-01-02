import {
  CUSTOMER_APP_REQUESTER_ID,
  CUSTOMER_APP_CANCEL_REASON,
  customerAccountMomoLookupSchema,
  customerAccountWithdrawalCancelSchema,
  customerAccountWithdrawalRequestSchema,
  formatAccountAmount,
  type CustomerAccountMomoLookupResult,
  type CustomerAccountNotification,
  type CustomerAccountWithdrawal
} from "@bms/shared";
import { randomUUID } from "node:crypto";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import {
  cancelCustomerAccountWithdrawalRow,
  insertCustomerAccountWithdrawalRow,
  isCustomerAppDisclosure,
  isOpenCustomerWithdrawal,
  listCustomerAccountWithdrawalRows,
  mapCustomerAccountWithdrawal
} from "./balanceDisclosureService.js";
import { getCustomerById, getCustomerWithdrawableBalance } from "./customerService.js";
import { isCustomerWithdrawalEnabled } from "./customerAccountService.js";
import type { CustomerAccountSession } from "./customerAccountService.js";
import { verifyCustomerAccountPin } from "./customerAccountPinService.js";
import { resolveGhanaMomoAccountName } from "./momoLookupService.js";
import { notifyTenantStaff } from "./notificationService.js";
import { getRegistrationFormSetup } from "./registrationFormService.js";

type NotificationRow = {
  id: string;
  tenant_id: string;
  customer_id: string;
  kind: string;
  title: string;
  body: string;
  withdrawal_id: string | null;
  read_at: string | null;
  created_at: string;
};

const memoryNotifications = new Map<string, NotificationRow[]>();

function notificationKey(tenantId: string, customerId: string): string {
  return `${tenantId}:${customerId}`;
}

function mapNotification(row: NotificationRow): CustomerAccountNotification {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    withdrawalId: row.withdrawal_id ?? undefined,
    readAt: row.read_at,
    createdAt: row.created_at
  };
}

async function assertWithdrawalsOpen(tenantId: string): Promise<void> {
  if (!(await isCustomerWithdrawalEnabled(tenantId))) {
    throw new Error("Withdrawals are not enabled on this customer app.");
  }
}

export async function notifyCustomerAccount(input: {
  tenantId: string;
  customerId: string;
  kind: string;
  title: string;
  body: string;
  withdrawalId?: string;
}): Promise<void> {
  const row: NotificationRow = {
    id: randomUUID(),
    tenant_id: input.tenantId,
    customer_id: input.customerId,
    kind: input.kind,
    title: input.title,
    body: input.body,
    withdrawal_id: input.withdrawalId ?? null,
    read_at: null,
    created_at: new Date().toISOString()
  };
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { error } = await supabase.from("customer_account_notifications").insert({
      id: row.id,
      tenant_id: row.tenant_id,
      customer_id: row.customer_id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      withdrawal_id: row.withdrawal_id
    });
    if (error) {
      if (/customer_account_notifications/i.test(error.message)) {
        return;
      }
      throw new Error(error.message);
    }
    return;
  }
  const key = notificationKey(input.tenantId, input.customerId);
  memoryNotifications.set(key, [row, ...(memoryNotifications.get(key) ?? [])]);
}

export async function listCustomerAccountNotifications(
  session: CustomerAccountSession
): Promise<CustomerAccountNotification[]> {
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("customer_account_notifications")
      .select("id, tenant_id, customer_id, kind, title, body, withdrawal_id, read_at, created_at")
      .eq("tenant_id", session.tenantId)
      .eq("customer_id", session.customerId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) {
      if (/customer_account_notifications/i.test(error.message)) {
        return [];
      }
      throw new Error("Could not load notifications");
    }
    return (data ?? []).map((row) => mapNotification(row as NotificationRow));
  }
  return (memoryNotifications.get(notificationKey(session.tenantId, session.customerId)) ?? []).map(
    mapNotification
  );
}

export async function markCustomerAccountNotificationsRead(
  session: CustomerAccountSession,
  notificationId?: string
): Promise<CustomerAccountNotification[]> {
  const now = new Date().toISOString();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    let query = supabase
      .from("customer_account_notifications")
      .update({ read_at: now })
      .eq("tenant_id", session.tenantId)
      .eq("customer_id", session.customerId)
      .is("read_at", null);
    if (notificationId) {
      query = query.eq("id", notificationId);
    }
    const { error } = await query;
    if (error && !/customer_account_notifications/i.test(error.message)) {
      throw new Error("Could not update notifications");
    }
    return listCustomerAccountNotifications(session);
  }
  const key = notificationKey(session.tenantId, session.customerId);
  const rows = memoryNotifications.get(key) ?? [];
  for (const row of rows) {
    if (!row.read_at && (!notificationId || row.id === notificationId)) {
      row.read_at = now;
    }
  }
  memoryNotifications.set(key, rows);
  return rows.map(mapNotification);
}

export async function getCustomerAccountWithdrawalHomeBits(
  tenantId: string,
  customerId: string
): Promise<{
  pendingWithdrawal: CustomerAccountWithdrawal | null;
  unreadNotificationCount: number;
}> {
  const rows = await listCustomerAccountWithdrawalRows(tenantId, customerId);
  const pending = rows.find((row) => isOpenCustomerWithdrawal(row));
  const notifications = await listCustomerAccountNotifications({
    tenantId,
    customerId,
    phone: "",
    tokenHash: "",
    balanceUnlockedUntil: null,
    amountsUnlockedUntil: null
  });
  return {
    pendingWithdrawal: pending ? mapCustomerAccountWithdrawal(pending) : null,
    unreadNotificationCount: notifications.filter((item) => !item.readAt).length
  };
}

export async function listCustomerAccountWithdrawals(
  session: CustomerAccountSession
): Promise<CustomerAccountWithdrawal[]> {
  await assertWithdrawalsOpen(session.tenantId);
  const rows = await listCustomerAccountWithdrawalRows(session.tenantId, session.customerId);
  return rows.map(mapCustomerAccountWithdrawal);
}

export async function lookupCustomerAccountMomo(
  session: CustomerAccountSession,
  input: unknown
): Promise<CustomerAccountMomoLookupResult> {
  await assertWithdrawalsOpen(session.tenantId);
  const parsed = customerAccountMomoLookupSchema.parse(input ?? {});
  return resolveGhanaMomoAccountName({
    phone: parsed.phone,
    network: parsed.network
  });
}

export async function requestCustomerAccountWithdrawal(
  session: CustomerAccountSession,
  input: unknown
): Promise<CustomerAccountWithdrawal> {
  await assertWithdrawalsOpen(session.tenantId);
  const payload = customerAccountWithdrawalRequestSchema.parse(input ?? {});
  await verifyCustomerAccountPin(session, payload.pin);

  const customer = await getCustomerById(session.tenantId, session.customerId);
  if (!customer) {
    throw new Error("Customer not found");
  }
  if (customer.status !== "active") {
    throw new Error("Withdrawals are only allowed for active accounts.");
  }
  if (customer.kycTier === "simplified") {
    const formSetup = await getRegistrationFormSetup(session.tenantId);
    if (!formSetup.simplifiedKyc.allowFieldAgentWithdrawalRequest) {
      throw new Error(
        "This account needs a face-verified withdrawal at the branch. Visit the office to withdraw."
      );
    }
  }

  const existing = await listCustomerAccountWithdrawalRows(session.tenantId, session.customerId);
  if (existing.some((row) => isOpenCustomerWithdrawal(row))) {
    throw new Error("You already have a withdrawal in progress. Wait for the office to finish it.");
  }

  const withdrawable = await getCustomerWithdrawableBalance(session.tenantId, session.customerId);
  if (payload.amount > withdrawable) {
    throw new Error(
      `That amount is more than you can withdraw. Available: GHS ${formatAccountAmount(withdrawable)}.`
    );
  }

  let momoNumber: string | null = null;
  let momoAccountName: string | null = null;
  let momoNetwork: string | null = null;
  if (payload.fulfillmentMode === "momo") {
    const lookup = await resolveGhanaMomoAccountName({
      phone: payload.momoNumber ?? "",
      network: payload.momoNetwork
    });
    momoNumber = lookup.phone;
    momoNetwork = lookup.network;
    if (lookup.configured) {
      if (!lookup.verified || !lookup.accountName) {
        throw new Error(lookup.message || "Could not confirm the MoMo account name. Check the number and network.");
      }
      momoAccountName = lookup.accountName;
    } else {
      momoAccountName = payload.momoAccountName?.trim() || customer.fullName;
    }
  }

  const id = randomUUID();
  const requestedAt = new Date().toISOString();
  const reason = payload.reason?.trim() || "Requested from the customer app";
  await insertCustomerAccountWithdrawalRow({
    id,
    tenantId: session.tenantId,
    customerId: session.customerId,
    amount: payload.amount,
    fulfillmentMode: payload.fulfillmentMode,
    requestedAt,
    reason,
    momoNumber,
    momoAccountName,
    momoNetwork
  });

  const amountLine = `GHS ${formatAccountAmount(payload.amount)}`;
  await notifyCustomerAccount({
    tenantId: session.tenantId,
    customerId: session.customerId,
    kind: "withdrawal_submitted",
    title: "Withdrawal submitted",
    body:
      payload.fulfillmentMode === "momo"
        ? `${amountLine} MoMo request is waiting for office approval. Status: Waiting for office.`
        : `${amountLine} cash request is waiting for office approval. Collect at the branch after it is paid.`,
    withdrawalId: id
  });

  try {
    await notifyTenantStaff({
      tenantId: session.tenantId,
      roles:
        payload.fulfillmentMode === "momo"
          ? ["coordinator", "admin", "customer_service"]
          : ["coordinator", "admin"],
      kind: "withdrawal_request_pending",
      customerId: session.customerId,
      title: "Customer app withdrawal pending",
      body:
        payload.fulfillmentMode === "momo"
          ? `${customer.fullName} ${amountLine} — Customer app MoMo ${momoAccountName ?? ""} (${momoNumber ?? ""}). Call the registration phone, then approve.`
          : `${customer.fullName} ${amountLine} — Customer app cash. Call the registration phone, then approve. Teller Pay now next.`
    });
  } catch {
    // Non-blocking
  }

  return {
    id,
    amount: payload.amount,
    fulfillmentMode: payload.fulfillmentMode,
    status: "pending",
    requestedAt,
    momoNumber: momoNumber ?? undefined,
    momoAccountName: momoAccountName ?? undefined,
    momoNetwork:
      momoNetwork === "MTN" || momoNetwork === "VOD" || momoNetwork === "ATL" ? momoNetwork : undefined
  };
}

export async function cancelCustomerAccountWithdrawal(
  session: CustomerAccountSession,
  disclosureId: string,
  input: unknown
): Promise<CustomerAccountWithdrawal> {
  await assertWithdrawalsOpen(session.tenantId);
  const payload = customerAccountWithdrawalCancelSchema.parse(input ?? {});
  await verifyCustomerAccountPin(session, payload.pin);

  const rows = await listCustomerAccountWithdrawalRows(session.tenantId, session.customerId);
  const row = rows.find((item) => item.id === disclosureId);
  if (!row || !isCustomerAppDisclosure(row)) {
    throw new Error("Withdrawal request not found");
  }

  const updated = await cancelCustomerAccountWithdrawalRow(
    session.tenantId,
    session.customerId,
    disclosureId
  );
  const mapped = mapCustomerAccountWithdrawal(updated);
  const amountLine = `GHS ${formatAccountAmount(mapped.amount)}`;

  await notifyCustomerAccount({
    tenantId: session.tenantId,
    customerId: session.customerId,
    kind: "withdrawal_cancelled",
    title: "Withdrawal cancelled",
    body: `${amountLine} request was cancelled. You can send a new withdrawal when you are ready.`,
    withdrawalId: disclosureId
  });

  try {
    const customer = await getCustomerById(session.tenantId, session.customerId);
    await notifyTenantStaff({
      tenantId: session.tenantId,
      roles: ["coordinator", "admin", "customer_service"],
      kind: "withdrawal_request_pending",
      customerId: session.customerId,
      title: "Customer app withdrawal cancelled",
      body: `${customer?.fullName ?? "Customer"} cancelled a ${amountLine} customer-app withdrawal.`
    });
  } catch {
    // Non-blocking
  }

  return {
    ...mapped,
    status:
      mapped.status === "rejected" && mapped.rejectedReason === CUSTOMER_APP_CANCEL_REASON
        ? "cancelled"
        : mapped.status,
    rejectedReason: mapped.rejectedReason ?? CUSTOMER_APP_CANCEL_REASON
  };
}

export { CUSTOMER_APP_REQUESTER_ID };
