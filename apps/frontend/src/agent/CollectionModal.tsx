import { formatAccountAmount, formatSusuPaymentBoxHint } from "@bms/shared";
import { FormEvent, useEffect, useRef, useState } from "react";
import type { Customer } from "../app/api";
import { useAuth } from "../auth/AuthContext";
import { Modal } from "../components/Modal";
import { useToast } from "../components/Toast";
import { submitCollectionOnlineOrQueue } from "./agentSync";
import { useAgentCollectionStore } from "./stores/agentCollectionStore";
import { toUserFacingError } from "../lib/networkError";

type Props = {
  open: boolean;
  customer: Customer | null;
  topUp?: boolean;
  priorAmount?: number;
  onClose: () => void;
  onSaved: (customer: Customer | null, amount: number, mode?: "online" | "offline") => void;
};

export function CollectionModal({ open, customer, topUp, priorAmount = 0, onClose, onSaved }: Props) {
  const { showToast } = useToast();
  const { user } = useAuth();
  const postedCustomerTotalsToday = useAgentCollectionStore((s) => s.postedCustomerTotalsToday);
  const sameDayCreditsByCustomer = useAgentCollectionStore((s) => s.sameDayCreditsByCustomer);
  const simplifiedKycRoomByCustomer = useAgentCollectionStore((s) => s.simplifiedKycRoomByCustomer);
  const [amountText, setAmountText] = useState("");
  const [notes, setNotes] = useState("");
  const [confirmSecondPayment, setConfirmSecondPayment] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);

  const alreadyPostedTodayAmount = customer ? (postedCustomerTotalsToday[customer.id] ?? 0) : 0;
  const sameDayCreditSummary = customer ? sameDayCreditsByCustomer[customer.id] : undefined;
  const directCreditEntries = (sameDayCreditSummary?.entries ?? []).filter(
    (entry) => entry.source !== "cross_account"
  );
  const directCreditTotal =
    Math.round(directCreditEntries.reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100;
  const directAlreadyCreditedTotal = Math.max(alreadyPostedTodayAmount, directCreditTotal);

  const parsedEnteredAmount = Number(amountText);
  const matchingCrossEntries =
    Number.isFinite(parsedEnteredAmount) && parsedEnteredAmount > 0
      ? (sameDayCreditSummary?.entries ?? []).filter(
          (entry) =>
            entry.source === "cross_account" &&
            Math.abs(entry.amount - parsedEnteredAmount) < 0.005
        )
      : [];

  const hasDirectSameDayCredit = directAlreadyCreditedTotal > 0;
  const hasMatchingCrossCredit = !hasDirectSameDayCredit && matchingCrossEntries.length > 0;
  const needsDuplicateConfirm = hasDirectSameDayCredit || hasMatchingCrossCredit;

  useEffect(() => {
    if (!open) {
      return;
    }
    setAmountText("");
    setNotes("");
    setConfirmSecondPayment(false);
  }, [open, customer?.id]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!customer) {
      return;
    }
    if (customer.status !== "active") {
      showToast("This customer is not active yet. Wait for coordinator approval.", "error");
      return;
    }
    const collectionState = useAgentCollectionStore.getState();
    if (!collectionState.canRecordCollections()) {
      showToast(
        collectionState.batchStatus === "posted"
          ? "Today's batch is already posted. Ask your coordinator to allow an extra batch if you need to collect more today."
          : "Collections are locked until the coordinator posts or rejects today's batch.",
        "error"
      );
      return;
    }
    const parsed = Number(amountText);
    const amount =
      amountText.trim() === "" || Number.isNaN(parsed) || parsed <= 0
        ? customer.dailyContributionAmount
        : parsed;
    const transactionBranchId = user?.branchId ?? customer.homeBranchId;
    if (!transactionBranchId) {
      showToast("No branch assigned to your account. Contact your administrator.", "error");
      return;
    }
    if (submitLock.current) {
      return;
    }
    submitLock.current = true;
    setSubmitting(true);
    try {
      const result = await submitCollectionOnlineOrQueue({
        customerId: customer.id,
        amount,
        transactionBranchId,
        notes:
          notes.trim() ||
          (topUp ? "Additional contribution same day" : undefined)
      });
      if (result.mode === "offline") {
        showToast("Collection saved offline. Will sync when online.", "info");
      } else {
        showToast(
          topUp ? "Additional amount saved to today's batch" : "Collection saved — pending approval after call-over",
          "success"
        );
      }
      onSaved(customer, amount, result.mode);
      onClose();
    } catch (error) {
      showToast(toUserFacingError(error, "Failed to record collection"), "error");
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }

  const suggested = customer?.dailyContributionAmount ?? 0;
  const kycRoom = customer ? simplifiedKycRoomByCustomer[customer.id] : undefined;
  const effectiveEnteredAmount =
    Number.isFinite(parsedEnteredAmount) && parsedEnteredAmount > 0 ? parsedEnteredAmount : suggested;
  const exceedsKycRoom =
    Boolean(kycRoom) && (kycRoom!.remaining <= 0 || effectiveEnteredAmount > kycRoom!.remaining);
  const dailyPlan = customer?.dailyContributionAmount ?? 0;
  const showBoxHint =
    dailyPlan > 0 && (!customer?.accountType || customer.accountType === "susu");
  const paymentBoxHint = showBoxHint
    ? formatSusuPaymentBoxHint(effectiveEnteredAmount, dailyPlan)
    : null;
  const todayTotalHint =
    showBoxHint && topUp && priorAmount > 0
      ? formatSusuPaymentBoxHint(priorAmount + effectiveEnteredAmount, dailyPlan)
      : null;

  return (
    <Modal
      open={open}
      title={topUp ? "Top up" : "Daily collection"}
      subtitle={
        customer
          ? topUp
            ? `${customer.fullName} — already GHS ${formatAccountAmount(priorAmount)} today`
            : `${customer.fullName}${customer.accountNumber ? ` · ${customer.accountNumber}` : ""}`
          : undefined
      }
      onClose={onClose}
      footer={
        <>
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form="agent-collection-form"
            className="button"
            disabled={submitting || !customer || (needsDuplicateConfirm && !confirmSecondPayment)}
          >
            {submitting ? "Saving…" : topUp ? "Add amount" : "Record collection"}
          </button>
        </>
      }
    >
      <form id="agent-collection-form" className="stack-form agent-form" onSubmit={handleSubmit}>
        {hasDirectSameDayCredit ? (
          <div className="callover-danger-form" role="alert">
            <p className="callover-danger-form__note" style={{ margin: "0 0 0.5rem" }}>
              <strong>
                Already credited GHS {formatAccountAmount(directAlreadyCreditedTotal)} today
              </strong>{" "}
              for {customer?.fullName}.{" "}
              {directCreditEntries.length > 0 ? (
                <>
                  Existing deposit{directCreditEntries.length === 1 ? "" : "s"} today:{" "}
                  {directCreditEntries
                    .map((entry) => {
                      const kind =
                        entry.source === "initial_deposit"
                          ? "Savings initial deposit (already credited on approval)"
                          : entry.source === "counter_deposit"
                            ? "Office / counter deposit"
                            : "Earlier posted batch";
                      return `GHS ${formatAccountAmount(entry.amount)} — ${kind}`;
                    })
                    .join("; ")}
                  .
                </>
              ) : (
                "Recorded in an earlier posted batch today."
              )}{" "}
              <strong>Do NOT re-enter an initial deposit or earlier payment</strong> — only proceed
              if the customer handed you brand-new physical cash.
            </p>
            <label className="callover-batch-card__diff-confirm">
              <input
                type="checkbox"
                checked={confirmSecondPayment}
                onChange={(e) => setConfirmSecondPayment(e.target.checked)}
              />
              <span>Confirm this is a separate new physical payment from the customer</span>
            </label>
          </div>
        ) : hasMatchingCrossCredit ? (
          <div className="callover-danger-form" role="alert">
            <p className="callover-danger-form__note" style={{ margin: "0 0 0.5rem" }}>
              <strong>Same-amount deposit already credited on a linked account today:</strong>{" "}
              {matchingCrossEntries
                .map(
                  (entry) =>
                    `GHS ${formatAccountAmount(entry.amount)} on ${entry.customerName || "another account"}${entry.accountNumber ? ` (${entry.accountNumber})` : ""}`
                )
                .join("; ")}
              {" "}sharing this customer&apos;s phone number. Only proceed if{" "}
              <strong>{customer?.fullName}</strong> handed you separate physical cash for this
              account.
            </p>
            <label className="callover-batch-card__diff-confirm">
              <input
                type="checkbox"
                checked={confirmSecondPayment}
                onChange={(e) => setConfirmSecondPayment(e.target.checked)}
              />
              <span>Confirm this is a separate physical payment for {customer?.fullName}</span>
            </label>
          </div>
        ) : null}
        {kycRoom ? (
          <div
            role="alert"
            style={{
              padding: "0.55rem 0.7rem",
              borderRadius: "8px",
              fontSize: "0.82rem",
              lineHeight: 1.4,
              background: exceedsKycRoom
                ? "color-mix(in srgb, var(--danger) 10%, transparent)"
                : "var(--warning-soft)",
              border: exceedsKycRoom
                ? "1px solid color-mix(in srgb, var(--danger) 40%, transparent)"
                : "1px solid color-mix(in srgb, var(--warning) 40%, transparent)",
              color: exceedsKycRoom ? "var(--danger)" : "var(--warning)"
            }}
          >
            <strong>
              {kycRoom.remaining <= 0
                ? "Tier 1 Simplified KYC cap reached"
                : exceedsKycRoom
                  ? "Amount exceeds Tier 1 KYC remaining cap"
                  : `Tier 1 Simplified KYC cap (${kycRoom.pctUsed}% used)`}
            </strong>
            <div style={{ marginTop: "0.18rem" }}>
              Balance + pending: GHS {formatAccountAmount(kycRoom.currentBalance)} / GHS{" "}
              {formatAccountAmount(kycRoom.cap)} ·{" "}
              <strong>GHS {formatAccountAmount(kycRoom.remaining)} left</strong>.{" "}
              {exceedsKycRoom
                ? "Collect the customer's Ghana Card so the coordinator can upgrade to Standard KYC before exceeding the cap."
                : "Remind the customer to bring their Ghana Card soon to lift the cap."}
            </div>
          </div>
        ) : null}
        {topUp ? (
          <p className="muted agent-amount-hint">
            Customer changed their mind or paid more? Enter the extra amount — it adds to today&apos;s
            total (not a duplicate error).
          </p>
        ) : null}
        <label className="field">
          <span>{topUp ? "Additional amount (GHS)" : "Amount (GHS)"}</span>
          <input
            type="number"
            min={0.01}
            step={0.01}
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            placeholder={suggested > 0 ? String(suggested) : "0"}
            required={amountText.trim() !== ""}
          />
          {!topUp && suggested > 0 ? (
            <p className="muted agent-amount-hint">Leave empty to use default GHS {formatAccountAmount(suggested)}</p>
          ) : null}
          {paymentBoxHint ? (
            <p className="susu-box-hint" role="status">
              {paymentBoxHint} Any leftover already on the card fills first.
            </p>
          ) : null}
          {todayTotalHint ? (
            <p className="susu-box-hint" role="status">
              Today’s total after this top-up: {todayTotalHint}
            </p>
          ) : null}
        </label>
        <label className="field">
          <span>Notes (optional)</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={topUp ? "e.g. customer added to contribution" : "—"}
          />
        </label>
      </form>
    </Modal>
  );
}
