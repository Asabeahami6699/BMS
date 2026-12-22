import { create } from "zustand";
import {
  getPlatformSmsUsage,
  savePlatformSmsBundle,
  type PlatformSmsUsageResponse
} from "../api";
import { toUserFacingError } from "../../lib/networkError";
import { createSilentRefreshScheduler, isFresh, runHydrate } from "./storeSync";

type PlatformSmsUsageState = {
  data: PlatformSmsUsageResponse | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  saveBundle: (planId: string, purchasedAt: string) => Promise<void>;
};

let fetchInFlight: Promise<void> | null = null;
let lastSnapshotKey = "";
const silentScheduler = createSilentRefreshScheduler();

function snapshotKey(data: PlatformSmsUsageResponse | null): string {
  if (!data) {
    return "";
  }
  const tenants = data.tenants
    .map((row) => `${row.tenantId}:${row.sinceBundle.units}:${row.thisMonth.units}:${row.allTime.units}`)
    .join(",");
  return `${data.bundle?.plan.id ?? ""}|${data.bundle?.purchasedAt ?? ""}|${data.totals.sinceBundle.units}|${tenants}|${data.storageReady}`;
}

function applyData(data: PlatformSmsUsageResponse): Partial<PlatformSmsUsageState> | null {
  const key = snapshotKey(data);
  if (key === lastSnapshotKey) {
    return null;
  }
  lastSnapshotKey = key;
  return { data, lastFetchedAt: Date.now(), error: null };
}

export const usePlatformSmsUsageStore = create<PlatformSmsUsageState>((set, get) => ({
  data: null,
  loading: false,
  saving: false,
  error: null,
  lastFetchedAt: null,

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
        const data = await getPlatformSmsUsage();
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
        const data = await getPlatformSmsUsage();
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

  saveBundle: async (planId, purchasedAt) => {
    set({ saving: true, error: null });
    try {
      const data = await savePlatformSmsBundle({ planId, purchasedAt });
      lastSnapshotKey = "";
      const patch = applyData(data);
      set({ ...(patch ?? { data, lastFetchedAt: Date.now() }), saving: false });
    } catch (error) {
      set({
        saving: false,
        error: toUserFacingError(error, "Could not save the Arkesel bundle")
      });
      throw error;
    }
  }
}));
