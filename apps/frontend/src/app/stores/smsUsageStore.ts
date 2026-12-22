import { create } from "zustand";
import { getTenantId, getTenantSmsUsage, type TenantSmsUsageResponse } from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

type SmsUsageState = {
  data: TenantSmsUsageResponse | null;
  loading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  liveSyncActive: boolean;
  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  startLiveSync: () => void;
  stopLiveSync: () => void;
};

let fetchInFlight: Promise<void> | null = null;
let lastSnapshotKey = "";
const silentScheduler = createSilentRefreshScheduler();
const liveSync = createLiveSyncManager();

function snapshotKey(data: TenantSmsUsageResponse | null): string {
  if (!data) {
    return "";
  }
  const usage = data.usage;
  return `${usage.thisMonth.units}|${usage.sinceBundle.units}|${usage.allTime.units}|${data.bundle?.plan.id ?? ""}|${data.bundle?.usedUnits ?? 0}|${data.storageReady}`;
}

function applyData(data: TenantSmsUsageResponse): Partial<SmsUsageState> | null {
  const key = snapshotKey(data);
  if (key === lastSnapshotKey) {
    return null;
  }
  lastSnapshotKey = key;
  return { data, lastFetchedAt: Date.now(), error: null };
}

export const useSmsUsageStore = create<SmsUsageState>((set, get) => ({
  data: null,
  loading: false,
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
        const data = await getTenantSmsUsage();
        const patch = applyData(data);
        if (patch) {
          set(patch);
        } else {
          set({ lastFetchedAt: Date.now(), error: null });
        }
      } catch (error) {
        set({ error: toUserFacingError(error, "Could not load SMS usage") });
      } finally {
        set({ loading: false });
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
        const data = await getTenantSmsUsage();
        const patch = applyData(data);
        if (patch) {
          set(patch);
        }
      } catch {
        /* keep cache */
      } finally {
        fetchInFlight = null;
      }
    })();
    return fetchInFlight;
  },

  startLiveSync: () => {
    set({ liveSyncActive: true });
    liveSync.start({
      getTenantId,
      tables: ["sms_outbox"],
      onRefresh: () => void get().refreshSilent(),
      isStale: () => !isFresh(get().lastFetchedAt)
    });
  },

  stopLiveSync: () => {
    liveSync.stop();
    silentScheduler.clear();
    set({ liveSyncActive: false });
  }
}));
