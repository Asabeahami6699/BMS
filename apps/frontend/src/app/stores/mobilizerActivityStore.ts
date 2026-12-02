import { create } from "zustand";
import type {
  MobilizerActivityPeriod,
  MobilizerActivityReport
} from "@bms/shared";
import { getMobilizerActivityReportApi, getTenantId } from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export type MobilizerActivityFilterState = {
  period: MobilizerActivityPeriod;
  anchorDate: string;
  customFrom: string;
  customTo: string;
  branchId: string;
  agentId: string;
};

type MobilizerActivityStoreState = MobilizerActivityFilterState & {
  tenantId: string | null;
  report: MobilizerActivityReport | null;
  loading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  lastFilterKey: string | null;

  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  setFilters: (patch: Partial<MobilizerActivityFilterState>, options?: { fetch?: boolean }) => void;
  startLiveSync: () => void;
  stopLiveSync: () => void;
  reset: () => void;
};

function buildFilterKey(tenantId: string | null, s: MobilizerActivityFilterState): string {
  return [
    tenantId ?? "",
    s.period,
    s.anchorDate,
    s.customFrom,
    s.customTo,
    s.branchId,
    s.agentId
  ].join("|");
}

let inFlight: Promise<void> | null = null;
let inFlightKey: string | null = null;
const liveSync = createLiveSyncManager();
const hydrateScheduler = createSilentRefreshScheduler(200);

const initialDate = todayIsoDate();

export const useMobilizerActivityStore = create<MobilizerActivityStoreState>((set, get) => {
  async function load(silent: boolean): Promise<void> {
    const tenantId = getTenantId();
    if (!tenantId || tenantId === "platform") {
      return;
    }
    const state = get();
    const filterKey = buildFilterKey(tenantId, state);

    if (inFlight && inFlightKey === filterKey) {
      return inFlight;
    }

    if (state.tenantId !== tenantId) {
      set({
        tenantId,
        report: null,
        lastFetchedAt: null,
        lastFilterKey: null,
        error: null
      });
    }

    if (!silent) {
      set({ loading: true, error: null });
    }

    const requestPromise = (async () => {
      try {
        const current = get();
        const report = await getMobilizerActivityReportApi({
          period: current.period,
          date: current.period !== "custom" ? current.anchorDate : undefined,
          from: current.period === "custom" ? current.customFrom : undefined,
          to: current.period === "custom" ? current.customTo : undefined,
          branchId: current.branchId || undefined,
          agentId: current.agentId || undefined,
          limit: 500
        });
        // Ignore stale response if user already changed filters or tenant
        const latestKey = buildFilterKey(getTenantId(), get());
        if (latestKey !== filterKey) {
          return;
        }
        set({
          tenantId,
          report,
          loading: false,
          error: null,
          lastFetchedAt: Date.now(),
          lastFilterKey: filterKey
        });
      } catch (err) {
        const latestKey = buildFilterKey(getTenantId(), get());
        if (latestKey !== filterKey) {
          return;
        }
        if (!silent) {
          set({
            loading: false,
            error: toUserFacingError(err, "Failed to load mobilizer activity report")
          });
        } else {
          set({ loading: false });
        }
      } finally {
        if (inFlightKey === filterKey) {
          inFlight = null;
          inFlightKey = null;
        }
      }
    })();

    inFlight = requestPromise;
    inFlightKey = filterKey;
    return requestPromise;
  }

  return {
    tenantId: null,
    period: "day",
    anchorDate: initialDate,
    customFrom: initialDate,
    customTo: initialDate,
    branchId: "",
    agentId: "",
    report: null,
    loading: false,
    error: null,
    lastFetchedAt: null,
    lastFilterKey: null,

    hydrate: (options) => {
      const tenantId = getTenantId();
      const state = get();
      const nextKey = buildFilterKey(tenantId, state);
      const scopeChanged = state.tenantId !== tenantId || state.lastFilterKey !== nextKey;
      if (state.tenantId !== tenantId) {
        set({
          tenantId,
          report: null,
          lastFetchedAt: null,
          lastFilterKey: null,
          error: null,
          branchId: "",
          agentId: ""
        });
      }
      runHydrate({
        force: Boolean(options?.force || scopeChanged),
        loading: get().loading,
        lastFetchedAt: get().lastFetchedAt,
        refresh: () => get().refresh(),
        refreshSilent: () => get().refreshSilent(),
        scheduleSilent: (run) => hydrateScheduler.schedule(run)
      });
    },

    refresh: () => load(false),
    refreshSilent: () => load(true),

    setFilters: (patch, options) => {
      set((state) => ({
        ...state,
        ...patch
      }));
      if (options?.fetch !== false) {
        void load(false);
      }
    },

    startLiveSync: () => {
      liveSync.start({
        getTenantId,
        tables: [
          "field_agent_collection_batches",
          "field_agent_collection_batch_lines",
          "customers",
          "customer_transactions",
          "customer_balance_disclosures",
          "field_agent_cash_variances",
          "mobilizer_field_audits"
        ],
        onRefresh: () => {
          void get().refreshSilent();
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
      inFlight = null;
      inFlightKey = null;
      const today = todayIsoDate();
      set({
        tenantId: null,
        period: "day",
        anchorDate: today,
        customFrom: today,
        customTo: today,
        branchId: "",
        agentId: "",
        report: null,
        loading: false,
        error: null,
        lastFetchedAt: null,
        lastFilterKey: null
      });
    }
  };
});
