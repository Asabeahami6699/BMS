import { create } from "zustand";
import type {
  CreateMobilizerFieldAuditInput,
  MobilizerAuditCustomerBalance,
  MobilizerFieldAuditRecord,
  MobilizerFieldAuditSummary
} from "@bms/shared";
import {
  getMobilizerAuditBalancesApi,
  getMobilizerFieldAuditSummaryApi,
  getTenantId,
  recordMobilizerFieldAuditApi
} from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

export type AuditCheckStatus = "pending" | "matched" | "discrepancy" | "not_met";

export type CustomerAuditCheck = {
  status: AuditCheckStatus;
  passbookBalance: string;
  note: string;
  checkedAt: number;
};

type MobilizerAuditState = {
  tenantId: string | null;
  branchId: string;
  summary: MobilizerFieldAuditSummary | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  selectedAgentId: string;
  draftByAgent: Record<string, Record<string, CustomerAuditCheck>>;
  balancesByAgent: Record<string, Record<string, MobilizerAuditCustomerBalance>>;
  balancesLoadingByAgent: Record<string, boolean>;
  balancesFetchedAtByAgent: Record<string, number>;
  balancesErrorByAgent: Record<string, string | null>;

  hydrate: (options?: { force?: boolean; branchId?: string }) => void;
  refresh: (branchId?: string) => Promise<void>;
  refreshSilent: (branchId?: string) => Promise<void>;
  ensureAgentBalances: (agentUserId: string, options?: { force?: boolean; silent?: boolean }) => Promise<void>;
  recordAudit: (input: CreateMobilizerFieldAuditInput) => Promise<MobilizerFieldAuditRecord>;
  setSelectedAgentId: (agentId: string) => void;
  setCustomerCheck: (
    agentId: string,
    customerId: string,
    patch: Partial<Omit<CustomerAuditCheck, "checkedAt">>
  ) => void;
  clearAgentDraft: (agentId: string) => void;
  startLiveSync: () => void;
  stopLiveSync: () => void;
  reset: () => void;
};

let inFlight: Promise<void> | null = null;
const balanceInFlightByAgent = new Map<string, Promise<void>>();
const liveSync = createLiveSyncManager();
const hydrateScheduler = createSilentRefreshScheduler(200);

