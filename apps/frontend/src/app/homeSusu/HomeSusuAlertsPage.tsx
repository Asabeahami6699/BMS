import { useEffect, useMemo } from "react";
import { useAuth } from "../../auth/AuthContext";
import { useNotificationsStore } from "../stores/notificationsStore";
import { useSettingsWorkspaceStore } from "../stores/settingsWorkspaceStore";
import { HomeSusuLayout } from "./HomeSusuLayout";

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function HomeSusuAlertsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const items = useNotificationsStore((s) => s.items);
  const noteLoading = useNotificationsStore((s) => s.loading);
  const hydrateNotes = useNotificationsStore((s) => s.hydrate);
  const startNotes = useNotificationsStore((s) => s.startLiveSync);
  const stopNotes = useNotificationsStore((s) => s.stopLiveSync);
  const markRead = useNotificationsStore((s) => s.markRead);

  const logItems = useSettingsWorkspaceStore((s) => s.messageLogItems);
  const logLoading = useSettingsWorkspaceStore((s) => s.messageLogLoading);
  const hydrateSection = useSettingsWorkspaceStore((s) => s.hydrateSection);

  useEffect(() => {
    hydrateNotes();
    startNotes();
    if (isAdmin) {
      hydrateSection("notifications");
    }
    return () => stopNotes();
  }, [hydrateNotes, startNotes, stopNotes, hydrateSection, isAdmin]);

  const sms = useMemo(
    () =>
      logItems.filter(
        (row) =>
          row.channel === "sms" &&
          (row.eventType.startsWith("home_susu_") || row.eventType === "test")
      ),
    [logItems]
  );

  const loading = (noteLoading && items.length === 0) || (isAdmin && logLoading && sms.length === 0);

  return (
    <HomeSusuLayout title="Alerts" subtitle="Messages sent to members and updates for you.">
      {loading ? <p className="hs-panel__hint">Loading…</p> : null}

      {items.length > 0 ? (
        <article className="hs-panel">
          <div className="hs-panel__head">
            <h3>Inbox</h3>
            <span className="hs-chip">{items.length}</span>
          </div>
          <ul className="hs-member-list">
            {items.map((row) => (
              <li
                key={row.id}
                className={`hs-member${row.readAt ? "" : " hs-member--paid"}`}
                onClick={() => void markRead(row.id)}
              >
                <div className="hs-member__info">
                  <strong>{row.title}</strong>
                  <span>{row.body}</span>
                  <span>{when(row.createdAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        </article>
      ) : null}

      <article className="hs-panel">
        <div className="hs-panel__head">
          <h3>SMS sent</h3>
          <span className="hs-chip">{sms.length}</span>
        </div>
        {sms.length === 0 && !loading ? (
          <p className="hs-panel__hint">No member SMS yet.</p>
        ) : (
          <ul className="hs-member-list">
            {sms.map((row) => (
              <li key={row.id} className="hs-member">
                <div className="hs-member__info">
                  <strong>
                    {row.customerName || row.recipient}
                    <span className={`hs-chip ${row.status === "sent" ? "hs-chip--ok" : "hs-chip--due"}`}>
                      {row.status}
                    </span>
                  </strong>
                  <span>{row.preview}</span>
                  <span>
                    {row.recipient} · {when(row.createdAt)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </article>
    </HomeSusuLayout>
  );
}
