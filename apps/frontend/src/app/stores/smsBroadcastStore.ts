import { create } from "zustand";
import type { SmsBroadcastDesk, SmsBroadcastSendResult, SmsBroadcastTopic } from "@bms/shared";
import {
  getTenantId,
  getTenantSmsBroadcast,
  saveTenantSmsBroadcastTemplate,
  sendTenantSmsBroadcast
} from "../api";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh,
  runHydrate
} from "./storeSync";

type SmsBroadcastState = {
  desk: SmsBroadcastDesk | null;
  loading: boolean;
  saving: boolean;
  sending: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  liveSyncActive: boolean;
  hydrate: (options?: { force?: boolean }) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  startLiveSync: () => void;
  stopLiveSync: () => void;
  saveTemplate: (topic: SmsBroadcastTopic, body: string) => Promise<void>;
  send: (topic: SmsBroadcastTopic, body: string) => Promise<SmsBroadcastSendResult>;
};

let fetchInFlight: Promise<void> | null = null;
let lastSnapshotKey = "";
const silentScheduler = createSilentRefreshScheduler();
const liveSync = createLiveSyncManager();

function snapshotKey(desk: SmsBroadcastDesk | null): string {
  if (!desk) {
    return "";
  }
  return `${desk.recipientCount}|${desk.lastSend?.sentAt ?? ""}|${desk.templates
    .map((row) => `${row.topic}:${row.body}:${row.updatedAt ?? ""}`)
    .join("|")}`;
}

export const useSmsBroadcastStore = create<SmsBroadcastState>((set, get) => ({
  desk: null,
  loading: false,
  saving: false,
  sending: false,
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
        const desk = await getTenantSmsBroadcast();
        const key = snapshotKey(desk);
        if (key !== lastSnapshotKey) {
          lastSnapshotKey = key;
          set({ desk, lastFetchedAt: Date.now(), error: null });
        } else {
          set({ lastFetchedAt: Date.now(), error: null });
        }
      } catch (error) {
        set({ error: toUserFacingError(error, "Could not load broadcast templates") });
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
        const desk = await getTenantSmsBroadcast();
        const key = snapshotKey(desk);
        if (key !== lastSnapshotKey) {
          lastSnapshotKey = key;
          set({ desk, lastFetchedAt: Date.now() });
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
      tables: ["tenant_sms_broadcast_templates", "tenant_sms_broadcasts", "sms_outbox"],
      onRefresh: () => void get().refreshSilent(),
      isStale: () => !isFresh(get().lastFetchedAt)
    });
  },

  stopLiveSync: () => {
    liveSync.stop();
    silentScheduler.clear();
    set({ liveSyncActive: false });
  },

  saveTemplate: async (topic, body) => {
    set({ saving: true, error: null });
    try {
      await saveTenantSmsBroadcastTemplate({ topic, body });
      set({ lastFetchedAt: null });
      await get().refresh();
    } catch (error) {
      const message = toUserFacingError(error, "Could not save template");
      set({ error: message });
      throw new Error(message);
    } finally {
      set({ saving: false });
    }
  },

  send: async (topic, body) => {
    set({ sending: true, error: null });
    try {
      const result = await sendTenantSmsBroadcast({ topic, body });
      set({ lastFetchedAt: null });
      await get().refresh();
      return result;
    } catch (error) {
      const message = toUserFacingError(error, "Could not send message");
      set({ error: message });
      throw new Error(message);
    } finally {
      set({ sending: false });
    }
  }
}));
