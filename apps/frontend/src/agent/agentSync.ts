import type { CustomerRegistrationInput } from "@bms/shared";
import {
  addCollectionBatchLine,
  searchCustomers,
  submitCustomerRegistration,
  syncOfflineBatch,
  uncollectCustomerFromDraftBatch,
  type Customer
} from "../app/api";
import { selectActiveCustomers, useAgentCustomerStore } from "./stores/agentCustomerStore";
import { useAgentCollectionStore } from "./stores/agentCollectionStore";
import {
  cacheCustomersForAgent,
  clearOfflineItemError,
  enqueueOfflineItem,
  getCachedCustomers,
  getOfflineQueue,
  recordOfflineItemFailures,
  removeOfflineCollectionsForCustomer,
  removeOfflineItems
} from "../lib/offlineQueue";
import { toUserFacingError } from "../lib/networkError";

export async function refreshCustomerCache(): Promise<Customer[]> {
  await useAgentCustomerStore.getState().refreshSilent();
  return selectActiveCustomers(useAgentCustomerStore.getState());
}

export async function searchCustomersWithCache(query: string): Promise<Customer[]> {
  const q = query.trim();
  if (!q) {
    return [];
  }
  const filterCached = () => {
    const cached = getCachedCustomers<Customer>();
    const lower = q.toLowerCase();
    return cached.filter(
      (c) =>
        c.status === "active" &&
        (c.fullName.toLowerCase().includes(lower) ||
          (c.accountNumber?.toLowerCase().includes(lower) ?? false) ||
          c.phone.includes(q))
    );
  };

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return filterCached();
  }
  try {
    return await searchCustomers(q);
  } catch {
    return filterCached();
  }
}

export async function flushOfflineQueue(): Promise<{ synced: number; failed: number; errors: string[] }> {
  const queue = getOfflineQueue();
  if (queue.length === 0) {
    return { synced: 0, failed: 0, errors: [] };
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error("No internet connection. Sync when you are back online.");
  }

  const result = await syncOfflineBatch(
    queue.map((item) =>
      item.type === "customer_registration"
        ? { type: "customer_registration" as const, clientId: item.clientId, payload: item.payload }
        : { type: "daily_collection" as const, clientId: item.clientId, payload: item.payload }
    )
  );
  const okIds = result.results.filter((r) => r.ok).map((r) => r.clientId);
  const failed = result.results.filter((r) => !r.ok);
  if (okIds.length > 0) {
    removeOfflineItems(okIds);
  }
  if (failed.length > 0) {
    recordOfflineItemFailures(
      failed.map((f) => ({
        clientId: f.clientId,
        error: f.error?.trim() || "Rejected by server"
      }))
    );
  }

  return {
    synced: okIds.length,
    failed: failed.length,
    errors: failed.map((f) => f.error ?? "Unknown error")
  };
}

export async function retrySingleOfflineItem(
  clientId: string
): Promise<{ ok: boolean; error?: string }> {
  const item = getOfflineQueue().find((q) => q.clientId === clientId);
  if (!item) {
    return { ok: true };
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error("No internet connection. Sync when you are back online.");
  }

  clearOfflineItemError(clientId);
  const result = await syncOfflineBatch([
    item.type === "customer_registration"
      ? { type: "customer_registration" as const, clientId: item.clientId, payload: item.payload }
      : { type: "daily_collection" as const, clientId: item.clientId, payload: item.payload }
  ]);
  const entry = result.results[0];
  if (entry?.ok) {
    removeOfflineItems([clientId]);
    await useAgentCustomerStore.getState().refreshSilent();
    await useAgentCollectionStore.getState().refreshToday();
    return { ok: true };
  }
  const errorMessage = entry?.error?.trim() || "Rejected by server";
  recordOfflineItemFailures([{ clientId, error: errorMessage }]);
  return { ok: false, error: errorMessage };
}

export async function submitRegistrationOnlineOrQueue(
  payload: CustomerRegistrationInput
): Promise<{ mode: "online" | "offline"; customer?: Customer }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueOfflineItem({ type: "customer_registration", payload });
    return { mode: "offline" };
  }
  try {
    const customer = await submitCustomerRegistration(payload);
    useAgentCustomerStore.getState().mergeCustomer(customer);
    return { mode: "online", customer };
  } catch (error) {
    if (toUserFacingError(error, "").includes("No internet connection")) {
      enqueueOfflineItem({ type: "customer_registration", payload });
      return { mode: "offline" };
    }
    throw error;
  }
}

export async function submitCollectionOnlineOrQueue(payload: {
  customerId: string;
  amount: number;
  transactionBranchId: string;
  notes?: string;
}): Promise<{ mode: "online" | "offline" }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    enqueueOfflineItem({ type: "daily_collection", payload });
    return { mode: "offline" };
  }
  try {
    const updated = await addCollectionBatchLine({
      ...payload,
      clientLineId: crypto.randomUUID()
    });
    useAgentCollectionStore.getState().applyServerCollections(updated, {
      customerId: payload.customerId,
      amount: payload.amount
    });
    return { mode: "online" };
  } catch (error) {
    if (toUserFacingError(error, "").includes("No internet connection")) {
      enqueueOfflineItem({ type: "daily_collection", payload });
      return { mode: "offline" };
    }
    throw error;
  }
}

export async function uncollectCustomerOnlineOrOffline(
  customerId: string,
  amount: number
): Promise<{ mode: "online" | "offline" }> {
  const store = useAgentCollectionStore.getState();
  const isLocalOnly = store.pendingLocalIds.includes(customerId);
  const removedOffline = removeOfflineCollectionsForCustomer(customerId);

  if (isLocalOnly) {
    store.unmarkLocalCollected(customerId);
    return { mode: "offline" };
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    if (removedOffline > 0) {
      store.unmarkLocalCollected(customerId);
      return { mode: "offline" };
    }
    throw new Error("Connect to the internet to uncollect a synced collection.");
  }

  const updated = await uncollectCustomerFromDraftBatch(customerId);
  useAgentCollectionStore.getState().applyServerCollections(updated, {
    customerId,
    amount: -amount
  });
  return { mode: "online" };
}
