import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  HOME_SUSU_FREQUENCY_LABELS,
  formatAccountAmount,
  hasAnyPermission,
  homeSusuAdminCanEditRoster
} from "@bms/shared";
import { useAuth } from "../../auth/AuthContext";
import {
  addHomeSusuMember,
  recordHomeSusuContribution,
  recordHomeSusuPayout,
  removeHomeSusuMember,
  resendHomeSusuInvite,
  startHomeSusuCycle
} from "../api";
import { useHomeSusuStore } from "../stores/homeSusuStore";
import { useHomeSusuLiveSync } from "../hooks/useHomeSusuLiveSync";
import { useToast } from "../../components/Toast";
import { toUserFacingError } from "../../lib/networkError";
import { HomeSusuLayout } from "./HomeSusuLayout";
import { homeSusuPhoneHint, homeSusuPhoneReady, sanitizeHomeSusuPhoneInput } from "./homeSusuPhoneCheck";
import { HomeSusuMembersPage } from "./HomeSusuMembersPage";
import { HomeSusuCollectPage } from "./HomeSusuCollectPage";
import { HomeSusuAlertsPage } from "./HomeSusuAlertsPage";

type Props = {
  basePath?: string;
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? "").join("") || "?";
}

export function HomeSusuGroupPage({ basePath = "/app/home-susu" }: Props) {
  useHomeSusuLiveSync();
  const { groupId = "" } = useParams();
  const { user } = useAuth();
  const { showToast } = useToast();
  const detail = useHomeSusuStore((s) => s.detailById[groupId]);
  const loading = useHomeSusuStore((s) => s.detailLoadingById[groupId]);
  const error = useHomeSusuStore((s) => s.detailErrorById[groupId]);
  const ensureDetail = useHomeSusuStore((s) => s.ensureDetail);
  const setDetail = useHomeSusuStore((s) => s.setDetail);

  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (groupId) {
      void ensureDetail(groupId, { force: true });
    }
  }, [groupId, ensureDetail]);

  const paidIds = useMemo(
    () => new Set((detail?.contributions ?? []).map((c) => c.memberId)),
    [detail]
  );

  const canMembers = hasAnyPermission(user?.permissions, ["home_susu.members.manage"]);
  const canCollect = hasAnyPermission(user?.permissions, ["home_susu.collect"]);
  const canPayout = hasAnyPermission(user?.permissions, ["home_susu.payout"]);
  const canStart = hasAnyPermission(user?.permissions, ["home_susu.groups.manage"]);
  const canOverride = hasAnyPermission(user?.permissions, ["home_susu.payout.override"]);
  const canSms = hasAnyPermission(user?.permissions, ["home_susu.sms.send"]);

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    try {
      await fn();
    } catch (err) {
      showToast(toUserFacingError(err, "Action failed"), "error");
    } finally {
      setBusy(null);
    }
  }

  if (groupId === "members") {
    return <HomeSusuMembersPage basePath={basePath} />;
  }
  if (groupId === "collect") {
    return <HomeSusuCollectPage />;
  }
  if (groupId === "alerts") {
    return <HomeSusuAlertsPage />;
  }

  if (!detail && loading) {
    return (
      <HomeSusuLayout title="Home Susu" backTo={basePath}>
        <p className="hs-panel__hint">Loading group…</p>
      </HomeSusuLayout>
    );
  }
  if (!detail) {
    return (
      <HomeSusuLayout title="Home Susu" backTo={basePath}>
        <article className="hs-empty">
          <h3>{error ?? "Group not found"}</h3>
          <Link to={basePath} className="hs-btn hs-btn--primary">
            Back to groups
          </Link>
        </article>
      </HomeSusuLayout>
    );
  }

  const { group, members, cycle, payoutRecipient } = detail;
  const phoneHint = homeSusuPhoneHint(phone, members);
  const rosterOpen = homeSusuAdminCanEditRoster(cycle?.status);
  const canRemoveMembers = canMembers && !cycle;
  const unpaid = members.filter((m) => !paidIds.has(m.id));
  const allPaid = members.length > 0 && unpaid.length === 0 && Boolean(cycle);
  const waitBlocksPayout = Boolean(group.waitForAllPaid && cycle && unpaid.length > 0);
  const paidCount = paidIds.size;
  const memberCount = cycle?.memberCountSnapshot ?? members.length;
  const progress = memberCount > 0 ? Math.min(100, (paidCount / memberCount) * 100) : 0;

  return (
    <HomeSusuLayout
      title={group.name}
      backTo={basePath}
      subtitle={`${HOME_SUSU_FREQUENCY_LABELS[group.frequency]} · GHS ${formatAccountAmount(group.contributionAmount)} · pot ${formatAccountAmount(group.expectedPot)}`}
      actions={
        canStart && !cycle && group.status !== "completed" && group.status !== "cancelled" ? (
          <button
            type="button"
            className="hs-btn hs-btn--on-hero"
            disabled={busy !== null}
            onClick={() =>
              void run("start", async () => {
                setDetail(await startHomeSusuCycle(group.id));
                showToast("Cycle started", "success");
              })
            }
          >
            {busy === "start" ? "Starting…" : "Start cycle"}
          </button>
        ) : null
      }
    >
      {cycle ? (
        <article className="hs-panel hs-cycle">
          <div className="hs-panel__head">
            <div>
              <p className="hs-hero__eyebrow">Current cycle</p>
              <h3 className="hs-cycle__title">
                Cycle {cycle.cycleNumber}
                <span className={`hs-chip hs-chip--${cycle.status}`}>{cycle.status.replaceAll("_", " ")}</span>
              </h3>
              <p className="hs-panel__hint">
                This round pays <strong>{payoutRecipient?.fullName ?? "the scheduled member"}</strong>
              </p>
            </div>
            <div className="hs-cycle__stat">
              <strong>
                {paidCount}/{memberCount}
              </strong>
              <span>paid</span>
            </div>
          </div>
          <div className="hs-progress hs-progress--lg" aria-hidden>
            <span style={{ width: `${progress}%` }} />
          </div>
          {canPayout ? (
            <div className="hs-payout">
              {waitBlocksPayout && canOverride ? (
                <label className="hs-field">
                  <span>Override reason</span>
                  <input
                    className="hs-input"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Why pay before everyone has contributed?"
                  />
                </label>
              ) : null}
              <button
                type="button"
                className="hs-btn hs-btn--primary hs-btn--block"
                disabled={busy !== null || (waitBlocksPayout && !canOverride)}
                onClick={() =>
                  void run("payout", async () => {
                    setDetail(
                      await recordHomeSusuPayout(group.id, {
                        override: Boolean(waitBlocksPayout),
                        overrideReason: waitBlocksPayout ? overrideReason : undefined
                      })
                    );
                    showToast("Payout recorded", "success");
                  })
                }
              >
                {busy === "payout"
                  ? "Recording…"
                  : `Record payout · GHS ${formatAccountAmount(cycle.expectedPot)}`}
              </button>
              {waitBlocksPayout && !canOverride ? (
                <p className="hs-panel__hint">Wait until every member has paid.</p>
              ) : null}
              {allPaid ? <p className="hs-panel__hint">Everyone has paid. Record the payout to close this cycle.</p> : null}
            </div>
          ) : null}
        </article>
      ) : (
        <article className="hs-panel">
          <p className="hs-panel__hint">
            No cycle in progress. Add members, then start a cycle. During collection (due) you can still add
            people; the roster freezes when it is time to pay.
          </p>
        </article>
      )}

      {canMembers && !rosterOpen ? (
        <p className="hs-panel__hint">
          Roster is frozen until this round is paid. Add members when the next cycle is due.
        </p>
      ) : null}

      {canMembers && rosterOpen ? (
        <article className="hs-panel hs-panel--form">
          <div className="hs-panel__head">
            <div>
              <h3>Add member</h3>
              <p className="hs-panel__hint">
                {cycle?.status === "collecting"
                  ? "This cycle is due — new members join the current pot."
                  : "Name and Ghana phone only — no bank account required."}
              </p>
            </div>
          </div>
          <div className="hs-form-grid hs-form-grid--member">
            <label className="hs-field">
              <span>Full name</span>
              <input
                className="hs-input"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Ama Mensah"
                autoComplete="name"
              />
            </label>
            <label className="hs-field">
              <span>Phone</span>
              <input
                className="hs-input"
                value={phone}
                onChange={(e) => {
                  const next = sanitizeHomeSusuPhoneInput(e.target.value);
                  setPhone(next);
                  const found = homeSusuPhoneHint(next, members);
                  if (found?.kind === "match" && found.fullName) {
                    setFullName(found.fullName);
                  }
                }}
                placeholder="0241234567"
                inputMode="numeric"
                autoComplete="tel"
                pattern="[0-9]*"
              />
              {phoneHint ? (
                <em className={`hs-phone-hint is-${phoneHint.kind}`}>{phoneHint.text}</em>
              ) : null}
            </label>
            <div className="hs-field hs-field--action">
              <span className="hs-field__spacer" />
              <button
                type="button"
                className="hs-btn hs-btn--primary"
                disabled={busy !== null || !homeSusuPhoneReady(phone)}
                onClick={() =>
                  void run("add", async () => {
                    setDetail(await addHomeSusuMember(group.id, { fullName: fullName.trim(), phone }));
                    setFullName("");
                    setPhone("");
                    showToast("Member added", "success");
                  })
                }
              >
                {busy === "add" ? "Adding…" : "Add"}
              </button>
            </div>
          </div>
        </article>
      ) : null}

      <article className="hs-panel">
        <div className="hs-panel__head">
          <h3>Members</h3>
          <span className="hs-chip">{members.length}</span>
        </div>
        {members.length === 0 ? (
          <p className="hs-panel__hint">No members yet.</p>
        ) : (
          <ul className="hs-member-list">
            {members.map((member) => {
              const paid = paidIds.has(member.id);
              const isRecipient = payoutRecipient?.id === member.id;
              return (
                <li key={member.id} className={`hs-member${paid ? " hs-member--paid" : ""}`}>
                  <span className="hs-avatar hs-avatar--sm">{initials(member.fullName)}</span>
                  <div className="hs-member__info">
                    <strong>
                      {member.position}. {member.fullName}
                      {isRecipient ? <span className="hs-chip hs-chip--warm">This round</span> : null}
                    </strong>
                    <span>{member.phone}</span>
                  </div>
                  <div className="hs-member__actions">
                    {cycle ? (
                      <span className={`hs-chip ${paid ? "hs-chip--ok" : "hs-chip--due"}`}>{paid ? "Paid" : "Due"}</span>
                    ) : null}
                    {canCollect && cycle && !paid ? (
                      <button
                        type="button"
                        className="hs-btn hs-btn--primary hs-btn--sm"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`pay-${member.id}`, async () => {
                            setDetail(await recordHomeSusuContribution(group.id, { memberId: member.id }));
                            showToast(`${member.fullName} marked paid`, "success");
                          })
                        }
                      >
                        {busy === `pay-${member.id}` ? "…" : "Mark paid"}
                      </button>
                    ) : null}
                    {canSms ? (
                      <button
                        type="button"
                        className="hs-btn hs-btn--ghost hs-btn--sm"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`sms-${member.id}`, async () => {
                            await resendHomeSusuInvite(group.id, member.id);
                            showToast("Invite SMS queued", "success");
                          })
                        }
                      >
                        SMS
                      </button>
                    ) : null}
                    {canRemoveMembers ? (
                      <button
                        type="button"
                        className="hs-btn hs-btn--ghost hs-btn--sm hs-btn--danger"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(`rm-${member.id}`, async () => {
                            setDetail(await removeHomeSusuMember(group.id, member.id));
                          })
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </article>
    </HomeSusuLayout>
  );
}
