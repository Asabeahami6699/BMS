import { useEffect, useMemo, useState } from "react";
import { formatAccountAmount, hasAnyPermission, isHomeSusuCollectorRole } from "@bms/shared";
import { useAuth } from "../../auth/AuthContext";
import {
  postHomeSusuCollection,
  returnHomeSusuCollection,
  submitHomeSusuCollection
} from "../api";
import { useHomeSusuStore } from "../stores/homeSusuStore";
import { useHomeSusuLiveSync } from "../hooks/useHomeSusuLiveSync";
import { useToast } from "../../components/Toast";
import { toUserFacingError } from "../../lib/networkError";
import { HomeSusuLayout } from "./HomeSusuLayout";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? "").join("") || "?";
}

export function HomeSusuCollectPage() {
  useHomeSusuLiveSync();
  const { user } = useAuth();
  const { showToast } = useToast();
  const book = useHomeSusuStore((s) => s.collectBook);
  const loading = useHomeSusuStore((s) => s.collectLoading);
  const error = useHomeSusuStore((s) => s.collectError);
  const refreshCollect = useHomeSusuStore((s) => s.refreshCollect);

  const isCollector = isHomeSusuCollectorRole(user?.role);
  const canSubmit = hasAnyPermission(user?.permissions, ["home_susu.collect.submit"]);
  const canPost = hasAnyPermission(user?.permissions, ["home_susu.collect"]);

  const [picked, setPicked] = useState<Record<string, Set<string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [returnId, setReturnId] = useState<string | null>(null);
  const [returnReason, setReturnReason] = useState("");
  const [openBatchId, setOpenBatchId] = useState<string | null>(null);

  useEffect(() => {
    void refreshCollect();
  }, [refreshCollect]);

  const groups = book?.groups ?? [];
  const batches = book?.batches ?? [];
  const inbox = useMemo(
    () => (isCollector ? batches : batches.filter((row) => row.status === "submitted")),
    [batches, isCollector]
  );
  const history = useMemo(
    () => (isCollector ? [] : batches.filter((row) => row.status !== "submitted")),
    [batches, isCollector]
  );

  function toggle(groupId: string, memberId: string) {
    setPicked((prev) => {
      const next = new Set(prev[groupId] ?? []);
      if (next.has(memberId)) {
        next.delete(memberId);
      } else {
        next.add(memberId);
      }
      return { ...prev, [groupId]: next };
    });
  }

  async function sendGroup(groupId: string) {
    const ids = [...(picked[groupId] ?? [])];
    if (ids.length === 0) {
      showToast("Tick the members who paid", "error");
      return;
    }
    setBusy(`send-${groupId}`);
    try {
      await submitHomeSusuCollection({ groupId, memberIds: ids });
      setPicked((prev) => ({ ...prev, [groupId]: new Set() }));
      await refreshCollect();
      showToast("Sent to admin for review", "success");
    } catch (err) {
      showToast(toUserFacingError(err, "Could not send collection"), "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <HomeSusuLayout
      title={isCollector ? "Collect" : "Collections"}
      subtitle={
        isCollector
          ? "Tick members who paid, then send the round to admin to post."
          : "Review collector rounds. Post to mark members paid, or return a round to fix."
      }
      actions={
        <button type="button" className="hs-btn hs-btn--ghost" disabled={loading} onClick={() => void refreshCollect()}>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      }
    >
      {error ? <p className="hs-banner">{error}</p> : null}

      {canSubmit ? (
        groups.length === 0 && !loading ? (
          <article className="hs-empty">
            <h3>No one is due</h3>
            <p className="hs-panel__hint">When a cycle is collecting, unpaid members show up here.</p>
          </article>
        ) : (
          groups.map((group) => {
            const selected = picked[group.groupId] ?? new Set<string>();
            const selectedTotal = selected.size * group.amount;
            return (
              <article key={group.groupId} className="hs-panel">
                <div className="hs-panel__head">
                  <div>
                    <h3>{group.groupName}</h3>
                    <p className="hs-panel__hint">
                      Cycle {group.cycleNumber} · GHS {formatAccountAmount(group.amount)} each
                    </p>
                  </div>
                  <span className="hs-chip">{group.due.length} due</span>
                </div>
                {group.due.length === 0 ? (
                  <p className="hs-panel__hint">Everyone in this cycle is paid or waiting on admin.</p>
                ) : (
                  <ul className="hs-member-list">
                    {group.due.map((member) => {
                      const on = selected.has(member.memberId);
                      return (
                        <li key={member.memberId} className={`hs-member${on ? " hs-member--paid" : ""}`}>
                          <span className="hs-avatar hs-avatar--sm">{initials(member.fullName)}</span>
                          <div className="hs-member__info">
                            <strong>
                              {member.position}. {member.fullName}
                            </strong>
                            <span>{member.phone}</span>
                          </div>
                          <button
                            type="button"
                            className={`hs-collect-mark${on ? " is-on" : ""}`}
                            aria-pressed={on}
                            onClick={() => toggle(group.groupId, member.memberId)}
                          >
                            <span className="hs-collect-mark__box" aria-hidden>
                              {on ? "✓" : ""}
                            </span>
                            {on ? "Collected" : "Due"}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {canSubmit && group.due.length > 0 ? (
                  <div className="hs-hero__actions" style={{ marginTop: "0.85rem" }}>
                    <button
                      type="button"
                      className="hs-btn hs-btn--primary"
                      disabled={busy !== null || selected.size === 0}
                      onClick={() => void sendGroup(group.groupId)}
                    >
                      {busy === `send-${group.groupId}`
                        ? "Sending…"
                        : `Send to admin · ${selected.size} · GHS ${formatAccountAmount(selectedTotal)}`}
                    </button>
                  </div>
                ) : null}
              </article>
            );
          })
        )
      ) : null}

      <article className="hs-panel">
        <div className="hs-panel__head">
          <h3>{isCollector ? "Sent to admin" : "Waiting to post"}</h3>
          <span className="hs-chip">{inbox.length}</span>
        </div>
        {inbox.length === 0 ? (
          <p className="hs-panel__hint">
            {isCollector ? "No open rounds. Collect and send when you are done walking." : "No collector rounds waiting."}
          </p>
        ) : (
          <ul className="hs-member-list">
            {inbox.map((batch) => {
              const open = openBatchId === batch.id;
              return (
                <li key={batch.id} className="hs-collect-round">
                  <div className="hs-member hs-collect-batch">
                    <span className="hs-avatar hs-avatar--sm">{initials(batch.collectorName)}</span>
                    <div className="hs-member__info">
                      <strong>
                        {batch.groupName} · {batch.memberCount} paid
                      </strong>
                      <span>
                        {batch.collectorName} · GHS {formatAccountAmount(batch.amount)} · {batch.status}
                        {batch.reviewNote ? ` · ${batch.reviewNote}` : ""}
                      </span>
                    </div>
                    <div className="hs-member__actions">
                      <button
                        type="button"
                        className="hs-btn hs-btn--ghost hs-btn--sm"
                        aria-expanded={open}
                        onClick={() => setOpenBatchId(open ? null : batch.id)}
                      >
                        {open ? "Hide" : "Lines"}
                      </button>
                      {canPost && batch.status === "submitted" ? (
                        <>
                          <button
                            type="button"
                            className="hs-btn hs-btn--primary hs-btn--sm"
                            disabled={busy !== null}
                            onClick={() =>
                              void (async () => {
                                setBusy(`post-${batch.id}`);
                                try {
                                  await postHomeSusuCollection(batch.id);
                                  await refreshCollect();
                                  showToast("Collection posted", "success");
                                } catch (err) {
                                  showToast(toUserFacingError(err, "Could not post"), "error");
                                } finally {
                                  setBusy(null);
                                }
                              })()
                            }
                          >
                            {busy === `post-${batch.id}` ? "…" : "Post"}
                          </button>
                          <button
                            type="button"
                            className="hs-btn hs-btn--ghost hs-btn--sm"
                            disabled={busy !== null}
                            onClick={() => {
                              setReturnId(batch.id);
                              setReturnReason("");
                            }}
                          >
                            Return
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>
                  {open ? (
                    <ul className="hs-collect-lines">
                      {batch.lines.map((line) => (
                        <li key={line.id}>
                          <strong>{line.fullName}</strong>
                          <span>{line.phone}</span>
                          <span>GHS {formatAccountAmount(line.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </article>

      {returnId ? (
        <article className="hs-panel hs-panel--form">
          <div className="hs-panel__head">
            <h3>Return round</h3>
          </div>
          <label className="hs-field">
            <span>Reason</span>
            <input
              className="hs-input"
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder="Missing cash / wrong member"
            />
          </label>
          <div className="hs-hero__actions">
            <button type="button" className="hs-btn hs-btn--ghost" onClick={() => setReturnId(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="hs-btn hs-btn--primary"
              disabled={busy !== null || returnReason.trim().length < 2}
              onClick={() =>
                void (async () => {
                  setBusy(`return-${returnId}`);
                  try {
                    await returnHomeSusuCollection(returnId, { reason: returnReason.trim() });
                    setReturnId(null);
                    await refreshCollect();
                    showToast("Returned to collector", "success");
                  } catch (err) {
                    showToast(toUserFacingError(err, "Could not return"), "error");
                  } finally {
                    setBusy(null);
                  }
                })()
              }
            >
              {busy?.startsWith("return-") ? "Returning…" : "Return"}
            </button>
          </div>
        </article>
      ) : null}

      {history.length > 0 ? (
        <article className="hs-panel">
          <div className="hs-panel__head">
            <h3>Posted / returned</h3>
          </div>
          <ul className="hs-member-list">
            {history.slice(0, 12).map((batch) => (
              <li key={batch.id} className="hs-member">
                <div className="hs-member__info">
                  <strong>
                    {batch.groupName} · {batch.status}
                  </strong>
                  <span>
                    {batch.collectorName} · {batch.memberCount} · GHS {formatAccountAmount(batch.amount)}
                    {batch.reviewNote ? ` · ${batch.reviewNote}` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </article>
      ) : null}
    </HomeSusuLayout>
  );
}
