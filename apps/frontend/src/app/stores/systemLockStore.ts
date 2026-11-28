import { create } from "zustand";
import {
  isSystemLockLive,
  type CreateSystemLockInput,
  type SystemLock,
  type SystemLockStatus,
  type TenantSystemLockSchedule,
  type UpdateSystemLockInput,
  type UpdateTenantSystemLockScheduleInput
} from "@bms/shared";
import {
  createSystemLockApi,
  deleteSystemLockApi,
  getSystemLockStatus,
  getTenantId,
  listManagedSystemLocks,
  registerSystemLockListener,
  skipCurrentSystemLockScheduleApi,
  unlockSystemLockApi,
  updateSystemLockApi,
  updateTenantSystemLockScheduleApi
} from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  runHydrate
} from "./storeSync";

type SystemLockState = {
  tenantId: string | null;
  status: SystemLockStatus | null;
  statusLoading: boolean;
  statusLastFetchedAt: number | null;

  managedScope: "platform" | "tenant" | null;
  managed: SystemLock[];
  storageReady: boolean;
  schedule: TenantSystemLockSchedule | null;
  scheduleStorageReady: boolean;
  savingSchedule: boolean;
  loading: boolean;
  saving: boolean;
  busyId: string | null;
  error: string | null;
  lastFetchedAt: number | null;

  /** Local-only preview of the fullscreen lock screen for Admins/Super Admins. */
  previewLock: SystemLock | null;

  hydrateStatus: (options?: { force?: boolean }) => void;
  refreshStatus: () => Promise<void>;
  refreshStatusSilent: () => Promise<void>;
  startStatusLiveSync: () => void;
  stopStatusLiveSync: () => void;
  applyServerLock: (lock: SystemLock) => void;

  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  startLiveSync: () => void;
  stopLiveSync: () => void;

  activateLock: (input: CreateSystemLockInput) => Promise<SystemLock>;
  unlockLock: (id: string) => Promise<SystemLock>;
  updateLock: (id: string, input: UpdateSystemLockInput) => Promise<SystemLock>;
  extendLock: (id: string, minutes: number) => Promise<SystemLock>;
  removeLock: (id: string) => Promise<void>;

  saveSchedule: (input: UpdateTenantSystemLockScheduleInput) => Promise<TenantSystemLockSchedule>;
  skipCurrentScheduleWindow: () => Promise<{
    schedule: TenantSystemLockSchedule;
    unlockedUntil: string | null;
    wasActive: boolean;
  }>;

  openPreview: (lock: SystemLock) => void;
  closePreview: () => void;
  reset: () => void;
};

let statusInFlight: Promise<void> | null = null;
let managedInFlight: Promise<void> | null = null;
const statusSilentScheduler = createSilentRefreshScheduler(1_000);
const managedSilentScheduler = createSilentRefreshScheduler(1_200);
const statusLiveSync = createLiveSyncManager();
const managedLiveSync = createLiveSyncManager();

