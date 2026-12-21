import { create } from "zustand";
import type { CustomerFormScan } from "../api";
import { getTenantId, listCustomerFormScans } from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

type CustomerFormScansState = {
  scans: CustomerFormScan[];
  loading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  liveSyncActive: boolean;
  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  startLiveSync: () => void;
  stopLiveSync: () => void;
  upsertScan: (scan: CustomerFormScan) => void;
  removeScan: (scanId: string) => void;
};

let fetchInFlight: Promise<void> | null = null;
let lastSnapshotKey = "";
const silentScheduler = createSilentRefreshScheduler();
const liveSync = createLiveSyncManager();

function snapshotKey(scans: CustomerFormScan[]): string {
  return scans
    .map((row) => `${row.id}:${row.customerId}:${row.pageNumber}:${row.byteSize}:${row.createdAt}`)
    .join("|");
}

function applyScans(scans: CustomerFormScan[]): Partial<CustomerFormScansState> | null {
  const key = snapshotKey(scans);
  if (key === lastSnapshotKey) {
    return null;
  }
  lastSnapshotKey = key;
  return {
    scans,
    lastFetchedAt: Date.now(),
    error: null
  };
}

export const useCustomerFormScansStore = create<CustomerFormScansState>((set, get) => ({
  scans: [],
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
        const scans = await listCustomerFormScans();
        const patch = applyScans(scans);
        if (patch) {
          set(patch);
        }
      } catch (error) {
        set({ error: toUserFacingError(error, "Could not load customer form scans") });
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
        const scans = await listCustomerFormScans();
        const patch = applyScans(scans);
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
      tables: ["customer_form_scans"],
      onRefresh: () => void get().refreshSilent(),
      isStale: () => !isFresh(get().lastFetchedAt)
    });
  },

  stopLiveSync: () => {
    liveSync.stop();
    silentScheduler.clear();
    set({ liveSyncActive: false });
  },

  upsertScan: (scan) => {
    lastSnapshotKey = "";
    set((state) => {
      const idx = state.scans.findIndex((row) => row.id === scan.id);
      if (idx < 0) {
        return { scans: [...state.scans, scan] };
      }
      const next = state.scans.slice();
      next[idx] = scan;
      return { scans: next };
    });
  },

  removeScan: (scanId) => {
    lastSnapshotKey = "";
    set((state) => ({ scans: state.scans.filter((row) => row.id !== scanId) }));
  }
}));