export const useMobilizerAuditStore = create<MobilizerAuditState>((set, get) => {
  async function load(silent: boolean, branchOverride?: string): Promise<void> {
    if (inFlight) {
      return inFlight;
    }
    const tenantId = getTenantId();
    if (!tenantId || tenantId === "platform") {
      return;
    }
    const targetBranch = branchOverride !== undefined ? branchOverride : get().branchId;
    const prevTenant = get().tenantId;
    const prevBranch = get().branchId;
    if (prevTenant !== tenantId || prevBranch !== targetBranch) {
      set({
        tenantId,
        branchId: targetBranch,
        summary: null,
        lastFetchedAt: null,
        error: null
      });
    }
    if (!silent) {
      set({ loading: true, error: null });
    }

    inFlight = (async () => {
      try {
        const summary = await getMobilizerFieldAuditSummaryApi(targetBranch || undefined);
        set({
          tenantId,
          branchId: targetBranch,
          summary,
          loading: false,
          error: null,
          lastFetchedAt: Date.now()
        });
      } catch (err) {
        if (!silent) {
          set({
            loading: false,
            error: toUserFacingError(err, "Failed to load mobilizer field audit schedule")
          });
        } else {
          set({ loading: false });
        }
      } finally {
        inFlight = null;
      }
    })();

    return inFlight;
  }

  return {
    tenantId: null,
    branchId: "",
    summary: null,
    loading: false,
    saving: false,
    error: null,
    lastFetchedAt: null,
    selectedAgentId: "",
    draftByAgent: {},
    balancesByAgent: {},
    balancesLoadingByAgent: {},
    balancesFetchedAtByAgent: {},
    balancesErrorByAgent: {},

    hydrate: (options) => {
      const tenantId = getTenantId();
      const targetBranch = options?.branchId !== undefined ? options.branchId : get().branchId;
      const tenantChanged = get().tenantId !== null && get().tenantId !== tenantId;
      const scopeChanged = get().tenantId !== tenantId || get().branchId !== targetBranch;
      if (scopeChanged) {
        set({
          tenantId,
          branchId: targetBranch,
          summary: null,
          lastFetchedAt: null,
          error: null,
          balancesByAgent: {},
          balancesLoadingByAgent: {},
          balancesFetchedAtByAgent: {},
          balancesErrorByAgent: {},
          ...(tenantChanged ? { selectedAgentId: "", draftByAgent: {} } : {})
        });
      }
      runHydrate({
        force: options?.force || scopeChanged,
        loading: get().loading,
        lastFetchedAt: get().lastFetchedAt,
        refresh: () => get().refresh(targetBranch),
        refreshSilent: () => get().refreshSilent(targetBranch),
        scheduleSilent: (run) => hydrateScheduler.schedule(run)
      });
    },

    refresh: (branchId) => load(false, branchId),
    refreshSilent: (branchId) => load(true, branchId),

    ensureAgentBalances: async (agentUserId, options) => {
      const cleanId = agentUserId.trim();
      if (!cleanId) return;
      const tenantId = getTenantId();
      if (!tenantId || tenantId === "platform") return;

      const existingPromise = balanceInFlightByAgent.get(cleanId);
      if (existingPromise) {
        return existingPromise;
      }

      const fetchedAt = get().balancesFetchedAtByAgent[cleanId];
      if (!options?.force && fetchedAt && isFresh(fetchedAt)) {
        return;
      }

      if (!options?.silent) {
        set((state) => ({
          balancesLoadingByAgent: { ...state.balancesLoadingByAgent, [cleanId]: true },
          balancesErrorByAgent: { ...state.balancesErrorByAgent, [cleanId]: null }
        }));
      }

      const promise = (async () => {
        try {
          const branchId = get().branchId;
          const res = await getMobilizerAuditBalancesApi(cleanId, branchId || undefined);
          if (getTenantId() !== tenantId) return;
          set((state) => ({
            balancesByAgent: { ...state.balancesByAgent, [cleanId]: res.balances },
            balancesLoadingByAgent: { ...state.balancesLoadingByAgent, [cleanId]: false },
            balancesFetchedAtByAgent: { ...state.balancesFetchedAtByAgent, [cleanId]: Date.now() },
            balancesErrorByAgent: { ...state.balancesErrorByAgent, [cleanId]: null }
          }));
        } catch (err) {
          set((state) => ({
            balancesLoadingByAgent: { ...state.balancesLoadingByAgent, [cleanId]: false },
            balancesErrorByAgent: {
              ...state.balancesErrorByAgent,
              [cleanId]: toUserFacingError(err, "Failed to load customer balances")
            }
          }));
        } finally {
          balanceInFlightByAgent.delete(cleanId);
        }
      })();

      balanceInFlightByAgent.set(cleanId, promise);
      return promise;
    },

    recordAudit: async (input) => {
      set({ saving: true, error: null });
      try {
        const res = await recordMobilizerFieldAuditApi(input);
        set((state) => {
          const nextDrafts = { ...state.draftByAgent };
          delete nextDrafts[input.agentUserId];
          return {
            summary: res.summary,
            saving: false,
            lastFetchedAt: Date.now(),
            draftByAgent: nextDrafts
          };
        });
        return res.record;
      } catch (err) {
        set({ saving: false });
        throw err;
      }
    },

    setSelectedAgentId: (agentId) => set({ selectedAgentId: agentId }),

    setCustomerCheck: (agentId, customerId, patch) => {
      if (!agentId || !customerId) return;
      set((state) => {
        const prevAgentDraft = state.draftByAgent[agentId] ?? {};
        const prevEntry = prevAgentDraft[customerId] ?? {
          status: "pending" as AuditCheckStatus,
          passbookBalance: "",
          note: "",
          checkedAt: Date.now()
        };
        const nextEntry: CustomerAuditCheck = {
          ...prevEntry,
          ...patch,
          checkedAt: Date.now()
        };
        const isEmpty =
          nextEntry.status === "pending" &&
          nextEntry.passbookBalance.trim() === "" &&
          nextEntry.note.trim() === "";
        const nextAgentDraft = { ...prevAgentDraft };
        if (isEmpty) {
          delete nextAgentDraft[customerId];
        } else {
          nextAgentDraft[customerId] = nextEntry;
        }
        return {
          draftByAgent: {
            ...state.draftByAgent,
            [agentId]: nextAgentDraft
          }
        };
      });
    },

    clearAgentDraft: (agentId) => {
      if (!agentId) return;
      set((state) => {
        if (!state.draftByAgent[agentId]) return state;
        const next = { ...state.draftByAgent };
        delete next[agentId];
        return { draftByAgent: next };
      });
    },

    startLiveSync: () => {
      liveSync.start({
        getTenantId,
        tables: ["mobilizer_field_audits", "users", "ledger_entries"],
        onRefresh: () => {
          void get().refreshSilent();
          const activeId = get().selectedAgentId;
          if (activeId) {
            void get().ensureAgentBalances(activeId, { force: true, silent: true });
          }
        },
        isStale: () => !isFresh(get().lastFetchedAt)
      });
    },

    stopLiveSync: () => {
      hydrateScheduler.clear();
      liveSync.stop();
    },

    reset: () => {
      hydrateScheduler.clear();
      liveSync.stop();
      balanceInFlightByAgent.clear();
      set({
        tenantId: null,
        branchId: "",
        summary: null,
        loading: false,
        saving: false,
        error: null,
        lastFetchedAt: null,
        selectedAgentId: "",
        draftByAgent: {},
        balancesByAgent: {},
        balancesLoadingByAgent: {},
        balancesFetchedAtByAgent: {},
        balancesErrorByAgent: {}
      });
    }
  };
});
