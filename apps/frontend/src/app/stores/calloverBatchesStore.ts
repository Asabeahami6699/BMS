import { create } from "zustand";
import type {
  Branch,
  CashVarianceCase,
  CashVarianceSettlementMethod,
  Customer,
  PendingCollectionBatch,
  PostedCollectionBatch
} from "../api";
import {
  cancelUnpostedCollectionBatch,
  getAuthMe,
  getTenantId,
  listBranches,
  listCashVariances,
  listCustomers,
  listFieldAgents,
  listPendingCollectionBatches,
  listPostedCollectionBatches,
  postAllCollectionBatches,
  postCollectionBatch,
  rejectCollectionBatch,
  removeCollectionBatchLine,
  settleCashVariance,
  unlockExtraCollectionBatch
} from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

type AgentRow = { userId: string; fullName: string; email: string; branchId?: string };

type CalloverBatchesState = {
  businessDate: string;
  branchId: string;
  branchLocked: boolean;
  fieldAgentId: string;
  batches: PendingCollectionBatch[];
  postedBatches: PostedCollectionBatch[];
  customers: Customer[];
  branches: Branch[];
  agents: AgentRow[];
  variances: CashVarianceCase[];
  loading: boolean;
  busyId: string | null;
  error: string | null;
  lastFetchedAt: number | null;
  liveSyncActive: boolean;

  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  startLiveSync: () => void;
  stopLiveSync: () => void;

  initScope: () => Promise<void>;
  setBusinessDate: (value: string) => void;
  setBranchId: (value: string) => void;
  setFieldAgentId: (value: string) => void;

  postBatch: (
    batchId: string,
    cashReceivedAmount: number,
    options?: {
      confirmDifferencesReviewed?: boolean;
      confirmDuplicatesReviewed?: boolean;
      duplicateReviewReason?: string;
    }
  ) => Promise<PendingCollectionBatch>;
  rejectBatch: (batchId: string, reason?: string) => Promise<PendingCollectionBatch>;
  postAll: (
    cashByBatchId: Record<string, number>
  ) => Promise<{
    posted: number;
    batchIds: string[];
    skippedWithDifferences?: number;
    skippedWithDuplicates?: number;
  }>;
  settleVariance: (
    varianceId: string,
    input: { amount: number; method: CashVarianceSettlementMethod; notes?: string }
  ) => Promise<CashVarianceCase>;
  unlockExtraBatch: (
    batchId: string,
    reason: string
  ) => Promise<{
    batch: PendingCollectionBatch;
    priorPostedCount: number;
    priorPostedTotal: number;
    fieldAgentName: string;
  }>;
  cancelBatch: (
    batchId: string,
    reason: string
  ) => Promise<{
    deletedBatchId: string;
    fieldAgentId: string;
    businessDate: string;
    removedLineCount: number;
    removedTotalAmount: number;
  }>;
  removeLine: (
    batchId: string,
    lineId: string,
    reason: string
  ) => Promise<{
    batchDeleted: boolean;
    batch: PendingCollectionBatch | null;
    removedLine: { id: string; customerId: string; amount: number };
    previousTotalAmount: number;
    newTotalAmount: number;
  }>;
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

let fetchInFlight: Promise<void> | null = null;
const silentScheduler = createSilentRefreshScheduler();
const liveSync = createLiveSyncManager();

export const useCalloverBatchesStore = create<CalloverBatchesState>((set, get) => ({
  businessDate: todayIso(),
  branchId: "",
  branchLocked: false,
  fieldAgentId: "",
  batches: [],
  postedBatches: [],
  customers: [],
  branches: [],
  agents: [],
  variances: [],
  loading: false,
  busyId: null,
  error: null,
  lastFetchedAt: null,
  liveSyncActive: false,

  hydrate: (options) => {
    const { loading, lastFetchedAt } = get();
    runHydrate({
      force: options?.force,
      loading,
      lastFetchedAt,
      refresh: () => get().refresh(),
      refreshSilent: () => get().refreshSilent(),
      scheduleSilent: (run) => silentScheduler.schedule(run)
    });
  },

  initScope: async () => {
    try {
      const me = await getAuthMe();
      if (me.scopeType === "branch" && me.branchId) {
        set({ branchId: me.branchId, branchLocked: true });
      }
    } catch {
      /* ignore */
    }
  },

  setBusinessDate: (value) => {
    set({ businessDate: value });
    void get().refresh();
  },
  setBranchId: (value) => {
    if (get().branchLocked) {
      return;
    }
    set({ branchId: value });
    void get().refresh();
  },
  setFieldAgentId: (value) => {
    set({ fieldAgentId: value });
    void get().refresh();
  },

  refresh: async () => {
    if (fetchInFlight) {
      set({ loading: true });
      await fetchInFlight;
      set({ loading: false });
      return;
    }
    set({ loading: true, error: null });
    fetchInFlight = (async () => {
      try {
        const { businessDate, fieldAgentId, branchId } = get();
        const [batchRows, postedRows, customerRows, agentRows, branchRows, varianceRows] =
          await Promise.all([
            listPendingCollectionBatches({
              businessDate,
              fieldAgentId: fieldAgentId || undefined,
              branchId: branchId || undefined
            }),
            listPostedCollectionBatches({
              businessDate,
              fieldAgentId: fieldAgentId || undefined,
              branchId: branchId || undefined
            }),
            listCustomers(),
            listFieldAgents(),
            listBranches(),
            listCashVariances({
              status: "open",
              fieldAgentId: fieldAgentId || undefined,
              branchId: branchId || undefined
            })
          ]);
        set({
          batches: batchRows,
          postedBatches: postedRows,
          customers: customerRows,
          branches: branchRows.filter((b) => b.status !== "inactive"),
          agents: agentRows.map((a) => ({
            userId: a.userId,
            fullName: a.fullName ?? a.email,
            email: a.email,
            branchId: a.branchId
          })),
          variances: varianceRows,
          loading: false,
          lastFetchedAt: Date.now(),
          error: null
        });
      } catch (error) {
        set({
          loading: false,
          error: toUserFacingError(error, "Failed to load callover batches")
        });
      } finally {
        fetchInFlight = null;
      }
    })();
    await fetchInFlight;
  },

  refreshSilent: async () => {
    if (fetchInFlight) {
      return fetchInFlight;
    }
    fetchInFlight = (async () => {
      try {
        const { businessDate, fieldAgentId, branchId } = get();
        const [batchRows, postedRows, varianceRows] = await Promise.all([
          listPendingCollectionBatches({
            businessDate,
            fieldAgentId: fieldAgentId || undefined,
            branchId: branchId || undefined
          }),
          listPostedCollectionBatches({
            businessDate,
            fieldAgentId: fieldAgentId || undefined,
            branchId: branchId || undefined
          }),
          listCashVariances({
            status: "open",
            fieldAgentId: fieldAgentId || undefined,
            branchId: branchId || undefined
          })
        ]);
        set({
          batches: batchRows,
          postedBatches: postedRows,
          variances: varianceRows,
          lastFetchedAt: Date.now(),
          error: null
        });
      } catch {
        /* keep cache */
      } finally {
        fetchInFlight = null;
      }
    })();
    return fetchInFlight;
  },

  startLiveSync: () => {
    if (get().liveSyncActive) {
      return;
    }
    set({ liveSyncActive: true });
    liveSync.start({
      getTenantId,
      tables: [
        "field_agent_collection_batches",
        "collection_batches",
        "collection_batch_lines",
        "field_agent_cash_variances"
      ],
      onRefresh: () => void get().refreshSilent(),
      isStale: () => !isFresh(get().lastFetchedAt)
    });
  },

  stopLiveSync: () => {
    liveSync.stop();
    silentScheduler.clear();
    set({ liveSyncActive: false });
  },

  postBatch: async (batchId, cashReceivedAmount, options) => {
    set({ busyId: batchId });
    try {
      const posted = await postCollectionBatch(batchId, {
        cashReceivedAmount,
        ...(options?.confirmDifferencesReviewed ? { confirmDifferencesReviewed: true } : {}),
        ...(options?.confirmDuplicatesReviewed ? { confirmDuplicatesReviewed: true } : {}),
        ...(options?.duplicateReviewReason?.trim()
          ? { duplicateReviewReason: options.duplicateReviewReason.trim() }
          : {})
      });
      await get().refreshSilent();
      return posted;
    } finally {
      set({ busyId: null });
    }
  },

  rejectBatch: async (batchId, reason) => {
    set({ busyId: `reject:${batchId}` });
    try {
      const returned = await rejectCollectionBatch(batchId, reason);
      await get().refreshSilent();
      return returned;
    } finally {
      set({ busyId: null });
    }
  },

  postAll: async (cashByBatchId) => {
    set({ busyId: "all" });
    try {
      const { businessDate, fieldAgentId, branchId } = get();
      const result = await postAllCollectionBatches({
        businessDate,
        fieldAgentId: fieldAgentId || undefined,
        branchId: branchId || undefined,
        cashByBatchId
      });
      await get().refreshSilent();
      return result;
    } finally {
      set({ busyId: null });
    }
  },

  settleVariance: async (varianceId, input) => {
    set({ busyId: `settle:${varianceId}` });
    try {
      const updated = await settleCashVariance(varianceId, input);
      await get().refreshSilent();
      return updated;
    } finally {
      set({ busyId: null });
    }
  },

  unlockExtraBatch: async (batchId, reason) => {
    set({ busyId: `unlock:${batchId}` });
    try {
      const result = await unlockExtraCollectionBatch(batchId, reason);
      await get().refreshSilent();
      return result;
    } finally {
      set({ busyId: null });
    }
  },

  cancelBatch: async (batchId, reason) => {
    set({ busyId: `cancel:${batchId}` });
    try {
      const result = await cancelUnpostedCollectionBatch(batchId, reason);
      set((state) => ({
        batches: state.batches.filter((b) => b.id !== batchId)
      }));
      await get().refreshSilent();
      return result;
    } finally {
      set({ busyId: null });
    }
  },

  removeLine: async (batchId, lineId, reason) => {
    set({ busyId: `remove-line:${lineId}` });
    try {
      const result = await removeCollectionBatchLine(batchId, lineId, reason);
      if (result.batchDeleted) {
        set((state) => ({
          batches: state.batches.filter((b) => b.id !== batchId)
        }));
      }
      await get().refreshSilent();
      return result;
    } finally {
      set({ busyId: null });
    }
  }
}));
