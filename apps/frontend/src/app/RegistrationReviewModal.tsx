import { useEffect, useState } from "react";
import {
  ROUTE_ASSIGNMENT_STRATEGY_LABELS,
  type ApprovalRouteRecommendation
} from "@bms/shared";
import type { Customer } from "./api";
import { approveCustomer, getApprovalRouteRecommendation, rejectCustomer } from "./api";
import { useRoutesStore } from "./stores/routesStore";
import { CustomerDetailsView } from "../components/CustomerDetailsView";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { toUserFacingError } from "../lib/networkError";

type Props = {
  open: boolean;
  customer: Customer | null;
  agentLabel?: string;
  branchLabel?: string;
  onClose: () => void;
  onDecided: () => void;
};

export function RegistrationReviewModal({
  open,
  customer,
  agentLabel,
  branchLabel,
  onClose,
  onDecided
}: Props) {
  const { showToast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [rejectMode, setRejectMode] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [recommendation, setRecommendation] = useState<ApprovalRouteRecommendation | null>(null);
  const [loadingRec, setLoadingRec] = useState(false);
  const [selectedRouteId, setSelectedRouteId] = useState<string>("__auto__");
  const [initialDepositCashHolder, setInitialDepositCashHolder] = useState<
    "office" | "field_agent"
  >("field_agent");

  const hasSavingsInitialDeposit = Boolean(
    customer &&
      (customer.accountType === "savings" || customer.accountType === "meba_daakye") &&
      Number(customer.initialDepositAmount ?? 0) > 0
  );

  useEffect(() => {
    if (!open || !customer) {
      setRejectMode(false);
      setRejectReason("");
      setSubmitting(false);
      setRecommendation(null);
      setSelectedRouteId("__auto__");
      setInitialDepositCashHolder("field_agent");
      return;
    }
    setInitialDepositCashHolder(
      customer.createdByFieldAgentId || customer.assignedFieldAgentId ? "field_agent" : "office"
    );
    let cancelled = false;
    setLoadingRec(true);
    setSelectedRouteId("__auto__");
    void getApprovalRouteRecommendation(customer.id)
      .then((rec) => {
        if (cancelled) {
          return;
        }
        setRecommendation(rec);
        if (rec.willAutoAssign && rec.recommendedRouteId) {
          setSelectedRouteId("__auto__");
        } else {
          setSelectedRouteId("__none__");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRecommendation(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingRec(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, customer?.id]);

  async function handleApprove() {
    if (!customer) {
      return;
    }
    setSubmitting(true);
    try {
      const options: {
        routeId?: string | null;
        initialDepositCashHolder?: "office" | "field_agent";
      } = {};
      if (selectedRouteId === "__none__") {
        options.routeId = null;
      } else if (selectedRouteId !== "__auto__") {
        options.routeId = selectedRouteId;
      }
      if (hasSavingsInitialDeposit) {
        options.initialDepositCashHolder = initialDepositCashHolder;
      }
      const approved = await approveCustomer(
        customer.id,
        Object.keys(options).length > 0 ? options : undefined
      );
      void useRoutesStore.getState().refreshSilent();
      showToast(
        hasSavingsInitialDeposit
          ? `Approved — account ${approved.accountNumber} (${
              initialDepositCashHolder === "field_agent"
                ? "initial deposit added to mobilizer's expected cash at call-over"
                : "initial deposit marked received at office"
            })`
          : `Approved — account ${approved.accountNumber}`,
        "success"
      );
      onDecided();
      onClose();
    } catch (error) {
      showToast(toUserFacingError(error, "Approve failed"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRejectConfirm() {
    if (!customer) {
      return;
    }
    setSubmitting(true);
    try {
      await rejectCustomer(customer.id, rejectReason.trim() || undefined);
      showToast("Registration rejected", "success");
      onDecided();
      onClose();
    } catch (error) {
      showToast(toUserFacingError(error, "Reject failed"), "error");
    } finally {
      setSubmitting(false);
    }
  }

  if (!customer) {
    return null;
  }

  const branchRoutes = recommendation?.branchActiveRoutes ?? [];
  const candidateIds = new Set((recommendation?.candidateRoutes ?? []).map((r) => r.id));

  return (
    <Modal
      open={open}
      title="Review registration"
      subtitle="Verify identity, account details, and route assignment before approval."
      onClose={onClose}
      panelClassName="modal-panel--70 modal-panel--customer"
      footer={
        rejectMode ? (
          <>
            <button
              type="button"
              className="button secondary"
              onClick={() => setRejectMode(false)}
              disabled={submitting}
            >
              Back
            </button>
            <button
              type="button"
              className="button secondary"
              onClick={() => void handleRejectConfirm()}
              disabled={submitting}
            >
              {submitting ? "Rejecting…" : "Confirm reject"}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button secondary" onClick={onClose} disabled={submitting}>
              Close
            </button>
            <button
              type="button"
              className="button secondary"
              onClick={() => setRejectMode(true)}
              disabled={submitting}
            >
              Reject
            </button>
            <button type="button" className="button" onClick={() => void handleApprove()} disabled={submitting}>
              {submitting ? "Approving…" : "Approve"}
            </button>
          </>
        )
      }
    >
      <CustomerDetailsView
        customer={customer}
        branchLabel={branchLabel}
        agentLabel={agentLabel}
        statusLabel="Pending approval"
        showFinancials={false}
      />

      {!rejectMode && hasSavingsInitialDeposit ? (
        <section
          className="approval-route-box"
          aria-label="Initial savings deposit cash custody"
          style={{
            marginTop: "0.75rem",
            borderColor: "color-mix(in srgb, var(--warning) 45%, var(--border))",
            background: "color-mix(in srgb, var(--warning-soft) 65%, var(--bg-surface-elevated))"
          }}
        >
          <div className="approval-route-box__head">
            <div>
              <strong>
                Initial savings deposit cash custody (GHS{" "}
                {Number(customer.initialDepositAmount ?? 0).toLocaleString("en-GH", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })}
                )
              </strong>
            </div>
            <span className="route-badge route-badge--primary">Auto-credited on approval</span>
          </div>
          <p className="muted" style={{ margin: "0 0 0.5rem", fontSize: "0.84rem", lineHeight: 1.5 }}>
            Approving this registration will immediately credit{" "}
            <strong>
              GHS{" "}
              {Number(customer.initialDepositAmount ?? 0).toLocaleString("en-GH", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
              })}
            </strong>{" "}
            to the customer&apos;s {customer?.accountType === "meba_daakye" ? "Meba Daakye" : "Savings"} balance. Where is the physical cash right now?
          </p>
          <div style={{ display: "grid", gap: "0.45rem" }}>
            <label
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: "0.55rem",
                padding: "0.55rem 0.7rem",
                borderRadius: "8px",
                border:
                  initialDepositCashHolder === "field_agent"
                    ? "1.5px solid var(--warning)"
                    : "1px solid var(--border)",
                background:
                  initialDepositCashHolder === "field_agent"
                    ? "var(--warning-soft)"
                    : "var(--bg-surface)",
                cursor: "pointer"
              }}
            >
              <input
                type="radio"
                name="initialDepositCashHolder"
                value="field_agent"
                checked={initialDepositCashHolder === "field_agent"}
                onChange={() => setInitialDepositCashHolder("field_agent")}
                disabled={submitting}
                style={{ marginTop: "0.2rem" }}
              />
              <span>
                <strong>Cash still with mobilizer — expect at call-over</strong>
                <span className="muted" style={{ display: "block", fontSize: "0.8rem" }}>
                  Adds GHS{" "}
                  {Number(customer.initialDepositAmount ?? 0).toLocaleString("en-GH", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                  })}{" "}
                  to the mobilizer&apos;s Expected Cash Handover on Call-Over today. Do not re-enter this
                  deposit in the mobilizer&apos;s daily batch.
                </span>
              </span>
            </label>
            <label
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: "0.55rem",
                padding: "0.55rem 0.7rem",
                borderRadius: "8px",
                border:
                  initialDepositCashHolder === "office"
                    ? "1.5px solid var(--success)"
                    : "1px solid var(--border)",
                background:
                  initialDepositCashHolder === "office"
                    ? "var(--success-soft)"
                    : "var(--bg-surface)",
                cursor: "pointer"
              }}
            >
              <input
                type="radio"
                name="initialDepositCashHolder"
                value="office"
                checked={initialDepositCashHolder === "office"}
                onChange={() => setInitialDepositCashHolder("office")}
                disabled={submitting}
                style={{ marginTop: "0.2rem" }}
              />
              <span>
                <strong>Cash received at office now</strong>
                <span className="muted" style={{ display: "block", fontSize: "0.8rem" }}>
                  Customer or mobilizer already handed the cash to the office/teller. Excluded from
                  the mobilizer&apos;s call-over handover total.
                </span>
              </span>
            </label>
          </div>
        </section>
      ) : null}

      {!rejectMode ? (
        <section className="approval-route-box" aria-label="Route assignment on approval">
          <div className="approval-route-box__head">
            <div>
              <strong>Route assignment on approval</strong>
              {recommendation ? (
                <span className="route-badge route-badge--primary">
                  {ROUTE_ASSIGNMENT_STRATEGY_LABELS[recommendation.strategy]} mode
                </span>
              ) : null}
            </div>
            {customer.location ? (
              <span className="route-location-tag">{customer.location}</span>
            ) : null}
          </div>

          {loadingRec ? (
            <p className="muted" style={{ margin: 0, fontSize: "0.84rem" }}>
              Checking branch routes…
            </p>
          ) : recommendation ? (
            <>
              <p className="muted" style={{ margin: 0, fontSize: "0.84rem", lineHeight: 1.5 }}>
                {recommendation.reason}
              </p>

              {branchRoutes.length > 0 ? (
                <label className="route-field" style={{ marginTop: "0.35rem" }}>
                  <span className="route-field__label">Operational route</span>
                  <select
                    className="route-select"
                    value={selectedRouteId}
                    disabled={submitting}
                    onChange={(e) => setSelectedRouteId(e.target.value)}
                  >
                    {recommendation.willAutoAssign && recommendation.recommendedRouteId ? (
                      <option value="__auto__">
                        Auto-assign: {recommendation.recommendedRouteName}
                        {recommendation.recommendedFieldAgentName
                          ? ` (${recommendation.recommendedFieldAgentName})`
                          : ""}
                      </option>
                    ) : null}
                    <option value="__none__">Leave unassigned (no route)</option>
                    {recommendation.candidateRoutes.length > 0 ? (
                      <optgroup label="Recommended / matching routes">
                        {recommendation.candidateRoutes.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name} · {r.area}
                            {r.assignedFieldAgentName ? ` (${r.assignedFieldAgentName})` : ""}
                          </option>
                        ))}
                      </optgroup>
                    ) : null}
                    {branchRoutes.some((r) => !candidateIds.has(r.id)) ? (
                      <optgroup label="Other active branch routes">
                        {branchRoutes
                          .filter((r) => !candidateIds.has(r.id))
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name} · {r.area}
                              {r.assignedFieldAgentName ? ` (${r.assignedFieldAgentName})` : ""}
                            </option>
                          ))}
                      </optgroup>
                    ) : null}
                  </select>
                </label>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      {rejectMode ? (
        <div className="reject-box" style={{ marginTop: "1rem" }}>
          <label className="field">
            <span>Rejection reason (optional)</span>
            <textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain what needs correction so the agent can resubmit…"
            />
          </label>
        </div>
      ) : null}
    </Modal>
  );
}
