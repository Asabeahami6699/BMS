import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../auth/AuthContext";
import type { AgentNotification } from "../api";
import { notificationTargetPath } from "../notificationRoutes";
import {
  selectUnreadNotificationCount,
  useNotificationsStore
} from "../stores/notificationsStore";

function formatWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
}

type Props = {
  enabled: boolean;
};

type TabKey = "unread" | "history";

export function DashboardNotifications({ enabled }: Props) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<TabKey>("unread");
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const items = useNotificationsStore((s) => s.items);
  const loading = useNotificationsStore((s) => s.loading);
  const hydrate = useNotificationsStore((s) => s.hydrate);
  const refreshSilent = useNotificationsStore((s) => s.refreshSilent);
  const startLiveSync = useNotificationsStore((s) => s.startLiveSync);
  const stopLiveSync = useNotificationsStore((s) => s.stopLiveSync);
  const markRead = useNotificationsStore((s) => s.markRead);
  const markAllRead = useNotificationsStore((s) => s.markAllRead);
  const unread = useNotificationsStore(selectUnreadNotificationCount);

  const unreadItems = useMemo(() => items.filter((n) => !n.readAt), [items]);
  const readItems = useMemo(() => items.filter((n) => Boolean(n.readAt)).slice(0, 20), [items]);
  const visibleItems = tab === "unread" ? unreadItems : readItems;

  function cancelClose() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function scheduleClose() {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      closeTimerRef.current = null;
    }, 160);
  }

  function openPanel() {
    setTab("unread");
    setOpen(true);
    void refreshSilent();
  }

  useEffect(() => {
    if (!enabled) {
      stopLiveSync();
      return;
    }
    hydrate();
    startLiveSync();
    return () => stopLiveSync();
  }, [enabled, hydrate, startLiveSync, stopLiveSync]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!panelRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
      cancelClose();
    };
  }, []);

  async function handleNotificationClick(notification: AgentNotification) {
    if (!notification.readAt) {
      await markRead(notification.id);
    }
    const target = notificationTargetPath(notification, user?.role);
    setOpen(false);
    if (target) {
      navigate(target);
    }
  }

  if (!enabled) {
    return null;
  }

  return (
    <div
      className={`dash-notifications${open ? " is-open" : ""}`}
      ref={panelRef}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") {
          cancelClose();
          if (!open) {
            openPanel();
          }
        }
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") {
          scheduleClose();
        }
      }}
    >
      <button
        type="button"
        className={`dash-icon-btn dash-notifications__trigger${unread > 0 ? " has-unread" : ""}`}
        aria-label={`Notifications${unread > 0 ? `, ${unread} unread` : ""}`}
        aria-expanded={open}
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            openPanel();
          }
        }}
      >
        <span aria-hidden>🔔</span>
        {unread > 0 ? (
          <span className="dash-notifications__badge">{unread > 9 ? "9+" : unread}</span>
        ) : null}
      </button>
      {open ? (
        <div
          className="dash-notifications__panel dash-panel-enter"
          role="dialog"
          aria-label="Notifications"
        >
          <header className="dash-notifications__head">
            <h3>Notifications</h3>
            {unread > 0 ? (
              <button type="button" className="button-link" onClick={() => void markAllRead()}>
                Clear all
              </button>
            ) : null}
          </header>

          <div className="dash-notifications__tabs" role="tablist" aria-label="Notification filter">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "unread"}
              className={`dash-notifications__tab${tab === "unread" ? " is-active" : ""}`}
              onClick={() => setTab("unread")}
            >
              <span>Unread</span>
              {unread > 0 ? <span className="dash-notifications__tab-count">{unread}</span> : null}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "history"}
              className={`dash-notifications__tab${tab === "history" ? " is-active" : ""}`}
              onClick={() => setTab("history")}
            >
              <span>History</span>
              {readItems.length > 0 ? (
                <span className="dash-notifications__tab-count">{readItems.length}</span>
              ) : null}
            </button>
          </div>

          <div className="dash-notifications__list">
            {loading && items.length === 0 ? (
              <p className="dash-notifications__empty muted">Loading…</p>
            ) : null}

            {!loading && visibleItems.length === 0 ? (
              <div className="dash-notifications__empty">
                <p className="muted">
                  {tab === "unread"
                    ? "You're all caught up — no unread notifications."
                    : "No read notifications in history yet."}
                </p>
                {tab === "unread" && readItems.length > 0 ? (
                  <button
                    type="button"
                    className="button-link"
                    onClick={() => setTab("history")}
                  >
                    View {readItems.length} read in history
                  </button>
                ) : null}
              </div>
            ) : null}

            {visibleItems.map((n) => {
              const target = notificationTargetPath(n, user?.role);
              const isRead = Boolean(n.readAt);
              return (
                <div
                  key={n.id}
                  className={`dash-notifications__row${isRead ? " is-read" : ""}`}
                >
                  <button
                    type="button"
                    className={`dash-notifications__item${isRead ? " is-read" : ""}${target ? " dash-notifications__item--link" : ""}`}
                    onClick={() => void handleNotificationClick(n)}
                  >
                    <span className="dash-notifications__item-title">
                      {!isRead ? <span className="dash-notifications__unread-dot" aria-hidden /> : null}
                      <span>{n.title}</span>
                    </span>
                    <span className="dash-notifications__item-body muted">{n.body}</span>
                    <span className="dash-notifications__item-meta">
                      <span className="dash-notifications__item-time muted">
                        {formatWhen(n.createdAt)}
                      </span>
                      {target ? <span className="dash-notifications__item-go">Open →</span> : null}
                    </span>
                  </button>
                  {!isRead ? (
                    <button
                      type="button"
                      className="dash-notifications__dismiss"
                      title="Mark as read and clear"
                      aria-label={`Mark "${n.title}" as read`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void markRead(n.id);
                      }}
                    >
                      ✓
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
