import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  HOME_SUSU_FREQUENCIES,
  HOME_SUSU_FREQUENCY_LABELS,
  formatAccountAmount,
  hasAnyPermission,
  type HomeSusuFrequency,
  type HomeSusuGroup
} from "@bms/shared";
import { useAuth } from "../../auth/AuthContext";
import { ALL_BRANCHES_SCOPE, createHomeSusuGroup, getRuntimeBranchId } from "../api";
import { useBranchesStore } from "../stores/branchesStore";
import { useHomeSusuStore } from "../stores/homeSusuStore";
import { useHomeSusuLiveSync } from "../hooks/useHomeSusuLiveSync";
import { useToast } from "../../components/Toast";
import { toUserFacingError } from "../../lib/networkError";
import { HomeSusuLayout } from "./HomeSusuLayout";

type Props = {
  basePath?: string;
};

function groupInitials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((p) => p[0]?.toUpperCase() ?? "").join("") || "HS";
}

function statusLabel(status: HomeSusuGroup["status"]): string {
  if (status === "recruiting") return "Recruiting";
  if (status === "active") return "Active";
  if (status === "completed") return "Completed";
  if (status === "cancelled") return "Cancelled";
  return "Draft";
}

export function HomeSusuGroupsPage({ basePath = "/app/home-susu" }: Props) {
  useHomeSusuLiveSync();
  const { user } = useAuth();
  const { showToast } = useToast();
  const groups = useHomeSusuStore((s) => s.groups);
  const summary = useHomeSusuStore((s) => s.summary);
  const loading = useHomeSusuStore((s) => s.loading);
  const error = useHomeSusuStore((s) => s.error);
  const lastFetchedAt = useHomeSusuStore((s) => s.lastFetchedAt);
  const liveSyncActive = useHomeSusuStore((s) => s.liveSyncActive);
  const refresh = useHomeSusuStore((s) => s.refresh);
  const upsertGroup = useHomeSusuStore((s) => s.upsertGroup);
  const branches = useBranchesStore((s) => s.branches);
  useEffect(() => {
    useBranchesStore.getState().hydrate();
  }, []);

  const canManage = hasAnyPermission(user?.permissions, ["home_susu.groups.manage"]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("50");
  const [frequency, setFrequency] = useState<HomeSusuFrequency>("weekly");
  const [branchId, setBranchId] = useState(user?.branchId ?? "");
  const [busy, setBusy] = useState(false);

  const defaultBranch = useMemo(() => {
    if (user?.scopeType === "branch" && user.branchId && user.branchId !== ALL_BRANCHES_SCOPE) {
      return user.branchId;
    }
    const runtime = getRuntimeBranchId();
    if (runtime && runtime !== ALL_BRANCHES_SCOPE && branches.some((b) => b.id === runtime)) {
      return runtime;
    }
    return branches[0]?.id ?? "";
  }, [user?.scopeType, user?.branchId, branches]);

  const updatedLabel = useMemo(() => {
    if (!lastFetchedAt) {
      return loading ? "Loading…" : "Not loaded yet";
    }
    return `Updated ${new Date(lastFetchedAt).toLocaleTimeString()}${liveSyncActive ? " · Live" : ""}`;
  }, [lastFetchedAt, liveSyncActive, loading]);

  async function handleCreate() {
    const contributionAmount = Number(amount);
    const resolvedBranch = branchId && branchId !== ALL_BRANCHES_SCOPE ? branchId : defaultBranch;
    if (!name.trim() || !(contributionAmount > 0)) {
      showToast("Enter a group name and contribution amount", "error");
      return;
    }
    if (!resolvedBranch || resolvedBranch === ALL_BRANCHES_SCOPE) {
      showToast("Select a branch for this group", "error");
      return;
    }
    setBusy(true);
    try {
      const group = await createHomeSusuGroup({
        name: name.trim(),
        branchId: resolvedBranch,
        contributionAmount,
        frequency,
        waitForAllPaid: true,
        smsEnabled: true
      });
      upsertGroup(group);
      setCreating(false);
      setName("");
      showToast("Home Susu group created", "success");
    } catch (err) {
      showToast(toUserFacingError(err, "Could not create group"), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <HomeSusuLayout
      title="Home Susu"
      subtitle={updatedLabel}
      actions={
        <>
          <button type="button" className="hs-btn hs-btn--ghost" disabled={loading} onClick={() => void refresh()}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
          {canManage ? (
            <button type="button" className="hs-btn hs-btn--on-hero" onClick={() => setCreating((v) => !v)}>
              {creating ? "Cancel" : "New group"}
            </button>
          ) : null}
        </>
      }
    >
      {summary ? (
        <div className="hs-kpis">
          <article className="hs-kpi">
            <span className="hs-kpi__label">Groups</span>
            <strong className="hs-kpi__value">{summary.groups}</strong>
          </article>
          <article className="hs-kpi hs-kpi--ok">
            <span className="hs-kpi__label">Active</span>
            <strong className="hs-kpi__value">{summary.activeGroups}</strong>
          </article>
          <article className="hs-kpi hs-kpi--warm">
            <span className="hs-kpi__label">Collecting</span>
            <strong className="hs-kpi__value">{summary.collectingCycles}</strong>
          </article>
          <article className="hs-kpi">
            <span className="hs-kpi__label">Members</span>
            <strong className="hs-kpi__value">{summary.members}</strong>
          </article>
        </div>
      ) : null}

      {creating ? (
        <article className="hs-panel hs-panel--form">
          <div className="hs-panel__head">
            <div>
              <h3>New group</h3>
              <p className="hs-panel__hint">Members only need a name and phone. No AABanker account.</p>
            </div>
          </div>
          <div className="hs-form-grid">
            <label className="hs-field hs-field--wide">
              <span>Group name</span>
              <input
                className="hs-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Adjei household"
                autoComplete="off"
              />
            </label>
            <label className="hs-field">
              <span>Contribution</span>
              <span className="hs-input-wrap">
                <span className="hs-input-wrap__prefix">GHS</span>
                <input
                  className="hs-input hs-input--money"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </span>
            </label>
            {user?.scopeType !== "branch" ? (
              <label className="hs-field">
                <span>Branch</span>
                <select
                  className="hs-input"
                  value={branchId || defaultBranch}
                  onChange={(e) => setBranchId(e.target.value)}
                  disabled={branches.length === 0}
                >
                  {branches.length === 0 ? <option value="">Loading branches…</option> : null}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="hs-field hs-field--wide">
              <span>Frequency</span>
              <div className="hs-seg" role="group" aria-label="Contribution frequency">
                {HOME_SUSU_FREQUENCIES.map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`hs-seg__btn${frequency === f ? " hs-seg__btn--on" : ""}`}
                    onClick={() => setFrequency(f)}
                  >
                    {HOME_SUSU_FREQUENCY_LABELS[f]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="hs-form-actions">
            <button type="button" className="hs-btn hs-btn--ghost" onClick={() => setCreating(false)}>
              Cancel
            </button>
            <button type="button" className="hs-btn hs-btn--primary" disabled={busy} onClick={() => void handleCreate()}>
              {busy ? "Creating…" : "Create group"}
            </button>
          </div>
        </article>
      ) : null}

      {error ? <p className="hs-banner hs-banner--error">{error}</p> : null}

      {groups.length === 0 && !loading ? (
        <article className="hs-empty">
          <div className="hs-empty__mark" aria-hidden>
            ₵
          </div>
          <h3>No groups yet</h3>
          <p>Create a group, add members by name and phone, then start the first cycle.</p>
          {canManage ? (
            <button type="button" className="hs-btn hs-btn--primary" onClick={() => setCreating(true)}>
              New group
            </button>
          ) : null}
        </article>
      ) : (
        <div className="hs-group-grid">
          {groups.map((group) => {
            const collecting = Boolean(group.activeCycleStatus);
            const ratio = group.memberCount > 0 ? group.paidThisCycle / group.memberCount : 0;
            return (
              <Link key={group.id} to={`${basePath}/${group.id}`} className="hs-group-card">
                <div className="hs-group-card__top">
                  <span className="hs-avatar">{groupInitials(group.name)}</span>
                  <span className={`hs-chip hs-chip--${group.status}`}>{statusLabel(group.status)}</span>
                </div>
                <h3>{group.name}</h3>
                <p>
                  GHS {formatAccountAmount(group.contributionAmount)} · {HOME_SUSU_FREQUENCY_LABELS[group.frequency]}
                </p>
                <div className="hs-group-card__meta">
                  <span>{group.memberCount} member{group.memberCount === 1 ? "" : "s"}</span>
                  {collecting ? (
                    <span>
                      {group.paidThisCycle}/{group.memberCount} paid
                    </span>
                  ) : (
                    <span>Pot GHS {formatAccountAmount(group.expectedPot)}</span>
                  )}
                </div>
                {collecting ? (
                  <div className="hs-progress" aria-hidden>
                    <span style={{ width: `${Math.min(100, ratio * 100)}%` }} />
                  </div>
                ) : null}
              </Link>
            );
          })}
        </div>
      )}
    </HomeSusuLayout>
  );
}
