import { create } from "zustand";
import {
  getFieldAgentTodayCollections,
  type FieldAgentTodayCollection,
  type FieldAgentTodayCollections,
  type PriorUnsubmittedBatchSummary,
  type SameDayCustomerCreditSummary,
  type SimplifiedKycCapRoom
} from "../../app/api";
import { getOfflineQueue } from "../../lib/offlineQueue";

type AgentCollectionState = {
  customerIds: string[];
  items: FieldAgentTodayCollection[];
  totalAmount: number;
  batchStatus?: FieldAgentTodayCollections["batchStatus"];
  batchId?: string;
  batchSequence: number;
  postedBatchesTodayCount: number;
  postedTotalToday: number;
  combinedTotalToday: number;
  postedCustomerTotalsToday: Record<string, number>;
  sameDayCreditsByCustomer: Record<string, SameDayCustomerCreditSummary>;
  simplifiedKycRoomByCustomer: Record<string, SimplifiedKycCapRoom>;
  dormantDaysByCustomer: Record<string, number>;
  unlockReason?: string;
  priorUnsubmittedBatches: PriorUnsubmittedBatchSummary[];
  loading: boolean;
  pendingLocalIds: string[];
  refreshToday: () => Promise<void>;
  applyServerCollections: (
    server: FieldAgentTodayCollections,
    added?: { customerId: string; amount: number }
  ) => void;
  markCollected: (customerId: string, amount: number) => void;
  unmarkLocalCollected: (customerId: string) => void;
  isCollectedToday: (customerId: string) => boolean;
  canRecordCollections: () => boolean;
  setBatchPendingApproval: (batchId: string) => void;
};

