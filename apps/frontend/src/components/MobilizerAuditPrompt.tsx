import { FormEvent, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { MobilizerAuditItem } from "@bms/shared";
import { useMobilizerAuditStore } from "../app/stores/mobilizerAuditStore";
import { Modal } from "./Modal";
import { useToast } from "./Toast";
import { toUserFacingError } from "../lib/networkError";

type Props = {
  enabled: boolean;
  branchId?: string;
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function statusBadgeLabel(item: MobilizerAuditItem): string {
  if (item.status === "overdue") {
    if (item.lastAuditDate == null) return "Never audited";
    return `Overdue (${item.daysSinceLastAudit ?? 0}d ago)`;
  }
  if (item.status === "due_soon") {
    return `Due in ${item.daysUntilNextAudit ?? 0}d`;
  }
  return `Audited ${item.lastAuditDate}`;
}

export function MobilizerAuditPrompt({ enabled, branchId }: Props) {
  const { showToast } = useToast();
  const summary = useMobilizerAuditStore((s) => s.summary);
  const saving = useMobilizerAuditStore((s) => s.saving);
  const hydrate = useMobilizerAuditStore((s) => s.hydrate);
  const startLiveSync = useMobilizerAuditStore((s) => s.startLiveSync);
  const stopLiveSync = useMobilizerAuditStore((s) => s.stopLiveSync);
  const recordAudit = useMobilizerAuditStore((s) => s.recordAudit);

  const [auditTarget, setAuditTarget] = useState<MobilizerAuditItem | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);

  const [auditDate, setAuditDate] = useState(todayIso);
  const [customersVerified, setCustomersVerified] = useState("10");
  const [passbooksChecked, setPassbooksChecked] = useState("10");
  const [discrepancyFound, setDiscrepancyFound] = useState(false);
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (!enabled) {
      return;
    }
    hydrate({ branchId: branchId ?? "" });
    startLiveSync();
    return () => {
      stopLiveSync();
    };
  }, [enabled, branchId, hydrate, startLiveSync, stopLiveSync]);

  const priorityMobilizers = useMemo(() => {
    if (!summary) return [];
    return summary.mobilizers.filter((m) => m.status !== "up_to_date");
  }, [summary]);

  if (!enabled || !summary || summary.totalMobilizers === 0) {
    return null;
  }

  function openLogModal(item: MobilizerAuditItem) {
    setAuditTarget(item);
    setAuditDate(todayIso());
    setCustomersVerified("10");
    setPassbooksChecked("10");
    setDiscrepancyFound(false);
    setNotes("");
  }

  async function handleSaveAudit(event: FormEvent) {
    event.preventDefault();
    if (!auditTarget) return;

    const custCount = Math.max(0, Math.floor(Number(customersVerified) || 0));
    const bookCount = Math.max(0, Math.floor(Number(passbooksChecked) || 0));

    try {
      await recordAudit({
        agentUserId: auditTarget.agentUserId,
        auditDate,
        customersVerified: custCount,
        passbooksChecked: bookCount,
        discrepancyFound,
        notes: notes.trim() || undefined
      });
      showToast(
        discrepancyFound
          ? `Field audit logged for ${auditTarget.agentName} — discrepancy flagged for review`
          : `Field audit logged for ${auditTarget.agentName}`,
        discrepancyFound ? "info" : "success"
      );
      setAuditTarget(null);
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to log mobilizer field audit"), "error");
    }
  }

  const cadenceLabel = summary.cadence === "monthly" ? "Monthly (30d)" : "Weekly (7d)";
  const hasOverdue = summary.overdueCount > 0;
  const hasDueSoon = summary.dueSoonCount > 0;
  const tone = hasOverdue ? "danger" : hasDueSoon ? "warn" : "ok";

  return (
    <>
      <section
        className={`mobilizer-audit-prompt mobilizer-audit-prompt--${tone}`}
        role={hasOverdue ? "alert" : "status"}
        aria-label="Mobilizer field audit reminder"
      >
        <div className="mobilizer-audit-prompt__head">
          <div className="mobilizer-audit-prompt__copy">
            <div className="mobilizer-audit-prompt__eyebrow-row">
              <span className={`mobilizer-audit-pill mobilizer-audit-pill--${tone}`}>
                {hasOverdue
                  ? "Field audit overdue"
                  : hasDueSoon
                    ? "Field audit due soon"
                    : "Field audits up to date"}
              </span>
              <span className="mobilizer-audit-cadence">{cadenceLabel} schedule</span>
            </div>
            <h3 className="mobilizer-audit-prompt__title">
              {hasOverdue
                ? `Go for joint field audit — ${summary.overdueCount} of ${summary.totalMobilizers} mobilizer${summary.totalMobilizers === 1 ? "" : "s"} overdue`
                : hasDueSoon
                  ? `${summary.dueSoonCount} mobilizer${summary.dueSoonCount === 1 ? "" : "s"} due soon for joint field audit`
                  : `All ${summary.totalMobilizers} mobilizer${summary.totalMobilizers === 1 ? "" : "s"} audited within this ${summary.cadence === "monthly" ? "month" : "week"}`}
            </h3>
            <p className="muted mobilizer-audit-prompt__sub">
              {hasOverdue || hasDueSoon
                ? "Accompany each due mobilizer on their route to verify customer passbooks and balances so nobody gets skipped or escapes audit."
                : "Every active mobilizer has a logged field audit for the current period. You can still run spot-checks anytime."}
            </p>
          </div>
          <div className="mobilizer-audit-prompt__head-actions">
            <Link
              to="/app/susu/field-audit"
              className="button primary button--sm"
            >
              Open audit workspace →
            </Link>
            <button
              type="button"
              className="button secondary button--sm"
              onClick={() => setRosterOpen(true)}
            >
              View all ({summary.totalMobilizers}) &amp; log
            </button>
          </div>
        </div>

        {priorityMobilizers.length > 0 ? (
          <ul className="mobilizer-audit-prompt__list">
            {priorityMobilizers.slice(0, 5).map((item) => (
              <li key={item.agentUserId} className="mobilizer-audit-prompt__item">
                <div className="mobilizer-audit-prompt__item-info">
                  <strong>{item.agentName}</strong>
                  <span className="muted">
                    {item.branchName ? `${item.branchName} · ` : ""}
                    {item.lastAuditDate
                      ? `Last audited ${item.lastAuditDate}${item.lastAuditedByName ? ` by ${item.lastAuditedByName}` : ""}`
                      : "No joint field audit recorded yet"}
                  </span>
                </div>
                <div className="mobilizer-audit-prompt__item-actions">
                  <span
                    className={`mobilizer-audit-status mobilizer-audit-status--${item.status}`}
                  >
                    {statusBadgeLabel(item)}
                  </span>
                  <Link
                    to={`/app/susu/field-audit?agent=${encodeURIComponent(item.agentUserId)}`}
                    className="button primary button--sm"
                  >
                    Start audit
                  </Link>
                  <button
                    type="button"
                    className="button secondary button--sm"
                    disabled={saving}
                    onClick={() => openLogModal(item)}
                  >
                    Quick log
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        {priorityMobilizers.length > 5 ? (
          <p className="muted mobilizer-audit-prompt__more">
            +{priorityMobilizers.length - 5} more mobilizer
            {priorityMobilizers.length - 5 === 1 ? "" : "s"} waiting —{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => setRosterOpen(true)}
            >
              open full audit checklist
            </button>
            .
          </p>
        ) : null}
      </section>

      <Modal
        open={auditTarget !== null}
        title={auditTarget ? `Log joint field audit · ${auditTarget.agentName}` : "Log field audit"}
        subtitle="Record customers visited and passbooks verified on route with this mobilizer."
        onClose={() => !saving && setAuditTarget(null)}
      >
        <form className="stack-form" onSubmit={(e) => void handleSaveAudit(e)}>
          <label className="field">
            <span>Audit date</span>
            <input
              type="date"
              required
              value={auditDate}
              max={todayIso()}
              onChange={(e) => setAuditDate(e.target.value)}
            />
          </label>
          <div className="form-grid">
            <label className="field">
              <span>Customers visited / verified</span>
              <input
                type="number"
                min={0}
                max={5000}
                required
                value={customersVerified}
                onChange={(e) => setCustomersVerified(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Passbooks checked</span>
              <input
                type="number"
                min={0}
                max={5000}
                required
                value={passbooksChecked}
                onChange={(e) => setPassbooksChecked(e.target.value)}
              />
            </label>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={discrepancyFound}
              onChange={(e) => setDiscrepancyFound(e.target.checked)}
            />
            <span>
              <strong>Discrepancy / missing collection found</strong> (alerts Admin &amp; Auditor)
            </span>
          </label>
          <label className="field">
            <span>Field observations / notes</span>
            <textarea
              rows={3}
              maxLength={2000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Areas visited, customer feedback, or passbook variance details…"
            />
          </label>
          <div className="form-actions">
            <button
              type="button"
              className="button secondary"
              disabled={saving}
              onClick={() => setAuditTarget(null)}
            >
              Cancel
            </button>
            <button type="submit" className="button primary" disabled={saving}>
              {saving ? "Saving…" : "Save field audit"}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={rosterOpen}
        title={`Mobilizer field audit tracker · ${cadenceLabel}`}
        subtitle={`${summary.overdueCount} overdue · ${summary.dueSoonCount} due soon · ${summary.upToDateCount} up to date`}
        panelClassName="modal-panel--wide"
        onClose={() => setRosterOpen(false)}
        footer={
          <button type="button" className="button secondary" onClick={() => setRosterOpen(false)}>
            Close
          </button>
        }
      >
        <div className="mobilizer-audit-roster">
          <h4>All active mobilizers</h4>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Mobilizer</th>
                  <th>Branch</th>
                  <th>Last audit</th>
                  <th>Next due</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {summary.mobilizers.map((item) => (
                  <tr key={item.agentUserId}>
                    <td>
                      <strong>{item.agentName}</strong>
                    </td>
                    <td>{item.branchName ?? "—"}</td>
                    <td>{item.lastAuditDate ?? "Never"}</td>
                    <td>{item.nextDueDate}</td>
                    <td>
                      <span
                        className={`mobilizer-audit-status mobilizer-audit-status--${item.status}`}
                      >
                        {statusBadgeLabel(item)}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                        <Link
                          to={`/app/susu/field-audit?agent=${encodeURIComponent(item.agentUserId)}`}
                          className="button primary button--sm"
                          onClick={() => setRosterOpen(false)}
                        >
                          Audit workspace
                        </Link>
                        <button
                          type="button"
                          className="button secondary button--sm"
                          disabled={saving}
                          onClick={() => {
                            setRosterOpen(false);
                            openLogModal(item);
                          }}
                        >
                          Quick log
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {summary.recentAudits.length > 0 ? (
            <>
              <h4 style={{ marginTop: "1rem" }}>Recent field audits</h4>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Mobilizer</th>
                      <th>Coordinator</th>
                      <th>Verified</th>
                      <th>Finding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.recentAudits.slice(0, 15).map((rec) => (
                      <tr key={rec.id}>
                        <td>{rec.auditDate}</td>
                        <td>{rec.agentName}</td>
                        <td>{rec.coordinatorName}</td>
                        <td>
                          {rec.customersVerified} cust · {rec.passbooksChecked} books
                        </td>
                        <td>
                          {rec.discrepancyFound ? (
                            <span className="mobilizer-audit-status mobilizer-audit-status--overdue">
                              Discrepancy
                            </span>
                          ) : (
                            <span className="mobilizer-audit-status mobilizer-audit-status--up_to_date">
                              Clear
                            </span>
                          )}
                          {rec.notes ? <div className="muted">{rec.notes}</div> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
