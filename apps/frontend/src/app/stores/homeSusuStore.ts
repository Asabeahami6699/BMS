import { create } from "zustand";
import type {
  HomeSusuCollectBook,
  HomeSusuDirectoryMember,
  HomeSusuGroup,
  HomeSusuMemberProposal,
  HomeSusuGroupDetail,
  HomeSusuSummary
} from "@bms/shared";
import {
  getHomeSusuCollectBook,
  getHomeSusuGroup,
  getTenantId,
  listHomeSusuGroups,
  listHomeSusuMemberProposals,
  listHomeSusuMembers
} from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

type HomeSusuState = {
  groups: HomeSusuGroup[];
  members: HomeSusuDirectoryMember[];
  proposals: HomeSusuMemberProposal[];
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
  collectBook: HomeSusuCollectBook | null;
  collectLoading: boolean;
  collectError: string | null;
  collectFetchedAt: number | null;
  refreshCollect: () => Promise<void>;
  refreshCollectSilent: () => Promise<void>;
};

let fetchInFlight: Promise<void> | null = null;
let collectInFlight: Promise<void> | null = null;
let lastSnapshotKey = "";
const silentScheduler = createSilentRefreshScheduler();
const liveSync = createLiveSyncManager();
const detailInFlight = new Map<string, Promise<void>>();

function snapshotKey(
  groups: HomeSusuGroup[],
  members: HomeSusuDirectoryMember[],
  proposals: HomeSusuMemberProposal[],
  summary: HomeSusuSummary | null
): string {
  const g = groups
    .map(
      (row) =>
        `${row.id}:${row.status}:${row.memberCount}:${row.paidThisCycle}:${row.activeCycleStatus ?? ""}:${row.currentCycleNumber}`
    )
    .join("|");
  const m = members.map((row) => `${row.id}:${row.groupId}:${row.status}:${row.fullName}`).join("|");
  const p = proposals.map((row) => `${row.id}:${row.status}:${row.groupId}`).join("|");
  const s = summary
    ? `${summary.groups}:${summary.activeGroups}:${summary.collectingCycles}:${summary.members}`
    : "";
  return `${g}::${m}::${p}::${s}`;
}

export const useHomeSusuStore = create<HomeSusuState>((set, get) => ({
  groups: [],
  members: [],
  proposals: [],
  summary: null,
  loading: false,
  error: null,
  lastFetchedAt: null,
  liveSyncActive: false,
  detailById: {},
  detailLoadingById: {},
  detailErrorById: {},
  collectBook: null,
  collectLoading: false,
  collectError: null,
  collectFetchedAt: null,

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
        const [data, directory, proposed] = await Promise.all([
          listHomeSusuGroups(),
          listHomeSusuMembers(),
          listHomeSusuMemberProposals().catch(() => ({ proposals: [] as HomeSusuMemberProposal[] }))
        ]);
        const key = snapshotKey(data.groups, directory.members, proposed.proposals, data.summary);
        if (key === lastSnapshotKey) {
          set({ loading: false, lastFetchedAt: Date.now(), error: null });
          return;
        }
        lastSnapshotKey = key;
        set({
          groups: data.groups,
          members: directory.members,
          proposals: proposed.proposals,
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
        const [data, directory, proposed] = await Promise.all([
          listHomeSusuGroups(),
          listHomeSusuMembers(),
          listHomeSusuMemberProposals().catch(() => ({ proposals: [] as HomeSusuMemberProposal[] }))
        ]);
        const key = snapshotKey(data.groups, directory.members, proposed.proposals, data.summary);
        if (key === lastSnapshotKey) {
          set({ lastFetchedAt: Date.now(), error: null });
          return;
        }
        lastSnapshotKey = key;
        set({
          groups: data.groups,
          members: directory.members,
          proposals: proposed.proposals,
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
      tables: [
        "home_susu_groups",
        "home_susu_members",
        "home_susu_cycles",
        "home_susu_contributions",
        "home_susu_collection_batches",
        "home_susu_collection_lines",
        "home_susu_member_proposals"
      ],
      onRefresh: () => {
        void get().refreshSilent();
        void get().refreshCollectSilent();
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
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId)) {
      return;
    }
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
  },

  refreshCollect: async () => {
    if (collectInFlight) {
      return collectInFlight;
    }
    set({ collectLoading: true, collectError: null });
    collectInFlight = (async () => {
      try {
        const book = await getHomeSusuCollectBook();
        set({
          collectBook: book,
          collectLoading: false,
          collectFetchedAt: Date.now(),
          collectError: null
        });
      } catch (error) {
        set({
          collectLoading: false,
          collectError: toUserFacingError(error, "Could not load collections")
        });
      } finally {
        collectInFlight = null;
      }
    })();
    return collectInFlight;
  },

  refreshCollectSilent: async () => {
    if (collectInFlight) {
      return collectInFlight;
    }
    collectInFlight = (async () => {
      try {
        const book = await getHomeSusuCollectBook();
        set({ collectBook: book, collectFetchedAt: Date.now(), collectError: null });
      } catch {
        // keep last book
      } finally {
        collectInFlight = null;
      }
    })();
    return collectInFlight;
  }
}));