function isTodayIso(iso: string): boolean {
  const d = new Date(iso);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function offlineCollectedToday(): FieldAgentTodayCollection[] {
  return getOfflineQueue()
    .filter(
      (item): item is Extract<typeof item, { type: "daily_collection" }> =>
        item.type === "daily_collection" && isTodayIso(item.createdAt)
    )
    .map((item) => ({
      customerId: item.payload.customerId,
      amount: item.payload.amount,
      createdAt: item.createdAt
    }));
}

function buildState(
  server: FieldAgentTodayCollections,
  pendingLocal: FieldAgentTodayCollection[]
): Pick<
  AgentCollectionState,
  | "customerIds"
  | "items"
  | "totalAmount"
  | "pendingLocalIds"
  | "batchStatus"
  | "batchId"
  | "batchSequence"
  | "postedBatchesTodayCount"
  | "postedTotalToday"
  | "combinedTotalToday"
  | "postedCustomerTotalsToday"
  | "sameDayCreditsByCustomer"
  | "simplifiedKycRoomByCustomer"
  | "dormantDaysByCustomer"
  | "unlockReason"
  | "priorUnsubmittedBatches"
> {
  const serverItems = server.items;
  const byCustomer = new Map<string, FieldAgentTodayCollection>();
  for (const item of serverItems) {
    byCustomer.set(item.customerId, {
      ...item,
      entryCount: item.entryCount ?? 1
    });
  }
  for (const item of pendingLocal) {
    if (!byCustomer.has(item.customerId)) {
      byCustomer.set(item.customerId, { ...item, entryCount: 1 });
    }
  }
  // Keep tally-sheet chronological order: first customer collected appears 1st, second appears 2nd.
  const items = [...byCustomer.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const totalAmount =
    server.totalAmount > 0 ? server.totalAmount : items.reduce((sum, i) => sum + i.amount, 0);
  const postedBatchesTodayCount =
    server.postedBatchesTodayCount ?? (server.batchStatus === "posted" ? 1 : 0);
  const postedTotalToday =
    server.postedTotalToday ?? (server.batchStatus === "posted" ? totalAmount : 0);
  const combinedTotalToday =
    server.batchStatus === "posted"
      ? postedTotalToday
      : Math.round((postedTotalToday + totalAmount) * 100) / 100;
  return {
    customerIds: items.map((i) => i.customerId),
    items,
    totalAmount,
    batchStatus: server.batchStatus,
    batchId: server.batchId,
    batchSequence: Math.max(1, server.batchSequence ?? 1),
    postedBatchesTodayCount,
    postedTotalToday,
    combinedTotalToday,
    postedCustomerTotalsToday: server.postedCustomerTotalsToday ?? {},
    sameDayCreditsByCustomer: server.sameDayCreditsByCustomer ?? {},
    simplifiedKycRoomByCustomer: server.simplifiedKycRoomByCustomer ?? {},
    dormantDaysByCustomer: server.dormantDaysByCustomer ?? {},
    unlockReason: server.unlockReason,
    priorUnsubmittedBatches: server.priorUnsubmittedBatches ?? [],
    pendingLocalIds: pendingLocal
      .map((i) => i.customerId)
      .filter((id) => !serverItems.some((s) => s.customerId === id))
  };
}

export const useAgentCollectionStore = create<AgentCollectionState>((set, get) => ({
  customerIds: [],
  items: [],
  totalAmount: 0,
  batchStatus: undefined,
  batchId: undefined,
  batchSequence: 1,
  postedBatchesTodayCount: 0,
  postedTotalToday: 0,
  combinedTotalToday: 0,
  postedCustomerTotalsToday: {},
  sameDayCreditsByCustomer: {},
  simplifiedKycRoomByCustomer: {},
  dormantDaysByCustomer: {},
  unlockReason: undefined,
  priorUnsubmittedBatches: [],
  loading: false,
  pendingLocalIds: [],

  isCollectedToday: (customerId) => get().customerIds.includes(customerId),

  canRecordCollections: () => {
    const status = get().batchStatus;
    return !status || status === "draft" || status === "rejected";
  },

  setBatchPendingApproval: (batchId) => {
    set({ batchStatus: "pending_approval", batchId });
  },

  applyServerCollections: (server, added) => {
    const prev = get();
    const offline = offlineCollectedToday();
    const pending = [
      ...prev.items.filter((i) => prev.pendingLocalIds.includes(i.customerId)),
      ...offline
    ].filter(
      (item, index, arr) =>
        arr.findIndex((x) => x.customerId === item.customerId) === index &&
        !server.items.some((s) => s.customerId === item.customerId)
    );

    let nextKycRoom = server.simplifiedKycRoomByCustomer ?? prev.simplifiedKycRoomByCustomer;
    if (added && !server.simplifiedKycRoomByCustomer && nextKycRoom[added.customerId]) {
      const existing = nextKycRoom[added.customerId];
      const nextBalance = Math.max(
        0,
        Math.round((existing.currentBalance + added.amount) * 100) / 100
      );
      const nextRemaining = Math.max(0, Math.round((existing.cap - nextBalance) * 100) / 100);
      const nextPct =
        existing.cap > 0 ? Math.min(100, Math.round((nextBalance / existing.cap) * 100)) : 100;
      nextKycRoom = {
        ...nextKycRoom,
        [added.customerId]: {
          ...existing,
          currentBalance: nextBalance,
          remaining: nextRemaining,
          pctUsed: nextPct
        }
      };
    }

    let nextDormant = server.dormantDaysByCustomer ?? prev.dormantDaysByCustomer;
    if (added && added.amount > 0 && !server.dormantDaysByCustomer && nextDormant[added.customerId] != null) {
      const copy = { ...nextDormant };
      delete copy[added.customerId];
      nextDormant = copy;
    }

    set(
      buildState(
        {
          ...server,
          sameDayCreditsByCustomer:
            server.sameDayCreditsByCustomer ?? prev.sameDayCreditsByCustomer,
          simplifiedKycRoomByCustomer: nextKycRoom,
          dormantDaysByCustomer: nextDormant,
          priorUnsubmittedBatches: server.priorUnsubmittedBatches ?? prev.priorUnsubmittedBatches
        },
        pending
      )
    );
  },

  markCollected: (customerId, amount) => {
    const pending = get().items.filter((i) => get().pendingLocalIds.includes(i.customerId));
    const existingPending = pending.find((p) => p.customerId === customerId);
    const localPending = existingPending
      ? pending.map((p) =>
          p.customerId === customerId
            ? {
                ...p,
                amount: p.amount + amount,
                entryCount: (p.entryCount ?? 1) + 1
              }
            : p
        )
      : [
          ...pending,
          {
            customerId,
            amount,
            createdAt: new Date().toISOString(),
            entryCount: 1
          }
        ];
    const serverItems = get().items.filter((i) => !get().pendingLocalIds.includes(i.customerId));
    set(
      buildState(
        {
          items: serverItems,
          customerIds: serverItems.map((i) => i.customerId),
          totalAmount: serverItems.reduce((sum, i) => sum + i.amount, 0),
          batchStatus: get().batchStatus,
          batchId: get().batchId,
          batchSequence: get().batchSequence,
          postedBatchesTodayCount: get().postedBatchesTodayCount,
          postedTotalToday: get().postedTotalToday,
          postedCustomerTotalsToday: get().postedCustomerTotalsToday,
          sameDayCreditsByCustomer: get().sameDayCreditsByCustomer,
          simplifiedKycRoomByCustomer: get().simplifiedKycRoomByCustomer,
          dormantDaysByCustomer: get().dormantDaysByCustomer,
          unlockReason: get().unlockReason,
          priorUnsubmittedBatches: get().priorUnsubmittedBatches
        },
        localPending
      )
    );
  },

  unmarkLocalCollected: (customerId) => {
    const prev = get();
    const localPending = prev.items.filter(
      (i) => prev.pendingLocalIds.includes(i.customerId) && i.customerId !== customerId
    );
    const serverItems = prev.items.filter(
      (i) => !prev.pendingLocalIds.includes(i.customerId) && i.customerId !== customerId
    );
    set(
      buildState(
        {
          items: serverItems,
          customerIds: serverItems.map((i) => i.customerId),
          totalAmount: serverItems.reduce((sum, i) => sum + i.amount, 0),
          batchStatus: prev.batchStatus,
          batchId: prev.batchId,
          batchSequence: prev.batchSequence,
          postedBatchesTodayCount: prev.postedBatchesTodayCount,
          postedTotalToday: prev.postedTotalToday,
          postedCustomerTotalsToday: prev.postedCustomerTotalsToday,
          sameDayCreditsByCustomer: prev.sameDayCreditsByCustomer,
          simplifiedKycRoomByCustomer: prev.simplifiedKycRoomByCustomer,
          dormantDaysByCustomer: prev.dormantDaysByCustomer,
          unlockReason: prev.unlockReason,
          priorUnsubmittedBatches: prev.priorUnsubmittedBatches
        },
        localPending
      )
    );
  },

  refreshToday: async () => {
    set({ loading: true });
    try {
      const server = await getFieldAgentTodayCollections();
      const offline = offlineCollectedToday();
      const pending = [
        ...get().items.filter((i) => get().pendingLocalIds.includes(i.customerId)),
        ...offline
      ].filter(
        (item, index, arr) =>
          arr.findIndex((x) => x.customerId === item.customerId) === index &&
          !server.items.some((s) => s.customerId === item.customerId)
      );
      set({ ...buildState(server, pending), loading: false });
    } catch {
      const offline = offlineCollectedToday();
      const pending = [
        ...get().items.filter((i) => get().pendingLocalIds.includes(i.customerId)),
        ...offline
      ].filter(
        (item, index, arr) => arr.findIndex((x) => x.customerId === item.customerId) === index
      );
      set({
        ...buildState({ customerIds: [], totalAmount: 0, items: [] }, pending),
        loading: false
      });
    }
  }
}));
