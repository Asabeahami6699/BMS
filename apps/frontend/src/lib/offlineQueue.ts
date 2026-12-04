import type { CustomerRegistrationInput } from "@bms/shared";

type OfflineQueueItemMeta = {
  clientId: string;
  createdAt: string;
  lastError?: string;
  lastAttemptAt?: string;
  retryCount?: number;
};

export type OfflineQueueItem =
  | (OfflineQueueItemMeta & {
      type: "customer_registration";
      payload: CustomerRegistrationInput;
    })
  | (OfflineQueueItemMeta & {
      type: "daily_collection";
      payload: {
        customerId: string;
        amount: number;
        transactionBranchId: string;
        notes?: string;
      };
    });

const QUEUE_KEY = "bms.agent.offlineQueue";
export const OFFLINE_QUEUE_EVENT = "bms:offline-queue-updated";

function notifyQueueUpdated(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
  }
}

function readQueue(): OfflineQueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) {
      return [];
    }
    return JSON.parse(raw) as OfflineQueueItem[];
  } catch {
    return [];
  }
}

function writeQueue(items: OfflineQueueItem[]): void {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  notifyQueueUpdated();
}

export function getOfflineQueue(): OfflineQueueItem[] {
  return readQueue();
}

export function getPendingCount(): number {
  return readQueue().length;
}

export function enqueueOfflineItem(
  item:
    | { type: "customer_registration"; payload: CustomerRegistrationInput }
    | {
        type: "daily_collection";
        payload: {
          customerId: string;
          amount: number;
          transactionBranchId: string;
          notes?: string;
        };
      }
): OfflineQueueItem {
  const entry: OfflineQueueItem = {
    ...item,
    clientId: crypto.randomUUID(),
    createdAt: new Date().toISOString()
  };
  writeQueue([...readQueue(), entry]);
  return entry;
}

export function removeOfflineItems(clientIds: string[]): void {
  if (clientIds.length === 0) {
    return;
  }
  const ids = new Set(clientIds);
  writeQueue(readQueue().filter((item) => !ids.has(item.clientId)));
}

export function removeOfflineCollectionsForCustomer(customerId: string): number {
  const queue = readQueue();
  const next = queue.filter(
    (item) => !(item.type === "daily_collection" && item.payload.customerId === customerId)
  );
  const removed = queue.length - next.length;
  if (removed > 0) {
    writeQueue(next);
  }
  return removed;
}

export function recordOfflineItemFailures(
  failures: Array<{ clientId: string; error: string }>
): void {
  if (failures.length === 0) {
    return;
  }
  const byId = new Map(failures.map((f) => [f.clientId, f.error]));
  const now = new Date().toISOString();
  const next = readQueue().map((item) => {
    const err = byId.get(item.clientId);
    if (err === undefined) {
      return item;
    }
    return {
      ...item,
      lastError: err,
      lastAttemptAt: now,
      retryCount: (item.retryCount ?? 0) + 1
    };
  });
  writeQueue(next);
}

export function clearOfflineItemError(clientId: string): void {
  const next = readQueue().map((item) =>
    item.clientId === clientId ? { ...item, lastError: undefined } : item
  );
  writeQueue(next);
}

export function cacheCustomersForAgent(customers: unknown[]): void {
  localStorage.setItem("bms.agent.customerCache", JSON.stringify(customers));
}

export function getCachedCustomers<T>(): T[] {
  try {
    const raw = localStorage.getItem("bms.agent.customerCache");
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
}
