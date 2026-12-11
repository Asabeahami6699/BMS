import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  hasAnyPermission,
  homeSusuAdminCanEditRoster,
  isHomeSusuCollectorRole
} from "@bms/shared";
import { useAuth } from "../../auth/AuthContext";
import {
  addHomeSusuMember,
  proposeHomeSusuMember,
  removeHomeSusuMember,
  reviewHomeSusuMemberProposal
} from "../api";
import { useHomeSusuStore } from "../stores/homeSusuStore";
import { useHomeSusuLiveSync } from "../hooks/useHomeSusuLiveSync";
import { useToast } from "../../components/Toast";
import { toUserFacingError } from "../../lib/networkError";
import { HomeSusuLayout } from "./HomeSusuLayout";
import { homeSusuPhoneHint, homeSusuPhoneReady, sanitizeHomeSusuPhoneInput } from "./homeSusuPhoneCheck";

type Props = {
  basePath?: string;
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? "").join("") || "?";
}

export function HomeSusuMembersPage({ basePath = "/app/home-susu" }: Props) {
  useHomeSusuLiveSync();
  const { user } = useAuth();
  const { showToast } = useToast();
  const members = useHomeSusuStore((s) => s.members);
  const groups = useHomeSusuStore((s) => s.groups);
  const proposals = useHomeSusuStore((s) => s.proposals);
  const loading = useHomeSusuStore((s) => s.loading);
  const error = useHomeSusuStore((s) => s.error);
  const refresh = useHomeSusuStore((s) => s.refresh);
  const setDetail = useHomeSusuStore((s) => s.setDetail);

  const isCollector = isHomeSusuCollectorRole(user?.role);
  const canManage = hasAnyPermission(user?.permissions, ["home_susu.members.manage"]);
  const canPropose = hasAnyPermission(user?.permissions, ["home_susu.members.propose"]);
  const openGroups = useMemo(
    () => groups.filter((g) => g.status !== "completed" && g.status !== "cancelled"),
    [groups]
  );
  const adminAddGroups = useMemo(
    () => openGroups.filter((g) => homeSusuAdminCanEditRoster(g.activeCycleStatus)),
    [openGroups]
  );

  const [groupId, setGroupId] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  const selectedGroupId =
    groupId || (isCollector ? openGroups[0]?.id : adminAddGroups[0]?.id) || "";
  const phonePeople = useMemo(
    () => [
      ...members.map((row) => ({ fullName: row.fullName, phone: row.phone })),
      ...proposals.map((row) => ({ fullName: row.fullName, phone: row.phone }))
    ],
    [members, proposals]
  );
  const phoneHint = homeSusuPhoneHint(phone, phonePeople);
  const pending = proposals.filter((row) => row.status === "pending");
  const mine = isCollector ? proposals : pending;

  async function run(key: string, work: () => Promise<void>) {
    setBusy(key);
    try {
      await work();
    } catch (err) {
      showToast(toUserFacingError(err, "Could not update member"), "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <HomeSusuLayout
      title="Members"
      subtitle={
        isCollector
          ? "Register a person, pick their group, and send to admin. After they approve, the member is in that group."
          : "Approve collector registrations. You can add someone yourself only while a cycle is due, or before a cycle starts."
      }
    >
      {error ? <p className="hs-banner">{error}</p> : null}

      {canPropose && isCollector ? (
        <article className="hs-panel hs-panel--form">
          <div className="hs-panel__head">
            <div>
              <h3>Register member</h3>
              <p className="hs-panel__hint">Name, Ghana phone, and group. Admin must approve before they join.</p>
            </div>
          </div>
          {openGroups.length === 0 ? (
            <p className="hs-panel__hint">No open groups yet. Ask admin to create one.</p>
          ) : (
            <div className="hs-form-grid hs-form-grid--member">
              <label className="hs-field">
                <span>Group</span>
                <select
                  className="hs-input"
                  value={selectedGroupId}
                  onChange={(e) => setGroupId(e.target.value)}
                >
                  {openGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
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
                    const found = homeSusuPhoneHint(next, phonePeople);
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
                  disabled={busy !== null || !selectedGroupId || !homeSusuPhoneReady(phone)}
                  onClick={() =>
                    void run("propose", async () => {
                      await proposeHomeSusuMember({
                        groupId: selectedGroupId,
                        fullName: fullName.trim(),
                        phone
                      });
                      await refresh();
                      setFullName("");
                      setPhone("");
                      showToast("Sent to admin", "success");
                    })
                  }
                >
                  {busy === "propose" ? "Sending…" : "Send to admin"}
                </button>
              </div>
            </div>
          )}
        </article>
      ) : null}

      {canManage && !isCollector ? (
        <article className="hs-panel hs-panel--form">
          <div className="hs-panel__head">
            <div>
              <h3>Add member</h3>
              <p className="hs-panel__hint">
                Only while collection is due, or before you start a cycle. Name and Ghana phone — no bank
                account.
              </p>
            </div>
          </div>
          {adminAddGroups.length === 0 ? (
            <p className="hs-panel__hint">
              No group is due right now. Start a cycle, or wait until payout is recorded, then add before the
              next round.
            </p>
          ) : (
            <div className="hs-form-grid hs-form-grid--member">
              <label className="hs-field">
                <span>Group</span>
                <select
                  className="hs-input"
                  value={selectedGroupId}
                  onChange={(e) => setGroupId(e.target.value)}
                >
                  {adminAddGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                      {g.activeCycleStatus === "collecting" ? " · due" : " · before cycle"}
                    </option>
                  ))}
                </select>
              </label>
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
                    const found = homeSusuPhoneHint(next, phonePeople);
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
                  disabled={busy !== null || !selectedGroupId || !homeSusuPhoneReady(phone)}
                  onClick={() =>
                    void run("add", async () => {
                      const detail = await addHomeSusuMember(selectedGroupId, {
                        fullName: fullName.trim(),
                        phone
                      });
                      setDetail(detail);
                      await refresh();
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
          )}
        </article>
      ) : null}

      <article className="hs-panel">
        <div className="hs-panel__head">
          <h3>{isCollector ? "Sent to admin" : "Waiting to join"}</h3>
          <span className="hs-chip">{mine.length}</span>
        </div>
        {mine.length === 0 ? (
          <p className="hs-panel__hint">
            {isCollector ? "No registrations waiting." : "No collector registrations waiting."}
          </p>
        ) : (
          <ul className="hs-member-list">
            {mine.map((row) => (
              <li key={row.id} className="hs-member">
                <span className="hs-avatar hs-avatar--sm">{initials(row.fullName)}</span>
                <div className="hs-member__info">
                  <strong>{row.fullName}</strong>
                  <span>
                    {row.phone} · {row.groupName} · {row.status}
                    {row.reviewNote ? ` · ${row.reviewNote}` : ""}
                  </span>
                  <span>{row.submittedByName}</span>
                </div>
                {canManage && row.status === "pending" ? (
                  <div className="hs-member__actions">
                    <button
                      type="button"
                      className="hs-btn hs-btn--primary hs-btn--sm"
                      disabled={
                        busy !== null || !adminAddGroups.some((g) => g.id === row.groupId)
                      }
                      title={
                        adminAddGroups.some((g) => g.id === row.groupId)
                          ? undefined
                          : "Approve when this group's cycle is due"
                      }
                      onClick={() =>
                        void run(`ok-${row.id}`, async () => {
                          await reviewHomeSusuMemberProposal(row.id, { action: "approve" });
                          await refresh();
                          showToast(`${row.fullName} added to ${row.groupName}`, "success");
                        })
                      }
                    >
                      {busy === `ok-${row.id}` ? "…" : "Approve"}
                    </button>
                    <button
                      type="button"
                      className="hs-btn hs-btn--ghost hs-btn--sm"
                      disabled={busy !== null}
                      onClick={() => {
                        setRejectId(row.id);
                        setRejectReason("");
                      }}
                    >
                      Return
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </article>

      {rejectId ? (
        <article className="hs-panel hs-panel--form">
          <div className="hs-panel__head">
            <h3>Return registration</h3>
          </div>
          <label className="hs-field">
            <span>Reason</span>
            <input
              className="hs-input"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Wrong group / already in another round"
            />
          </label>
          <div className="hs-hero__actions">
            <button type="button" className="hs-btn hs-btn--ghost" onClick={() => setRejectId(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="hs-btn hs-btn--primary"
              disabled={busy !== null || rejectReason.trim().length < 2}
              onClick={() =>
                void run(`no-${rejectId}`, async () => {
                  await reviewHomeSusuMemberProposal(rejectId, {
                    action: "reject",
                    reason: rejectReason.trim()
                  });
                  setRejectId(null);
                  await refresh();
                  showToast("Returned to collector", "success");
                })
              }
            >
              {busy?.startsWith("no-") ? "Returning…" : "Return"}
            </button>
          </div>
        </article>
      ) : null}

      <article className="hs-panel">
        <div className="hs-panel__head">
          <h3>In groups</h3>
          <span className="hs-chip">{loading && members.length === 0 ? "…" : members.length}</span>
        </div>
        {members.length === 0 && !loading ? (
          <p className="hs-panel__hint">No members yet.</p>
        ) : (
          <ul className="hs-member-list">
            {members.map((member) => (
              <li key={member.id} className="hs-member">
                <span className="hs-avatar hs-avatar--sm">{initials(member.fullName)}</span>
                <div className="hs-member__info">
                  <strong>{member.fullName}</strong>
                  <span>
                    {member.phone} ·{" "}
                    <Link to={`${basePath}/${member.groupId}`}>{member.groupName}</Link>
                  </span>
                </div>
                {canManage && !groups.find((g) => g.id === member.groupId)?.activeCycleStatus ? (
                  <div className="hs-member__actions">
                    <button
                      type="button"
                      className="hs-btn hs-btn--ghost hs-btn--sm"
                      disabled={busy !== null}
                      onClick={() =>
                        void run(`rm-${member.id}`, async () => {
                          setDetail(await removeHomeSusuMember(member.groupId, member.id));
                          await refresh();
                          showToast(`${member.fullName} removed`, "success");
                        })
                      }
                    >
                      {busy === `rm-${member.id}` ? "…" : "Remove"}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </article>
    </HomeSusuLayout>
  );
}
