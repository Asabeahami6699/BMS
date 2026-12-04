import { useEffect, useRef, useState } from "react";
import { flushOfflineQueue, retrySingleOfflineItem } from "../agentSync";
import { useAgentCollectionStore } from "../stores/agentCollectionStore";
import { useAgentCustomerStore } from "../stores/agentCustomerStore";
import {
  getOfflineQueue,
  OFFLINE_QUEUE_EVENT,
  removeOfflineItems,
  type OfflineQueueItem
} from "../../lib/offlineQueue";
import { useNetworkStatus } from "../../lib/useNetworkStatus";
import { useToast } from "../../components/Toast";
import { toUserFacingError } from "../../lib/networkError";

export function OfflineSyncInspector() {
  const { online } = useNetworkStatus();
  const { showToast } = useToast();
  const customers = useAgentCustomerStore((s) => s.customers);
  const refreshToday = useAgentCollectionStore((s) => s.refreshToday);

  const [items, setItems] = useState<OfflineQueueItem[]>(() => getOfflineQueue());
  const [expanded, setExpanded] = useState(() =>
    getOfflineQueue().some((item) => Boolean(item.lastError))
  );
  const [syncing, setSyncing] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [confirmDiscardId, setConfirmDiscardId] = useState<string | null>(null);
  const prevFailedCountRef = useRef(
    getOfflineQueue().filter((item) => Boolean(item.lastError)).length
  );

  useEffect(() => {
    const refresh = () => {
      const next = getOfflineQueue();
      setItems(next);
      const nextFailedCount = next.filter((item) => Boolean(item.lastError)).length;
      if (nextFailedCount > prevFailedCountRef.current) {
        setExpanded(true);
      }
      prevFailedCountRef.current = nextFailedCount;
    };
    refresh();
    const timer = window.setInterval(refresh, 4000);
    window.addEventListener("storage", refresh);
    window.addEventListener(OFFLINE_QUEUE_EVENT, refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("storage", refresh);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, refresh);
    };
  }, []);

  if (items.length === 0) {
    return null;
  }

  const nameById = new Map(customers.map((c) => [c.id, c.fullName]));
  const failedCount = items.filter((item) => Boolean(item.lastError)).length;

  async function handleRetrySync() {
    if (!online || syncing) return;
    setSyncing(true);
    try {
      const res = await flushOfflineQueue();
      setItems(getOfflineQueue());
      if (res.synced > 0) {
        showToast(`Synced ${res.synced} queued item(s)`, "success");
        await refreshToday();
      }
      if (res.failed > 0) {
        setExpanded(true);
        showToast(res.errors[0] || `${res.failed} item(s) still failed to sync`, "error");
      }
    } catch (err) {
      showToast(toUserFacingError(err, "Sync failed"), "error");
    } finally {
      setSyncing(false);
    }
  }

  async function handleRetryOne(clientId: string) {
    if (!online || syncing || retryingId) return;
    setRetryingId(clientId);
    try {
      const res = await retrySingleOfflineItem(clientId);
      setItems(getOfflineQueue());
      if (res.ok) {
        showToast("Item synced successfully", "success");
        setConfirmDiscardId(null);
      } else {
        showToast(res.error || "Item failed to sync", "error");
      }
    } catch (err) {
      showToast(toUserFacingError(err, "Retry failed"), "error");
    } finally {
      setRetryingId(null);
    }
  }

  function handleDiscardOne(clientId: string) {
    removeOfflineItems([clientId]);
    setItems(getOfflineQueue());
    setConfirmDiscardId(null);
    showToast("Removed queued item from this phone", "info");
  }

  return (
    <article
      className="card agent-card eod-guard-banner"
      role="status"
      style={
        failedCount > 0
          ? {
              borderColor: "color-mix(in srgb, var(--danger) 45%, var(--border))"
            }
          : undefined
      }
    >
      <div className="eod-guard-banner__body">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            flexWrap: "wrap"
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
            <strong>
              Offline sync queue ({items.length} pending item{items.length === 1 ? "" : "s"})
            </strong>
            {failedCount > 0 ? (
              <span className="status-pill status-pill--failed">
                {failedCount} failed — needs attention
              </span>
            ) : null}
          </div>
          <div style={{ display: "flex", gap: "0.4rem" }}>
            <button
              type="button"
              className="button secondary"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "Hide" : "Inspect"}
            </button>
            <button
              type="button"
              className="button"
              disabled={!online || syncing || Boolean(retryingId)}
              onClick={() => void handleRetrySync()}
            >
              {syncing ? "Syncing…" : online ? "Retry all" : "Offline"}
            </button>
          </div>
        </div>
        <p className="muted">
          {failedCount > 0
            ? "One or more queued items were rejected by the server. Review the reason below to retry individually or discard invalid entries."
            : "Saved safely on this phone. Tap Retry all once connected to upload all queued collections and registrations."}
        </p>

        {expanded ? (
          <div className="eod-guard-list" style={{ marginTop: "0.5rem" }}>
            {items.map((item) => {
              const isRetrying = retryingId === item.clientId;
              const isConfirmingDiscard = confirmDiscardId === item.clientId;
              return (
                <div
                  key={item.clientId}
                  className="eod-guard-list__row"
                  style={{
                    flexDirection: "column",
                    alignItems: "stretch",
                    gap: "0.35rem",
                    padding: "0.55rem 0.65rem",
                    borderRadius: "8px",
                    border: item.lastError
                      ? "1px solid color-mix(in srgb, var(--danger) 35%, transparent)"
                      : "1px solid var(--border)",
                    background: item.lastError
                      ? "color-mix(in srgb, var(--danger) 6%, transparent)"
                      : "transparent"
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "0.5rem",
                      flexWrap: "wrap"
                    }}
                  >
                    {item.type === "daily_collection" ? (
                      <span>
                        <strong>Daily collection</strong> ·{" "}
                        {nameById.get(item.payload.customerId) ?? item.payload.customerId} · GHS{" "}
                        {item.payload.amount.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2
                        })}
                      </span>
                    ) : (
                      <span>
                        <strong>New registration</strong> · {item.payload.fullName}
                      </span>
                    )}
                    <small className="muted">
                      {new Date(item.createdAt).toLocaleTimeString(undefined, {
                        hour: "2-digit",
                        minute: "2-digit"
                      })}
                      {item.retryCount && item.retryCount > 0
                        ? ` · ${item.retryCount} attempt${item.retryCount === 1 ? "" : "s"}`
                        : ""}
                    </small>
                  </div>

                  {item.lastError ? (
                    <div
                      role="alert"
                      style={{
                        fontSize: "0.8rem",
                        color: "var(--danger)",
                        fontWeight: 500,
                        lineHeight: 1.35
                      }}
                    >
                      Sync error: {item.lastError}
                    </div>
                  ) : null}

                  <div
                    style={{
                      display: "flex",
                      justifyContent: "flex-end",
                      gap: "0.4rem",
                      flexWrap: "wrap"
                    }}
                  >
                    {isConfirmingDiscard ? (
                      <>
                        <button
                          type="button"
                          className="button secondary"
                          style={{ padding: "0.3rem 0.6rem", fontSize: "0.78rem" }}
                          onClick={() => setConfirmDiscardId(null)}
                        >
                          Keep
                        </button>
                        <button
                          type="button"
                          className="button"
                          style={{
                            padding: "0.3rem 0.6rem",
                            fontSize: "0.78rem",
                            background: "var(--danger)",
                            borderColor: "var(--danger)"
                          }}
                          onClick={() => handleDiscardOne(item.clientId)}
                        >
                          Confirm discard
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="button secondary"
                          style={{ padding: "0.3rem 0.65rem", fontSize: "0.78rem" }}
                          disabled={!online || syncing || Boolean(retryingId)}
                          onClick={() => void handleRetryOne(item.clientId)}
                        >
                          {isRetrying ? "Retrying…" : "Retry"}
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          style={{
                            padding: "0.3rem 0.65rem",
                            fontSize: "0.78rem",
                            color: "var(--danger)"
                          }}
                          disabled={syncing || isRetrying}
                          onClick={() => setConfirmDiscardId(item.clientId)}
                        >
                          Discard
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </article>
  );
}