export const useSystemLockStore = create<SystemLockState>((set, get) => ({
  tenantId: null,
  status: null,
  statusLoading: false,
  statusLastFetchedAt: null,

  managedScope: null,
  managed: [],
  storageReady: true,
  schedule: null,
  scheduleStorageReady: true,
  savingSchedule: false,
  loading: false,
  saving: false,
  busyId: null,
  error: null,
  lastFetchedAt: null,

  previewLock: null,

  hydrateStatus: (options) => {
    const currentTenant = getTenantId();
    const { tenantId, statusLoading, statusLastFetchedAt } = get();
    const tenantChanged = tenantId !== null && tenantId !== currentTenant;
    if (tenantChanged) {
      set({
        tenantId: currentTenant,
        status: null,
        statusLastFetchedAt: null,
        managed: [],
        lastFetchedAt: null,
        previewLock: null
      });
    }
    runHydrate({
      force: options?.force || tenantChanged,
      loading: statusLoading,
      lastFetchedAt: tenantChanged ? null : statusLastFetchedAt,
      refresh: () => get().refreshStatus(),
      refreshSilent: () => get().refreshStatusSilent(),
      scheduleSilent: (run) => statusSilentScheduler.schedule(run)
    });
  },

  refreshStatus: async () => {
    if (statusInFlight) {
      await statusInFlight;
      return;
    }
    const tenantId = getTenantId();
    set({ statusLoading: true });
    statusInFlight = (async () => {
      try {
        const res = await getSystemLockStatus();
        if (getTenantId() === tenantId) {
          set({
            tenantId,
            status: res,
            storageReady: res.storageReady !== false,
            statusLastFetchedAt: Date.now()
          });
        }
      } catch {
        /* non-blocking status check */
      } finally {
        statusInFlight = null;
        set({ statusLoading: false });
      }
    })();
    await statusInFlight;
  },

  refreshStatusSilent: async () => {
    if (statusInFlight) {
      await statusInFlight;
      return;
    }
    const tenantId = getTenantId();
    statusInFlight = (async () => {
      try {
        const res = await getSystemLockStatus();
        if (getTenantId() === tenantId) {
          set({
            tenantId,
            status: res,
            storageReady: res.storageReady !== false,
            statusLastFetchedAt: Date.now()
          });
        }
      } catch {
        /* keep last known lock status on transient network failure */
      } finally {
        statusInFlight = null;
      }
    })();
    await statusInFlight;
  },

  startStatusLiveSync: () => {
    statusLiveSync.start({
      getTenantId,
      tables: ["system_locks", "tenant_system_lock_schedules"],
      onRefresh: () => void get().refreshStatusSilent(),
      // Poll every 20s so manual locks & daily auto-lock windows activate/reopen promptly everywhere
      pollMs: 20_000
    });
  },

  stopStatusLiveSync: () => {
    statusLiveSync.stop();
  },

  applyServerLock: (lock) => {
    if (!isSystemLockLive(lock)) {
      return;
    }
    set({
      status: {
        locked: true,
        canBypass: false,
        canUnlock: false,
        activeLock: lock,
        activeLocksCount: 1,
        platformAllActive: lock.scope === "platform_all",
        storageReady: true
      },
      statusLastFetchedAt: Date.now()
    });
  },

  hydrate: (options) => {
    const currentTenant = getTenantId();
    const { tenantId, loading, lastFetchedAt } = get();
    const tenantChanged = tenantId !== null && tenantId !== currentTenant;
    if (tenantChanged) {
      set({
        tenantId: currentTenant,
        managed: [],
        lastFetchedAt: null,
        error: null
      });
    }
    runHydrate({
      force: options?.force || tenantChanged,
      loading,
      lastFetchedAt: tenantChanged ? null : lastFetchedAt,
      refresh: () => get().refresh(),
      refreshSilent: () => get().refreshSilent(),
      scheduleSilent: (run) => managedSilentScheduler.schedule(run)
    });
  },

  refresh: async () => {
    if (managedInFlight) {
      set({ loading: true });
      await managedInFlight;
      set({ loading: false });
      return;
    }
    const tenantId = getTenantId();
    set({ loading: true, error: null });
    managedInFlight = (async () => {
      try {
        const res = await listManagedSystemLocks();
        if (getTenantId() === tenantId) {
          set({
            tenantId,
            managedScope: res.scope,
            managed: res.locks,
            storageReady: res.storageReady,
            schedule: res.schedule ?? null,
            scheduleStorageReady: res.scheduleStorageReady !== false,
            status: res.status,
            lastFetchedAt: Date.now(),
            statusLastFetchedAt: Date.now(),
            error: null
          });
        }
      } catch (err) {
        set({ error: toUserFacingError(err, "Failed to load system locks") });
      } finally {
        managedInFlight = null;
        set({ loading: false });
      }
    })();
    await managedInFlight;
  },

  refreshSilent: async () => {
    if (managedInFlight) {
      await managedInFlight;
      return;
    }
    const tenantId = getTenantId();
    managedInFlight = (async () => {
      try {
        const res = await listManagedSystemLocks();
        if (getTenantId() === tenantId) {
          set({
            tenantId,
            managedScope: res.scope,
            managed: res.locks,
            storageReady: res.storageReady,
            schedule: res.schedule ?? null,
            scheduleStorageReady: res.scheduleStorageReady !== false,
            status: res.status,
            lastFetchedAt: Date.now(),
            statusLastFetchedAt: Date.now(),
            error: null
          });
        }
      } catch {
        /* keep stale cache on silent refresh failure */
      } finally {
        managedInFlight = null;
      }
    })();
    await managedInFlight;
  },

  startLiveSync: () => {
    managedLiveSync.start({
      getTenantId,
      tables: ["system_locks", "tenant_system_lock_schedules"],
      onRefresh: () => void get().refreshSilent(),
      pollMs: 30_000
    });
  },

  stopLiveSync: () => {
    managedLiveSync.stop();
  },

  activateLock: async (input) => {
    set({ saving: true, error: null });
    try {
      const created = await createSystemLockApi(input);
      await Promise.all([get().refreshSilent(), get().refreshStatusSilent()]);
      return created;
    } finally {
      set({ saving: false });
    }
  },

  unlockLock: async (id) => {
    set({ busyId: id, error: null });
    try {
      const updated = await unlockSystemLockApi(id);
      await Promise.all([get().refreshSilent(), get().refreshStatusSilent()]);
      return updated;
    } finally {
      set({ busyId: null });
    }
  },

  updateLock: async (id, input) => {
    set({ busyId: id, error: null });
    try {
      const updated = await updateSystemLockApi(id, input);
      await Promise.all([get().refreshSilent(), get().refreshStatusSilent()]);
      return updated;
    } finally {
      set({ busyId: null });
    }
  },

  extendLock: async (id, minutes) => {
    return get().updateLock(id, { extendMinutes: minutes });
  },

  removeLock: async (id) => {
    set({ busyId: id, error: null });
    try {
      await deleteSystemLockApi(id);
      set((s) => ({
        managed: s.managed.filter((item) => item.id !== id)
      }));
      void get().refreshStatusSilent();
    } finally {
      set({ busyId: null });
    }
  },

  saveSchedule: async (input) => {
    set({ savingSchedule: true, error: null });
    try {
      const saved = await updateTenantSystemLockScheduleApi(input);
      set({ schedule: saved, scheduleStorageReady: true });
      await Promise.all([get().refreshSilent(), get().refreshStatusSilent()]);
      return saved;
    } finally {
      set({ savingSchedule: false });
    }
  },

  skipCurrentScheduleWindow: async () => {
    set({ savingSchedule: true, error: null });
    try {
      const result = await skipCurrentSystemLockScheduleApi();
      set({ schedule: result.schedule });
      await Promise.all([get().refreshSilent(), get().refreshStatusSilent()]);
      return result;
    } finally {
      set({ savingSchedule: false });
    }
  },

  openPreview: (lock) => set({ previewLock: lock }),
  closePreview: () => set({ previewLock: null }),

  reset: () => {
    statusLiveSync.stop();
    managedLiveSync.stop();
    set({
      tenantId: null,
      status: null,
      statusLastFetchedAt: null,
      managed: [],
      schedule: null,
      lastFetchedAt: null,
      previewLock: null
    });
  }
}));

registerSystemLockListener((lock) => {
  useSystemLockStore.getState().applyServerLock(lock);
});
