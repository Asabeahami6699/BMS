import { useState } from "react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { submitCollectionBatchForApproval } from "../../app/api";
import { useToast } from "../../components/Toast";
import { toUserFacingError } from "../../lib/networkError";
import { AgentCashVariancePanel } from "../components/AgentCashVariancePanel";
import { OfflineSyncInspector } from "../components/OfflineSyncInspector";
import { hasTenantModule, isHomeSusuOnlyTenant } from "@bms/shared";
import { useAuth } from "../../auth/AuthContext";
import { useFieldAgentCapabilities } from "../hooks/useFieldAgentCapabilities";
import { useAgentCollectionStore } from "../stores/agentCollectionStore";
import { useAgentCustomerStore, selectCustomerStats } from "../stores/agentCustomerStore";
import { useAgentWithdrawalActivityStore } from "../stores/agentWithdrawalActivityStore";

export function AgentHomePage() {
  const { showToast } = useToast();
  const { user } = useAuth();
  const { canRegisterCustomers, canRequestWithdrawals } = useFieldAgentCapabilities();
  const showHomeSusu = hasTenantModule(user?.subscribedModules, "home_susu");
  const homeSusuOnly = isHomeSusuOnlyTenant(user?.subscribedModules);
  const online = typeof navigator === "undefined" ? true : navigator.onLine;
  const stats = useAgentCustomerStore(useShallow(selectCustomerStats));
  const hydrated = useAgentCustomerStore((s) => s.hydrated);
  const priorUnsubmittedBatches = useAgentCollectionStore((s) => s.priorUnsubmittedBatches);
  const batchSequence = useAgentCollectionStore((s) => s.batchSequence);
  const batchStatus = useAgentCollectionStore((s) => s.batchStatus);
  const unlockReason = useAgentCollectionStore((s) => s.unlockReason);
  const refreshToday = useAgentCollectionStore((s) => s.refreshToday);
  const hasWithdrawalActivity = useAgentWithdrawalActivityStore((s) => s.items.length > 0);
  const [submittingDate, setSubmittingDate] = useState<string | null>(null);

  async function handleSubmitPriorBatch(businessDate: string) {
    setSubmittingDate(businessDate);
    try {
      await submitCollectionBatchForApproval({
        businessDate,
        reportDate: businessDate,
        lines: [],
        agentNotes: `Late submission for ${businessDate} collection batch`
      });
      showToast(`Submitted ${businessDate} batch for coordinator approval`, "success");
      await refreshToday();
    } catch (error) {
      showToast(toUserFacingError(error, "Could not submit prior batch"), "error");
    } finally {
      setSubmittingDate(null);
    }
  }

  return (
    <div className="agent-page">
      <OfflineSyncInspector />
      {!homeSusuOnly && batchSequence >= 2 && (batchStatus === "draft" || batchStatus === "rejected") ? (
        <article className="card agent-card agent-extra-batch-banner" role="status">
          <div className="agent-extra-batch-banner__head">
            <span className="status-pill status-pill--pending">Batch #{batchSequence} unlocked</span>
          </div>
          <p className="muted">
            Your coordinator allowed an extra collection batch (Batch #{batchSequence}) for today. You can record
            remaining collections and call over Batch #{batchSequence} separately.
          </p>
          {unlockReason ? <p className="muted">Reason: {unlockReason}</p> : null}
        </article>
      ) : null}
      {!homeSusuOnly && priorUnsubmittedBatches.length > 0 ? (
        <article className="card agent-card eod-guard-banner" role="alert">
          <div className="eod-guard-banner__body">
            <strong>Unsubmitted prior collections</strong>
            <p className="muted">
              You have collection batch(es) from earlier day(s) not yet sent to the coordinator.
              Submit them so customer accounts are credited.
            </p>
            <div className="eod-guard-list">
              {priorUnsubmittedBatches.map((b) => (
                <div key={b.id} className="eod-guard-list__row">
                  <span>
                    <strong>{b.businessDate}</strong> · GHS{" "}
                    {b.totalAmount.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2
                    })}{" "}
                    ({b.lineCount} line{b.lineCount === 1 ? "" : "s"})
                  </span>
                  <button
                    type="button"
                    className="button"
                    disabled={!online || submittingDate !== null}
                    onClick={() => void handleSubmitPriorBatch(b.businessDate)}
                  >
                    {submittingDate === b.businessDate
                      ? "Submitting…"
                      : `Submit ${b.businessDate}`}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </article>
      ) : null}

      <article className="card agent-card">
        <h2>{homeSusuOnly ? "Home Susu" : "Field agent"}</h2>
        <p className="muted">
          {homeSusuOnly
            ? "Open a group, collect from members, and pay out the pot."
            : "Collect contributions, manage customers, and call over your day."}
        </p>
        <div className="agent-status-row">
          <span className={`status-pill status-pill--${online ? "active" : "inactive"}`}>
            {online ? "Online" : "Offline"}
          </span>
        </div>
        {homeSusuOnly || !hydrated ? null : (
          <p className="muted agent-home-stats">
            <strong>{stats.active || "—"}</strong> ready to collect · <strong>{stats.pending || "—"}</strong>{" "}
            awaiting approval
            {stats.rejected > 0 ? (
              <>
                {" "}
                · <strong>{stats.rejected}</strong> needs fix
              </>
            ) : null}
          </p>
        )}
      </article>

      {!homeSusuOnly && stats.rejected > 0 ? (
        <article className="card agent-card agent-extra-batch-banner" role="alert">
          <div className="agent-extra-batch-banner__head">
            <span className="status-pill status-pill--inactive">
              {stats.rejected} registration{stats.rejected === 1 ? "" : "s"} returned for correction
            </span>
          </div>
          <p className="muted">
            Your coordinator returned {stats.rejected === 1 ? "an account" : `${stats.rejected} accounts`} so you can
            fix the details and resubmit, or delete it and start fresh.
          </p>
          <Link to="/app/agent/customers" className="button btn-sm">
            Review &amp; fix now
          </Link>
        </article>
      ) : null}

      {homeSusuOnly ? null : <AgentCashVariancePanel />}

      <div className="agent-action-grid">
        {homeSusuOnly ? (
          <Link to="/app/agent/home-susu" className="agent-action-card agent-action-card--primary">
            <strong>Groups</strong>
            <p className="muted">Run rotating household groups and mark contributions</p>
          </Link>
        ) : (
          <>
        <Link to="/app/agent/customers" className="agent-action-card agent-action-card--primary">
          <strong>Customers</strong>
          <p className="muted">
            {canRegisterCustomers
              ? "Browse, collect, and create new accounts"
              : "Browse and collect from your customers"}
          </p>
        </Link>
        {showHomeSusu ? (
          <Link to="/app/agent/home-susu" className="agent-action-card agent-action-card--primary">
            <strong>Home Susu</strong>
            <p className="muted">Run rotating household groups and mark contributions</p>
          </Link>
        ) : null}
        <Link to="/app/agent/collect" className="agent-action-card">
          <strong>Daily collection</strong>
          <p className="muted">Record collections and sync when online</p>
        </Link>
        <Link to="/app/agent/callover" className="agent-action-card">
          <strong>Call over</strong>
          <p className="muted">Check cash vs system — report only differences</p>
        </Link>
        <Link to="/app/agent/alerts" className="agent-action-card">
          <strong>Alerts</strong>
          <p className="muted">Approval and rejection updates</p>
        </Link>
        {canRequestWithdrawals || hasWithdrawalActivity ? (
          <Link to="/app/agent/withdrawals" className="agent-action-card">
            <strong>Withdrawals</strong>
            <p className="muted">Requested, approved, and cash from office</p>
          </Link>
        ) : null}
          </>
        )}
      </div>
    </div>
  );
}
