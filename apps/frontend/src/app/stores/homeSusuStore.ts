import { create } from "zustand";
import type { HomeSusuGroup, HomeSusuGroupDetail, HomeSusuSummary } from "@bms/shared";
import { getHomeSusuGroup, getTenantId, listHomeSusuGroups } from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

type HomeSusuState = {
  groups: HomeSusuGroup[];
  summary: HomeSusuSummary | null;
  loading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  liveSyncActive: boolean;
  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  startLiveSync: () => void;
  stopLiveSync: () => void;
  upsertGroup: (row: HomeSusuGroup) => void;
  setDetail: (detail: HomeSusuGroupDetail) => void;
  detailById: Record<string, HomeSusuGroupDetail>;
  detailLoadingById: Record<string, boolean>;
  detailErrorById: Record<string, string | null>;
  ensureDetail: (groupId: string, options?: { force?: boolean }) => Promise<void>;
};

let fetchInFlight: Promise<void> | null = null;
let lastSnapshotKey = "";
const silentScheduler = createSilentRefreshScheduler();
const liveSync = createLiveSyncManager();
const detailInFlight = new Map<string, Promise<void>>();

function snapshotKey(groups: HomeSusuGroup[], summary: HomeSusuSummary | null): string {
  const g = groups
    .map(
      (row) =>
        `${row.id}:${row.status}:${row.memberCount}:${row.paidThisCycle}:${row.activeCycleStatus ?? ""}:${row.currentCycleNumber}`
    )
    .join("|");
  const s = summary
    ? `${summary.groups}:${summary.activeGroups}:${summary.collectingCycles}:${summary.members}`
    : "";
  return `${g}::${s}`;
}

export const useHomeSusuStore = create<HomeSusuState>((set, get) => ({
  groups: [],
  summary: null,
  loading: false,
  error: null,
  lastFetchedAt: null,
  liveSyncActive: false,
  detailById: {},
  detailLoadingById: {},
  detailErrorById: {},

  hydrate: (options) => {
    const { loading, lastFetchedAt } = get();
    runHydrate({
      force: options?.force,
      loading,
      lastFetchedAt,
      refresh: get().refresh,
      refreshSilent: get().refreshSilent,
      scheduleSilent: silentScheduler.schedule
    });
  },

  refresh: async () => {
    if (fetchInFlight) {
      return fetchInFlight;
    }
    set({ loading: true, error: null });
    fetchInFlight = (async () => {
      try {
        const data = await listHomeSusuGroups();
        const key = snapshotKey(data.groups, data.summary);
        if (key === lastSnapshotKey) {
          set({ loading: false, lastFetchedAt: Date.now(), error: null });
          return;
        }
        lastSnapshotKey = key;
        set({
          groups: data.groups,
          summary: data.summary,
          loading: false,
          lastFetchedAt: Date.now(),
          error: null
        });
      } catch (error) {
        set({
          loading: false,
          error: toUserFacingError(error, "Could not load Home Susu groups")
        });
      } finally {
        fetchInFlight = null;
      }
    })();
    return fetchInFlight;
  },

  refreshSilent: async () => {
    if (fetchInFlight) {
      return fetchInFlight;
    }
    fetchInFlight = (async () => {
      try {
        const data = await listHomeSusuGroups();
        const key = snapshotKey(data.groups, data.summary);
        if (key === lastSnapshotKey) {
          set({ lastFetchedAt: Date.now(), error: null });
          return;
        }
        lastSnapshotKey = key;
        set({
          groups: data.groups,
          summary: data.summary,
          lastFetchedAt: Date.now(),
          error: null
        });
      } catch {
        // keep last good snapshot
      } finally {
        fetchInFlight = null;
      }
    })();
    return fetchInFlight;
  },

  startLiveSync: () => {
    const tenantId = getTenantId();
    if (!tenantId) {
      return;
    }
    liveSync.start({
      getTenantId: () => getTenantId(),
      tables: ["home_susu_groups", "home_susu_members", "home_susu_cycles", "home_susu_contributions"],
      onRefresh: () => {
        void get().refreshSilent();
      },
      isStale: () => !isFresh(get().lastFetchedAt)
    });
    set({ liveSyncActive: true });
  },

  stopLiveSync: () => {
    liveSync.stop();
    set({ liveSyncActive: false });
  },

  upsertGroup: (row) => {
    set((state) => ({
      groups: [row, ...state.groups.filter((g) => g.id !== row.id)]
    }));
  },

  setDetail: (detail) => {
    set((state) => ({
      detailById: { ...state.detailById, [detail.group.id]: detail },
      groups: state.groups.some((g) => g.id === detail.group.id)
        ? state.groups.map((g) => (g.id === detail.group.id ? detail.group : g))
        : [detail.group, ...state.groups]
    }));
  },

  ensureDetail: async (groupId, options) => {
    const existing = get().detailById[groupId];
    if (existing && !options?.force) {
      return;
    }
    const inFlight = detailInFlight.get(groupId);
    if (inFlight) {
      return inFlight;
    }
    const run = (async () => {
      set((state) => ({
        detailLoadingById: { ...state.detailLoadingById, [groupId]: true },
        detailErrorById: { ...state.detailErrorById, [groupId]: null }
      }));
      try {
        const detail = await getHomeSusuGroup(groupId);
        get().setDetail(detail);
      } catch (error) {
        set((state) => ({
          detailErrorById: {
            ...state.detailErrorById,
            [groupId]: toUserFacingError(error, "Could not load group")
          }
        }));
      } finally {
        set((state) => ({
          detailLoadingById: { ...state.detailLoadingById, [groupId]: false }
        }));
        detailInFlight.delete(groupId);
      }
    })();
    detailInFlight.set(groupId, run);
    return run;
  }
}));
