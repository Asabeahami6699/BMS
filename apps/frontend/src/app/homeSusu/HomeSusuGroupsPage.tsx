import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  HOME_SUSU_FREQUENCIES,
  HOME_SUSU_FREQUENCY_LABELS,
  formatAccountAmount,
  hasAnyPermission,
  type HomeSusuFrequency
} from "@bms/shared";
import { useAuth } from "../../auth/AuthContext";
import { createHomeSusuGroup } from "../api";
import { useBranchesStore } from "../stores/branchesStore";
import { useHomeSusuStore } from "../stores/homeSusuStore";
import { useHomeSusuLiveSync } from "../hooks/useHomeSusuLiveSync";
import { useToast } from "../../components/Toast";
import { toUserFacingError } from "../../lib/networkError";

type Props = {
  basePath?: string;
};

export function HomeSusuGroupsPage({ basePath = "/app/home-susu" }: Props) {
  useHomeSusuLiveSync();
  const { user } = useAuth();
  const { showToast } = useToast();
  const groups = useHomeSusuStore((s) => s.groups);
  const summary = useHomeSusuStore((s) => s.summary);
  const loading = useHomeSusuStore((s) => s.loading);
  const error = useHomeSusuStore((s) => s.error);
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
    if (user?.branchId) return user.branchId;
    return branches[0]?.id ?? "";
  }, [user?.branchId, branches]);

  async function handleCreate() {
    const contributionAmount = Number(amount);
    if (!name.trim() || !(contributionAmount > 0)) {
      showToast("Enter a group name and contribution amount", "error");
      return;
    }
    setBusy(true);
    try {
      const group = await createHomeSusuGroup({
        name: name.trim(),
        branchId: branchId || defaultBranch,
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
    <div className="home-susu-page">
      <header className="home-susu-hero">
        <div>
          <p className="muted">Rotating household groups</p>
          <h2>Home Susu</h2>
        </div>
        <div className="home-susu-hero__actions">
          <button type="button" className="button secondary" disabled={loading} onClick={() => void refresh()}>
            {loading ? "…" : "↻"}
          </button>
          {canManage ? (
            <button type="button" className="button primary" onClick={() => setCreating((v) => !v)}>
              {creating ? "Close" : "New group"}
            </button>
          ) : null}
        </div>
      </header>

      {summary ? (
        <div className="home-susu-kpis">
          <article className="card">
            <p className="muted">Groups</p>
            <strong>{summary.groups}</strong>
          </article>
          <article className="card">
            <p className="muted">Active</p>
            <strong>{summary.activeGroups}</strong>
          </article>
          <article className="card">
            <p className="muted">Collecting now</p>
            <strong>{summary.collectingCycles}</strong>
          </article>
          <article className="card">
            <p className="muted">Members</p>
            <strong>{summary.members}</strong>
          </article>
        </div>
      ) : null}

      {creating ? (
        <article className="card home-susu-form">
          <h3>Create group</h3>
          <label>
            Group name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Adjei household" />
          </label>
          <label>
            Contribution (GHS)
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <label>
            Frequency
            <select value={frequency} onChange={(e) => setFrequency(e.target.value as HomeSusuFrequency)}>
              {HOME_SUSU_FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {HOME_SUSU_FREQUENCY_LABELS[f]}
                </option>
              ))}
            </select>
          </label>
          {user?.scopeType === "head_office" && branches.length > 0 ? (
            <label>
              Branch
              <select value={branchId || defaultBranch} onChange={(e) => setBranchId(e.target.value)}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <p className="muted">
            Members do not need an AABanker account. This register does not post to tills or passbooks.
          </p>
          <button type="button" className="button primary home-susu-btn" disabled={busy} onClick={() => void handleCreate()}>
            {busy ? "Saving…" : "Create group"}
          </button>
        </article>
      ) : null}

      {error ? <p className="muted">{error}</p> : null}

      <div className="home-susu-list">
        {groups.length === 0 && !loading ? (
          <article className="card">
            <p>No Home Susu groups yet. Create a group, add members by name and phone, then start the first cycle.</p>
          </article>
        ) : null}
        {groups.map((group) => (
          <Link key={group.id} to={`${basePath}/${group.id}`} className="card home-susu-row">
            <div>
              <strong>{group.name}</strong>
              <p className="muted">
                GHS {formatAccountAmount(group.contributionAmount)} · {HOME_SUSU_FREQUENCY_LABELS[group.frequency]} ·{" "}
                {group.memberCount} members
              </p>
            </div>
            <span className="status-pill">{group.status.replace("_", " ")}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}
