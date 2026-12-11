import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  HOME_SUSU_FREQUENCY_LABELS,
  formatAccountAmount,
  hasAnyPermission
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

type Props = {
  basePath?: string;
};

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

  if (!detail && loading) {
    return <p className="muted">Loading group…</p>;
  }
  if (!detail) {
    return (
      <article className="card">
        <p>{error ?? "Group not found"}</p>
        <Link to={basePath}>Back to groups</Link>
      </article>
    );
  }

  const { group, members, cycle, payoutRecipient } = detail;
  const rosterFrozen = Boolean(cycle);
  const unpaid = members.filter((m) => !paidIds.has(m.id));
  const allPaid = members.length > 0 && unpaid.length === 0 && cycle;
  const waitBlocksPayout = Boolean(group.waitForAllPaid && cycle && unpaid.length > 0);

  return (
    <div className="home-susu-page">
      <p>
        <Link to={basePath}>← Groups</Link>
      </p>
      <header className="home-susu-hero">
        <div>
          <h2>{group.name}</h2>
          <p className="muted">
            GHS {formatAccountAmount(group.contributionAmount)} {HOME_SUSU_FREQUENCY_LABELS[group.frequency]} · pot GHS{" "}
            {formatAccountAmount(group.expectedPot)} · {group.status.replace("_", " ")}
          </p>
        </div>
        {canStart && !cycle && group.status !== "completed" && group.status !== "cancelled" ? (
          <button
            type="button"
            className="button primary home-susu-btn"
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
        ) : null}
      </header>

      {cycle ? (
        <article className="card">
          <h3>
            Cycle {cycle.cycleNumber} · {cycle.status.replaceAll("_", " ")}
          </h3>
          <p>
            Paying <strong>{payoutRecipient?.fullName ?? "scheduled member"}</strong>. {paidIds.size}/{cycle.memberCountSnapshot}{" "}
            paid.
          </p>
          {canPayout ? (
            <div className="home-susu-payout">
              {waitBlocksPayout && canOverride ? (
                <label>
                  Override reason (pay before everyone has paid)
                  <input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} />
                </label>
              ) : null}
              <button
                type="button"
                className="button primary home-susu-btn"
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
                  : `Record payout GHS ${formatAccountAmount(cycle.expectedPot)}`}
              </button>
              {waitBlocksPayout && !canOverride ? (
                <p className="muted">Wait until every member has paid.</p>
              ) : null}
              {allPaid ? <p className="muted">Everyone has paid. Record the payout to close this cycle.</p> : null}
            </div>
          ) : null}
        </article>
      ) : (
        <article className="card">
          <p className="muted">No cycle in progress. Add members, then start a cycle to freeze the roster.</p>
        </article>
      )}

      {canMembers && !rosterFrozen ? (
        <article className="card home-susu-form">
          <h3>Add member</h3>
          <label>
            Full name
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </label>
          <label>
            Phone
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0241234567" />
          </label>
          <button
            type="button"
            className="button primary home-susu-btn"
            disabled={busy !== null}
            onClick={() =>
              void run("add", async () => {
                setDetail(await addHomeSusuMember(group.id, { fullName: fullName.trim(), phone }));
                setFullName("");
                setPhone("");
                showToast("Member added", "success");
              })
            }
          >
            {busy === "add" ? "Adding…" : "Add member"}
          </button>
        </article>
      ) : null}

      <article className="card">
        <h3>Members</h3>
        <ul className="home-susu-members">
          {members.map((member) => {
            const paid = paidIds.has(member.id);
            return (
              <li key={member.id} className="home-susu-member">
                <div>
                  <strong>
                    {member.position}. {member.fullName}
                  </strong>
                  <p className="muted">{member.phone}</p>
                </div>
                <div className="home-susu-member__actions">
                  {cycle ? (
                    <span className={`status-pill${paid ? " status-pill--active" : ""}`}>
                      {paid ? "Paid" : "Due"}
                    </span>
                  ) : null}
                  {canCollect && cycle && !paid ? (
                    <button
                      type="button"
                      className="button primary home-susu-btn"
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
                      className="button secondary"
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
                  {canMembers && !rosterFrozen ? (
                    <button
                      type="button"
                      className="button secondary"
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
      </article>
    </div>
  );
}
