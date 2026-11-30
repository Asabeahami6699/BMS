import { create } from "zustand";
import type {
  CreateMobilizerFieldAuditInput,
  MobilizerFieldAuditRecord,
  MobilizerFieldAuditSummary
} from "@bms/shared";
import {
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

type MobilizerAuditState = {
  tenantId: string | null;
  branchId: string;
  summary: MobilizerFieldAuditSummary | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  lastFetchedAt: number | null;

  hydrate: (options?: { force?: boolean; branchId?: string }) => void;
  refresh: (branchId?: string) => Promise<void>;
  refreshSilent: (branchId?: string) => Promise<void>;
  recordAudit: (input: CreateMobilizerFieldAuditInput) => Promise<MobilizerFieldAuditRecord>;
  startLiveSync: () => void;
  stopLiveSync: () => void;
  reset: () => void;
};

let inFlight: Promise<void> | null = null;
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

    hydrate: (options) => {
      const tenantId = getTenantId();
      const targetBranch = options?.branchId !== undefined ? options.branchId : get().branchId;
      const scopeChanged = get().tenantId !== tenantId || get().branchId !== targetBranch;
      if (scopeChanged) {
        set({
          tenantId,
          branchId: targetBranch,
          summary: null,
          lastFetchedAt: null,
          error: null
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

    recordAudit: async (input) => {
      set({ saving: true, error: null });
      try {
        const res = await recordMobilizerFieldAuditApi(input);
        set({
          summary: res.summary,
          saving: false,
          lastFetchedAt: Date.now()
        });
        return res.record;
      } catch (err) {
        set({ saving: false });
        throw err;
      }
    },

    startLiveSync: () => {
      liveSync.start({
        getTenantId,
        tables: ["mobilizer_field_audits", "users"],
        onRefresh: () => void get().refreshSilent(),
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
      set({
        tenantId: null,
        branchId: "",
        summary: null,
        loading: false,
        saving: false,
        error: null,
        lastFetchedAt: null
      });
    }
  };
});
