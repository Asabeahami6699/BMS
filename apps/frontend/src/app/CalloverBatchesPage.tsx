import { formatAccountAmount, formatSusuPaymentBoxHint } from "@bms/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  getCollectionBatchPostProgress,
  type AppRole,
  type BatchPostProgress,
  type CashVarianceCase,
  type CashVarianceSettlementMethod,
  type PendingCollectionBatch,
  type PostedCollectionBatch
} from "./api";
import { useToast } from "../components/Toast";
import { toUserFacingError } from "../lib/networkError";
import { usePageLoading } from "./hooks/usePageLoading";
import { formatBranchLabel } from "./branchDisplay";
import { useCalloverBatchesStore } from "./stores/calloverBatchesStore";

type Props = { role: AppRole };

function formatMoney(amount: number): string {
  return `GHS ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function agentInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return "?";
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatSubmittedAt(iso?: string): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function batchLineSum(batch: PendingCollectionBatch): number {
  return batch.lines.reduce((sum, line) => sum + line.amount, 0);
}

function batchTotalsMatch(batch: PendingCollectionBatch): boolean {
  return Math.abs(batchLineSum(batch) - batch.totalAmount) < 0.01;
}

function cashFlag(batchTotal: number, cashText: string): {
  amount: number | null;
  label: string;
  tone: "ok" | "warn" | "bad" | "muted";
} {
  const trimmed = cashText.trim();
  if (!trimmed) {
    return { amount: null, label: "Enter cash brought", tone: "muted" };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0) {
    return { amount: null, label: "Invalid amount", tone: "bad" };
  }
  const variance = Math.round((amount - batchTotal) * 100) / 100;
  if (Math.abs(variance) < 0.005) {
    return { amount, label: "Balanced", tone: "ok" };
  }
  if (variance < 0) {
    return { amount, label: `Shortage ${formatMoney(Math.abs(variance))}`, tone: "bad" };
  }
  return { amount, label: `Overage ${formatMoney(variance)}`, tone: "warn" };
}

export function CalloverBatchesPage({ role }: Props) {
  const { showToast } = useToast();
  const businessDate = useCalloverBatchesStore((s) => s.businessDate);
  const branchId = useCalloverBatchesStore((s) => s.branchId);
  const branchLocked = useCalloverBatchesStore((s) => s.branchLocked);
  const fieldAgentId = useCalloverBatchesStore((s) => s.fieldAgentId);
  const batches = useCalloverBatchesStore((s) => s.batches);
  const postedBatches = useCalloverBatchesStore((s) => s.postedBatches);
  const customers = useCalloverBatchesStore((s) => s.customers);
  const branches = useCalloverBatchesStore((s) => s.branches);
  const agents = useCalloverBatchesStore((s) => s.agents);
  const variances = useCalloverBatchesStore((s) => s.variances);
  const loading = useCalloverBatchesStore((s) => s.loading);
  const busyId = useCalloverBatchesStore((s) => s.busyId);
  const error = useCalloverBatchesStore((s) => s.error);
  const hydrate = useCalloverBatchesStore((s) => s.hydrate);
  const refresh = useCalloverBatchesStore((s) => s.refresh);
  const refreshSilent = useCalloverBatchesStore((s) => s.refreshSilent);
  const startLiveSync = useCalloverBatchesStore((s) => s.startLiveSync);
  const stopLiveSync = useCalloverBatchesStore((s) => s.stopLiveSync);
  const initScope = useCalloverBatchesStore((s) => s.initScope);
  const setBusinessDate = useCalloverBatchesStore((s) => s.setBusinessDate);
  const setBranchId = useCalloverBatchesStore((s) => s.setBranchId);
  const setFieldAgentId = useCalloverBatchesStore((s) => s.setFieldAgentId);
  const postBatch = useCalloverBatchesStore((s) => s.postBatch);
  const rejectBatch = useCalloverBatchesStore((s) => s.rejectBatch);
  const postAll = useCalloverBatchesStore((s) => s.postAll);
  const settleVariance = useCalloverBatchesStore((s) => s.settleVariance);
  const unlockExtraBatch = useCalloverBatchesStore((s) => s.unlockExtraBatch);
  const cancelBatch = useCalloverBatchesStore((s) => s.cancelBatch);
  const removeLine = useCalloverBatchesStore((s) => s.removeLine);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [cashByBatchId, setCashByBatchId] = useState<Record<string, string>>({});
  const [reviewedDiffByBatchId, setReviewedDiffByBatchId] = useState<Record<string, boolean>>({});
  const [reviewedDupByBatchId, setReviewedDupByBatchId] = useState<Record<string, boolean>>({});
  const [dupReasonByBatchId, setDupReasonByBatchId] = useState<Record<string, string>>({});
  const [settleId, setSettleId] = useState<string | null>(null);
  const [settleAmount, setSettleAmount] = useState("");
  const [settleMethod, setSettleMethod] = useState<CashVarianceSettlementMethod>("cash_repayment");
  const [settleNotes, setSettleNotes] = useState("");
  const [unlockingBatchId, setUnlockingBatchId] = useState<string | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const [cancelingBatchId, setCancelingBatchId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [removingLineKey, setRemovingLineKey] = useState<string | null>(null);
  const [removeLineReason, setRemoveLineReason] = useState("");
  const [postErrorByBatchId, setPostErrorByBatchId] = useState<Record<string, string>>({});

  usePageLoading(loading || busyId !== null, "callover-batches");

  const branchLabel = useCallback(
    (id?: string) => {
      if (!id) {
        return "Unassigned branch";
      }
      return formatBranchLabel(id, branches);
    },
    [branches]
  );

  const visibleAgents = useMemo(() => {
    if (!branchId) {
      return agents;
    }
    return agents.filter((a) => a.branchId === branchId);
  }, [agents, branchId]);

  useEffect(() => {
    void (async () => {
      await initScope();
      hydrate({ force: true });
      startLiveSync();
    })();
    return () => stopLiveSync();
  }, [hydrate, initScope, startLiveSync, stopLiveSync]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  useEffect(() => {
    setExpandedId((prev) => {
      if (prev && batches.some((b) => b.id === prev)) {
        return prev;
      }
      return batches[0]?.id ?? null;
    });
  }, [batches]);

  const customerById = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);

  const customerLabel = useCallback(
    (customerId: string) => {
      const customer = customerById.get(customerId);
      if (!customer) {
        return { name: customerId.slice(0, 8) + "…", sub: undefined };
      }
      return {
        name: customer.fullName,
        sub: customer.accountNumber ?? customer.phone
      };
    },
    [customerById]
  );

  useEffect(() => {
    if (!fieldAgentId) {
      return;
    }
    const stillVisible = visibleAgents.some((a) => a.userId === fieldAgentId);
    if (!stillVisible) {
      setFieldAgentId("");
    }
  }, [fieldAgentId, setFieldAgentId, visibleAgents]);

  const autoPostableBatches = useMemo(
    () => batches.filter((b) => !b.hasReportedDifferences && !b.hasSameDayDuplicates),
    [batches]
  );

  const totals = useMemo(
    () => ({
      batches: batches.length,
      amount: batches.reduce((sum, b) => sum + b.totalAmount, 0),
      lines: batches.reduce((sum, b) => sum + b.lineCount, 0),
      ready: autoPostableBatches.filter((b) => batchTotalsMatch(b)).length,
      heldWithDiffs: batches.filter((b) => b.hasReportedDifferences).length,
      heldWithDups: batches.filter((b) => b.hasSameDayDuplicates).length
    }),
    [batches, autoPostableBatches]
  );

  const allLineReady =
    autoPostableBatches.length > 0 && totals.ready === autoPostableBatches.length;
  const allCashReady =
    autoPostableBatches.length > 0 &&
    autoPostableBatches.every(
      (b) => cashFlag(b.expectedCashHandover ?? b.totalAmount, cashByBatchId[b.id] ?? "").amount != null
    );
  const allReady = allLineReady && allCashReady;

  const postingRef = useRef(false);
  const [postProgressByBatchId, setPostProgressByBatchId] = useState<
    Record<string, BatchPostProgress>
  >({});

  async function handlePostBatch(batch: PendingCollectionBatch) {
    if (postingRef.current) {
      return;
    }
    const hasDiffs = Boolean(batch.hasReportedDifferences);
    if (hasDiffs && !reviewedDiffByBatchId[batch.id]) {
      showToast(
        "Review and confirm the agent's reported differences first (or return the batch to the agent).",
        "error"
      );
      return;
    }
    const hasDups = Boolean(batch.hasSameDayDuplicates);
    const needsWrittenDupReason = Boolean(
      batch.sameDayDuplicates?.some((d) => d.requiresWrittenReason)
    );
    const dupReason = (dupReasonByBatchId[batch.id] ?? "").trim();
    if (hasDups && !reviewedDupByBatchId[batch.id]) {
      showToast(
        "Review the same-day duplicate deposit alert first — remove duplicate line(s) or confirm they are separate physical payments.",
        "error"
      );
      return;
    }
    if (hasDups && needsWrittenDupReason && dupReason.length < 8) {
      showToast(
        "Write an explicit reason (at least 8 characters) explaining why this exact-amount duplicate is a separate physical payment.",
        "error"
      );
      return;
    }
    const expectedCash = batch.expectedCashHandover ?? batch.totalAmount;
    const cash = cashFlag(expectedCash, cashByBatchId[batch.id] ?? "");
    if (cash.amount == null) {
      showToast("Enter the cash amount the mobilizer brought before posting", "error");
      return;
    }
    postingRef.current = true;
    setPostErrorByBatchId((prev) => {
      if (!prev[batch.id]) return prev;
      const next = { ...prev };
      delete next[batch.id];
      return next;
    });
    const startedIso = new Date().toISOString();
    setPostProgressByBatchId((prev) => ({
      ...prev,
      [batch.id]: {
        batchId: batch.id,
        phase: "validating",
        totalLines: batch.lines.length,
        postedLines: batch.lines.filter((l) => Boolean(l.transactionId)).length,
        startedAt: startedIso,
        updatedAt: startedIso
      }
    }));
    let pollActive = true;
    const pollTimer = window.setInterval(() => {
      if (!pollActive) return;
      void getCollectionBatchPostProgress(batch.id)
        .then((res) => {
          if (pollActive && res.active && res.progress) {
            setPostProgressByBatchId((prev) => ({ ...prev, [batch.id]: res.progress! }));
          }
        })
        .catch(() => undefined);
    }, 700);
    try {
      const posted = await postBatch(batch.id, cash.amount, {
        confirmDifferencesReviewed: hasDiffs,
        confirmDuplicatesReviewed: hasDups,
        ...(hasDups && dupReason ? { duplicateReviewReason: dupReason } : {})
      });
      const flag =
        posted.cashVarianceStatus === "balanced"
          ? "Balanced"
          : posted.cashVarianceStatus === "shortage"
            ? `Shortage ${formatMoney(Math.abs(posted.cashVariance ?? 0))}`
            : posted.cashVarianceStatus === "overage"
              ? `Overage ${formatMoney(posted.cashVariance ?? 0)}`
              : "Posted";
      showToast(`Batch posted · ${flag}`, "success");
    } catch (error) {
      const message = toUserFacingError(error, "Failed to post batch");
      setPostErrorByBatchId((prev) => ({ ...prev, [batch.id]: message }));
      showToast(message, "error");
      void refreshSilent();
    } finally {
      pollActive = false;
      window.clearInterval(pollTimer);
      setPostProgressByBatchId((prev) => {
        if (!prev[batch.id]) return prev;
        const next = { ...prev };
        delete next[batch.id];
        return next;
      });
      postingRef.current = false;
    }
  }

  async function handleReturnBatch(batch: PendingCollectionBatch) {
    if (postingRef.current) {
      return;
    }
    postingRef.current = true;
    try {
      await rejectBatch(batch.id, "Returned for call-over difference resolution");
      showToast(`Returned ${batch.fieldAgentName}'s call-over to the agent`, "info");
    } catch (error) {
      showToast(toUserFacingError(error, "Failed to return batch"), "error");
    } finally {
      postingRef.current = false;
    }
  }

  function openCancelBatch(batch: PendingCollectionBatch) {
    setRemovingLineKey(null);
    setRemoveLineReason("");
    setCancelingBatchId(batch.id);
    setCancelReason("");
  }

  async function handleConfirmCancelBatch(batch: PendingCollectionBatch) {
    const trimmed = cancelReason.trim();
    if (trimmed.length < 3) {
      showToast("Enter a short reason before canceling this batch", "error");
      return;
    }
    if (postingRef.current) {
      return;
    }
    postingRef.current = true;
    try {
      await cancelBatch(batch.id, trimmed);
      setCancelingBatchId(null);
      setCancelReason("");
      setCashByBatchId((prev) => {
        const next = { ...prev };
        delete next[batch.id];
        return next;
      });
      if (expandedId === batch.id) {
        setExpandedId(null);
      }
      showToast(
        `Canceled ${batch.fieldAgentName}'s unposted batch (${formatMoney(batch.totalAmount)}). No customer was credited or alerted.`,
        "success"
      );
    } catch (error) {
      showToast(toUserFacingError(error, "Failed to cancel unposted batch"), "error");
    } finally {
      postingRef.current = false;
    }
  }

  function openRemoveLine(batchId: string, lineId: string) {
    setCancelingBatchId(null);
    setCancelReason("");
    setRemovingLineKey(`${batchId}:${lineId}`);
    setRemoveLineReason("");
  }

  async function handleConfirmRemoveLine(
    batch: PendingCollectionBatch,
    line: PendingCollectionBatch["lines"][number]
  ) {
    const trimmed = removeLineReason.trim();
    if (trimmed.length < 3) {
      showToast("Enter a short reason before removing this line", "error");
      return;
    }
    if (postingRef.current) {
      return;
    }
    postingRef.current = true;
    try {
      const result = await removeLine(batch.id, line.id, trimmed);
      setRemovingLineKey(null);
      setRemoveLineReason("");
      setCashByBatchId((prev) => {
        const next = { ...prev };
        delete next[batch.id];
        return next;
      });
      if (result.batchDeleted) {
        if (expandedId === batch.id) {
          setExpandedId(null);
        }
        showToast(
          `Removed ${formatMoney(line.amount)} line and canceled the empty unposted batch for ${batch.fieldAgentName}.`,
          "success"
        );
      } else {
        showToast(
          `Removed ${formatMoney(line.amount)} line. Updated batch total: ${formatMoney(result.newTotalAmount)}.`,
          "success"
        );
      }
    } catch (error) {
      showToast(toUserFacingError(error, "Failed to remove collection line"), "error");
    } finally {
      postingRef.current = false;
    }
  }

  function openSettle(v: CashVarianceCase) {
    setSettleId(v.id);
    setSettleAmount(v.outstandingAmount.toFixed(2));
    setSettleMethod(v.varianceType === "shortage" ? "cash_repayment" : "customer_correction");
    setSettleNotes("");
  }

  async function handleSettle() {
    if (!settleId) {
      return;
    }
    const amount = Number(settleAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast("Enter a valid settlement amount", "error");
      return;
    }
    try {
      const updated = await settleVariance(settleId, {
        amount,
        method: settleMethod,
        notes: settleNotes.trim() || undefined
      });
      showToast(
        updated.status === "settled" || updated.status === "written_off"
          ? "Variance closed"
          : `Partial settlement recorded · outstanding ${formatMoney(updated.outstandingAmount)}`,
        "success"
      );
      setSettleId(null);
    } catch (error) {
      showToast(toUserFacingError(error, "Failed to settle variance"), "error");
    }
  }

  function openUnlockExtra(batch: PostedCollectionBatch) {
    setUnlockingBatchId(batch.id);
    setUnlockReason("Early call-over submitted by mistake — continuing collections today");
  }

  async function handleConfirmUnlockExtra(batch: PostedCollectionBatch) {
    const trimmed = unlockReason.trim();
    if (trimmed.length < 3) {
      showToast("Enter a short reason before unlocking an extra batch", "error");
      return;
    }
    try {
      const result = await unlockExtraBatch(batch.id, trimmed);
      showToast(
        `Unlocked Batch #${result.batch.batchSequence ?? 2} for ${result.fieldAgentName}. They can continue collecting today.`,
        "success"
      );
      setUnlockingBatchId(null);
      setUnlockReason("");
    } catch (error) {
      showToast(toUserFacingError(error, "Failed to unlock extra batch"), "error");
    }
  }

  async function handlePostAll() {
    if (autoPostableBatches.length === 0) {
      showToast(
        totals.heldWithDups > 0
          ? "Batches with same-day duplicate alerts are held and cannot be auto-posted."
          : totals.heldWithDiffs > 0
            ? "Batches with reported differences are held and cannot be auto-posted."
            : "No pending batches to post",
        "info"
      );
      return;
    }
    if (!allLineReady) {
      showToast("Fix mismatched batches before posting all", "error");
      return;
    }
    if (!allCashReady) {
      showToast("Enter cash brought for every ready batch before posting all", "error");
      return;
    }
    if (postingRef.current) {
      return;
    }
    postingRef.current = true;
    try {
      const cashMap: Record<string, number> = {};
      for (const batch of autoPostableBatches) {
        const cash = cashFlag(
          batch.expectedCashHandover ?? batch.totalAmount,
          cashByBatchId[batch.id] ?? ""
        );
        if (cash.amount == null) {
          throw new Error("Missing cash amount");
        }
        cashMap[batch.id] = cash.amount;
      }
      const result = await postAll(cashMap);
      const skippedDiffs = result.skippedWithDifferences ?? 0;
      const skippedDups = result.skippedWithDuplicates ?? 0;
      const heldParts: string[] = [];
      if (skippedDiffs > 0) heldParts.push(`${skippedDiffs} held with differences`);
      if (skippedDups > 0) heldParts.push(`${skippedDups} held with duplicate alerts`);
      showToast(
        heldParts.length > 0
          ? `Posted ${result.posted} batch${result.posted === 1 ? "" : "es"} · ${heldParts.join(" · ")}`
          : `Posted ${result.posted} batch${result.posted === 1 ? "" : "es"}`,
        "success"
      );
    } catch (error) {
      showToast(toUserFacingError(error, "Failed to post batches"), "error");
    } finally {
      postingRef.current = false;
    }
  }

  if (role !== "admin" && role !== "coordinator") {
    return (
      <article className="card">
        <h2>Access restricted</h2>
        <p className="muted">Only coordinators can review and post collection batches.</p>
      </article>
    );
  }

  return (
    <div className="callover-batches-page">
      <header className="callover-batches-hero">
        <div className="callover-batches-hero__copy">
          <p className="callover-batches-hero__eyebrow">Susu · Field collections</p>
          <h1>Callover batches</h1>
          <p className="muted">
            Enter the cash each mobilizer brought, compare it to the call-over total, then post to credit customer
            accounts. Shortages and overages stay open separately — never offset against each other.
          </p>
        </div>
        <div className="callover-batches-hero__actions">
          <Link to="/app/susu/overages-shortages" className="button secondary">
            Overages/Shortages
          </Link>
          <button
            type="button"
            className="button secondary"
            onClick={() => void refresh()}
            disabled={loading || busyId !== null}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
          {batches.length > 0 ? (
            <button
              type="button"
              className="button"
              disabled={busyId !== null || !allReady}
              onClick={() => void handlePostAll()}
              title={allReady ? undefined : "All batches must balance before posting all"}
            >
              {busyId === "all"
                ? "Posting…"
                : fieldAgentId
                  ? "Post agent batch"
                  : branchId
                    ? "Post all branch batches"
                    : "Post all batches"}
            </button>
          ) : null}
        </div>
      </header>

      <div className="kpi-grid callover-batches-kpis">
        <article className="kpi-card kpi-card--primary">
          <div className="kpi-card-head">
            <div>
              <p className="kpi-label">Pending batches</p>
              <p className="kpi-value">{loading ? "—" : totals.batches}</p>
            </div>
            <span className="kpi-icon" aria-hidden>
              ◷
            </span>
          </div>
          <p className="kpi-meta muted">Awaiting coordinator post</p>
        </article>
        <article className="kpi-card kpi-card--success">
          <div className="kpi-card-head">
            <div>
              <p className="kpi-label">Total cash</p>
              <p className="kpi-value">{loading ? "—" : formatMoney(totals.amount)}</p>
            </div>
            <span className="kpi-icon" aria-hidden>
              ₵
            </span>
          </div>
          <p className="kpi-meta muted">Across pending batches</p>
        </article>
        <article className="kpi-card kpi-card--purple">
          <div className="kpi-card-head">
            <div>
              <p className="kpi-label">Collection lines</p>
              <p className="kpi-value">{loading ? "—" : totals.lines}</p>
            </div>
            <span className="kpi-icon" aria-hidden>
              ☰
            </span>
          </div>
          <p className="kpi-meta muted">Customer contributions</p>
        </article>
        <article className={`kpi-card ${allReady && totals.batches > 0 ? "kpi-card--success" : "kpi-card--warning"}`}>
          <div className="kpi-card-head">
            <div>
              <p className="kpi-label">Ready to post</p>
              <p className="kpi-value">
                {loading ? "—" : `${totals.ready}/${totals.batches || 0}`}
              </p>
            </div>
            <span className="kpi-icon" aria-hidden>
              ✓
            </span>
          </div>
          <p className="kpi-meta muted">Lines match + cash entered</p>
        </article>
      </div>

      <article className="card callover-batches-filters">
        <div className="callover-batches-filters__grid">
          <label className="field">
            <span>Business date</span>
            <input type="date" value={businessDate} onChange={(e) => setBusinessDate(e.target.value)} />
          </label>
          <label className="field">
            <span>Branch</span>
            <select
              value={branchId}
              disabled={branchLocked}
              onChange={(e) => setBranchId(e.target.value)}
            >
              {!branchLocked ? <option value="">All branches</option> : null}
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Field agent</span>
            <select value={fieldAgentId} onChange={(e) => setFieldAgentId(e.target.value)}>
              <option value="">All agents{branchId ? " in branch" : ""}</option>
              {visibleAgents.map((a) => (
                <option key={a.userId} value={a.userId}>
                  {a.fullName} · {a.email}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="callover-batches-filters__hint muted">
          Showing batches for{" "}
          <strong>{new Date(businessDate + "T12:00:00").toLocaleDateString(undefined, { dateStyle: "medium" })}</strong>
          {branchId ? (
            <>
              {" "}
              · <strong>{branchLabel(branchId)}</strong>
            </>
          ) : (
            " · all branches"
          )}
          {fieldAgentId ? (
            <>
              {" "}
              ·{" "}
              <strong>{agents.find((a) => a.userId === fieldAgentId)?.fullName ?? "Selected agent"}</strong>
            </>
          ) : (
            " · all field agents"
          )}
        </p>
      </article>

      {loading ? (
        <div className="callover-batches-list" aria-busy="true">
          {[0, 1].map((i) => (
            <article key={i} className="callover-batch-card callover-batch-card--skeleton">
              <div className="callover-batch-card__head">
                <span className="callover-batch-card__avatar skeleton-block" />
                <div className="callover-batch-card__identity">
                  <span className="skeleton-line skeleton-line--lg" />
                  <span className="skeleton-line skeleton-line--sm" />
                </div>
              </div>
              <div className="callover-batch-card__stats">
                <span className="skeleton-block" />
                <span className="skeleton-block" />
                <span className="skeleton-block" />
              </div>
            </article>
          ))}
        </div>
      ) : batches.length === 0 ? (
        <article className="callover-batches-empty card">
          <span className="callover-batches-empty__icon" aria-hidden>
            ✓
          </span>
          <h2>Nothing pending</h2>
          <p className="muted">
            No collection batches are waiting for approval
            {branchId ? " for this branch" : ""}
            {fieldAgentId ? " from this agent" : ""} on this date. Agents appear here after they send call-over for
            approval.
          </p>
        </article>
      ) : (
        <div className="callover-batches-list">
          {batches.map((batch) => {
            const expanded = expandedId === batch.id;
            const lineTotals = batchLineSum(batch);
            const totalsMatch = batchTotalsMatch(batch);
            const initialExpected = batch.initialDepositHandover?.expectedTotal ?? 0;
            const initialItems = batch.initialDepositHandover?.items ?? [];
            const expectedCash = batch.expectedCashHandover ?? batch.totalAmount;
            const cash = cashFlag(expectedCash, cashByBatchId[batch.id] ?? "");
            const hasDiffs = Boolean(batch.hasReportedDifferences);
            const diffConfirmed = !hasDiffs || Boolean(reviewedDiffByBatchId[batch.id]);
            const hasDups = Boolean(batch.hasSameDayDuplicates);
            const needsWrittenDupReason = Boolean(
              batch.sameDayDuplicates?.some((d) => d.requiresWrittenReason)
            );
            const dupReasonValue = dupReasonByBatchId[batch.id] ?? "";
            const dupConfirmed =
              !hasDups ||
              (Boolean(reviewedDupByBatchId[batch.id]) &&
                (!needsWrittenDupReason || dupReasonValue.trim().length >= 8));
            const postedLinesCount = batch.lines.filter((l) => Boolean(l.transactionId)).length;
            const unpostedLinesCount = batch.lines.length - postedLinesCount;
            const hasPostedLines = postedLinesCount > 0;
            const batchPostError = postErrorByBatchId[batch.id];
            const canPost = totalsMatch && cash.amount != null && diffConfirmed && dupConfirmed;
            return (
              <article
                key={batch.id}
                className={`callover-batch-card${expanded ? " callover-batch-card--expanded" : ""}${!totalsMatch || hasDiffs || hasDups ? " callover-batch-card--warn" : ""}`}
              >
                <div className="callover-batch-card__head">
                  <div className="callover-batch-card__agent">
                    <span className="callover-batch-card__avatar" aria-hidden>
                      {agentInitials(batch.fieldAgentName)}
                    </span>
                    <div className="callover-batch-card__identity">
                      <div className="callover-batch-card__title-row">
                        <h2>{batch.fieldAgentName}</h2>
                        {(batch.batchSequence ?? 1) > 1 ? (
                          <span className="callover-batch-card__badge callover-batch-card__badge--ready">
                            Batch #{batch.batchSequence} · Extra
                          </span>
                        ) : null}
                        {hasPostedLines ? (
                          <span className="callover-batch-card__badge callover-batch-card__badge--warn">
                            Partially posted ({postedLinesCount}/{batch.lines.length})
                          </span>
                        ) : null}
                        {batch.businessDate < businessDate ? (
                          <span className="callover-batch-card__badge callover-batch-card__badge--shortage">
                            Overdue · {batch.businessDate}
                          </span>
                        ) : null}
                        <span
                          className={`callover-batch-card__badge${
                            hasDups && !dupConfirmed
                              ? " callover-batch-card__badge--shortage"
                              : hasDiffs || !totalsMatch || cash.tone === "muted"
                                ? " callover-batch-card__badge--warn"
                                : cash.tone === "ok"
                                  ? " callover-batch-card__badge--ready"
                                  : cash.tone === "bad"
                                    ? " callover-batch-card__badge--shortage"
                                    : " callover-batch-card__badge--overage"
                          }`}
                        >
                          {hasDups && !dupConfirmed
                            ? "Duplicate alert · Held"
                            : hasDiffs && !diffConfirmed
                              ? "Difference reported · Held"
                              : canPost
                                ? cash.label
                                : !totalsMatch
                                  ? "Totals mismatch"
                                  : "Enter cash brought"}
                        </span>
                      </div>
                      <p className="muted callover-batch-card__meta">
                        {batch.fieldAgentEmail ?? batch.fieldAgentId.slice(0, 8)}
                        <span aria-hidden> · </span>
                        {branchLabel(batch.branchId)}
                        <span aria-hidden> · </span>
                        Submitted {formatSubmittedAt(batch.submittedAt)}
                      </p>
                    </div>
                  </div>
                  <div className="callover-batch-card__actions">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setExpandedId(expanded ? null : batch.id)}
                      aria-expanded={expanded}
                    >
                      {expanded ? "Hide lines" : `View ${batch.lineCount} lines`}
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={busyId !== null}
                      onClick={() => void handleReturnBatch(batch)}
                    >
                      {busyId === `reject:${batch.id}` ? "Returning…" : "Return to agent"}
                    </button>
                    <button
                      type="button"
                      className="button secondary callover-batch-card__danger-btn"
                      disabled={busyId !== null || hasPostedLines}
                      title={
                        hasPostedLines
                          ? "Cannot cancel a batch that already has posted lines"
                          : undefined
                      }
                      onClick={() =>
                        cancelingBatchId === batch.id
                          ? setCancelingBatchId(null)
                          : openCancelBatch(batch)
                      }
                    >
                      {busyId === `cancel:${batch.id}` ? "Canceling…" : "Cancel batch"}
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={busyId !== null || !canPost}
                      onClick={() => void handlePostBatch(batch)}
                    >
                      {busyId === batch.id ? "Posting…" : "Post batch"}
                    </button>
                  </div>
                </div>

                {cancelingBatchId === batch.id ? (
                  <div className="callover-danger-form" role="region" aria-label="Confirm cancel unposted batch">
                    <p className="callover-danger-form__note">
                      <strong>Cancel this unposted batch ({formatMoney(batch.totalAmount)})?</strong> This batch has not
                      been posted, so no customer has been credited or alerted. Canceling removes all{" "}
                      {batch.lineCount} line{batch.lineCount === 1 ? "" : "s"} and lets {batch.fieldAgentName} record
                      fresh collections.
                    </p>
                    <label className="field">
                      <span>Reason for canceling (recorded in Audit logs)</span>
                      <input
                        type="text"
                        value={cancelReason}
                        maxLength={240}
                        placeholder="e.g. Duplicate deposit already resolved separately"
                        onChange={(e) => setCancelReason(e.target.value)}
                        disabled={busyId === `cancel:${batch.id}`}
                      />
                    </label>
                    <div className="callover-unlock-form__actions">
                      <button
                        type="button"
                        className="button callover-danger-form__confirm"
                        disabled={busyId !== null || cancelReason.trim().length < 3}
                        onClick={() => void handleConfirmCancelBatch(batch)}
                      >
                        {busyId === `cancel:${batch.id}` ? "Canceling…" : "Confirm cancel batch"}
                      </button>
                      <button
                        type="button"
                        className="button secondary"
                        disabled={busyId === `cancel:${batch.id}`}
                        onClick={() => {
                          setCancelingBatchId(null);
                          setCancelReason("");
                        }}
                      >
                        Keep batch
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="callover-batch-card__stats">
                  <div className="callover-batch-card__stat">
                    <span className="callover-batch-card__stat-label">Batch total</span>
                    <strong>{formatMoney(batch.totalAmount)}</strong>
                  </div>
                  {initialExpected > 0 ? (
                    <div className="callover-batch-card__stat">
                      <span className="callover-batch-card__stat-label">Initial deposits held</span>
                      <strong style={{ color: "var(--warning)" }}>+ {formatMoney(initialExpected)}</strong>
                    </div>
                  ) : (
                    <div className="callover-batch-card__stat">
                      <span className="callover-batch-card__stat-label">Line sum</span>
                      <strong className={totalsMatch ? undefined : "callover-batch-card__stat--bad"}>
                        {formatMoney(lineTotals)}
                      </strong>
                    </div>
                  )}
                  <div className="callover-batch-card__stat">
                    <span className="callover-batch-card__stat-label">
                      {initialExpected > 0 ? "Expected cash handover" : "Customers"}
                    </span>
                    <strong>
                      {initialExpected > 0 ? formatMoney(expectedCash) : batch.lineCount}
                    </strong>
                  </div>
                  <div className="callover-batch-card__stat">
                    <span className="callover-batch-card__stat-label">
                      {initialExpected > 0 ? "Cash vs expected" : "Cash vs batch"}
                    </span>
                    <strong
                      className={
                        cash.tone === "ok"
                          ? "callover-batch-card__stat--ok"
                          : cash.tone === "bad"
                            ? "callover-batch-card__stat--shortage"
                            : cash.tone === "warn"
                              ? "callover-batch-card__stat--overage"
                              : undefined
                      }
                    >
                      {cash.label}
                    </strong>
                  </div>
                </div>

                {initialItems.length > 0 ? (
                  <div
                    role="region"
                    aria-label="Initial savings deposits collected today"
                    style={{
                      margin: "0.75rem 0",
                      padding: "0.75rem 0.9rem",
                      borderRadius: "var(--radius-md)",
                      border: "1px solid color-mix(in srgb, var(--warning) 42%, var(--border))",
                      background: "color-mix(in srgb, var(--warning-soft) 65%, var(--bg-surface-elevated))"
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "0.4rem",
                        marginBottom: "0.45rem"
                      }}
                    >
                      <strong style={{ fontSize: "0.9rem", color: "var(--warning)" }}>
                        Initial Savings Deposits Collected Today ({initialItems.length})
                      </strong>
                      <span style={{ fontSize: "0.84rem", fontWeight: 600 }}>
                        Batch {formatMoney(batch.totalAmount)} + Initial Deposits{" "}
                        {formatMoney(initialExpected)} ={" "}
                        <span style={{ color: "var(--warning)" }}>
                          {formatMoney(expectedCash)} expected
                        </span>
                      </span>
                    </div>
                    <ul className="callover-batch-card__diff-list" style={{ margin: 0 }}>
                      {initialItems.map((item) => (
                        <li key={item.customerId}>
                          <span>
                            <strong>{item.fullName}</strong>
                            {item.accountNumber ? ` (${item.accountNumber})` : ""}
                          </span>
                          <span style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                            <strong>{formatMoney(item.amount)}</strong>
                            <span
                              className={`callover-batch-card__badge ${
                                item.cashHolder === "field_agent"
                                  ? "callover-batch-card__badge--warn"
                                  : "callover-batch-card__badge--ready"
                              }`}
                            >
                              {item.cashHolder === "field_agent"
                                ? item.settledByBatchId && item.settledByBatchId !== batch.id
                                  ? "Settled in earlier batch"
                                  : "With mobilizer · Expect in handover"
                                : "Received at office"}
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <label className="field callover-batch-card__cash">
                  <span>
                    Cash brought to office (GHS)
                    {initialExpected > 0
                      ? ` — must cover batch + ${formatMoney(initialExpected)} initial deposit(s)`
                      : ""}
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    placeholder={formatAccountAmount(expectedCash)}
                    value={cashByBatchId[batch.id] ?? ""}
                    onChange={(e) =>
                      setCashByBatchId((prev) => ({ ...prev, [batch.id]: e.target.value }))
                    }
                  />
                </label>

                {hasPostedLines ? (
                  <p className="callover-batch-card__alert" role="status">
                    <strong>
                      Partially posted ({postedLinesCount} of {batch.lines.length} line
                      {batch.lines.length === 1 ? "" : "s"} already credited · {unpostedLinesCount}{" "}
                      remaining):
                    </strong>{" "}
                    Clicking <strong>Post batch</strong> will post only the remaining unposted lines
                    and skip already-posted lines without creating duplicates.
                  </p>
                ) : null}

                {postProgressByBatchId[batch.id] ? (() => {
                  const prog = postProgressByBatchId[batch.id];
                  const pct =
                    prog.totalLines > 0
                      ? Math.min(100, Math.round((prog.postedLines / prog.totalLines) * 100))
                      : 0;
                  const label =
                    prog.phase === "validating"
                      ? `Validating ${prog.totalLines} line${prog.totalLines === 1 ? "" : "s"}…`
                      : prog.phase === "finalizing"
                        ? "Finalizing batch…"
                        : `Posting ${prog.postedLines} of ${prog.totalLines} line${prog.totalLines === 1 ? "" : "s"} (${pct}%)…`;
                  return (
                    <div
                      role="status"
                      style={{
                        margin: "0.5rem 0",
                        padding: "0.55rem 0.7rem",
                        borderRadius: "8px",
                        border: "1px solid var(--border)",
                        background: "var(--bg-surface-2, var(--bg-surface))"
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          fontSize: "0.82rem",
                          fontWeight: 600,
                          marginBottom: "0.35rem"
                        }}
                      >
                        <span>{label}</span>
                        <span>{pct}%</span>
                      </div>
                      <div
                        style={{
                          height: "6px",
                          borderRadius: "999px",
                          background: "var(--border)",
                          overflow: "hidden"
                        }}
                      >
                        <div
                          style={{
                            width: `${prog.phase === "validating" ? Math.max(8, pct) : pct}%`,
                            height: "100%",
                            background: "var(--primary)",
                            transition: "width 0.25s ease"
                          }}
                        />
                      </div>
                    </div>
                  );
                })() : null}

                {batchPostError ? (
                  <div className="callover-batch-card__diff-box" role="alert">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "flex-start",
                        gap: "0.75rem"
                      }}
                    >
                      <div>
                        <strong>Could not post batch</strong>
                        <p style={{ margin: "0.3rem 0 0" }}>{batchPostError}</p>
                      </div>
                      <button
                        type="button"
                        className="button secondary"
                        style={{ flexShrink: 0 }}
                        onClick={() =>
                          setPostErrorByBatchId((prev) => {
                            const next = { ...prev };
                            delete next[batch.id];
                            return next;
                          })
                        }
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ) : null}

                {!totalsMatch ? (
                  <p className="callover-batch-card__alert">
                    Line amounts do not match the batch total. Review collections before posting.
                  </p>
                ) : null}

                {hasDups && batch.sameDayDuplicates && batch.sameDayDuplicates.length > 0 ? (
                  <div className="callover-batch-card__diff-box" role="alert">
                    <strong>
                      Same-day duplicate deposit alert ({batch.sameDayDuplicates.length} line
                      {batch.sameDayDuplicates.length === 1 ? "" : "s"}) — held from auto-posting
                    </strong>
                    <ul className="callover-batch-card__diff-list">
                      {batch.sameDayDuplicates.map((dup) => (
                        <li key={dup.lineId}>
                          <span>
                            <strong>{dup.customerName}</strong>
                            {dup.accountNumber ? ` (${dup.accountNumber})` : ""}
                            {dup.matchType === "same_phone" ? (
                              <span
                                style={{
                                  display: "inline-block",
                                  marginLeft: "0.4rem",
                                  padding: "0.1rem 0.45rem",
                                  borderRadius: "999px",
                                  fontSize: "0.72rem",
                                  fontWeight: 700,
                                  background: "var(--danger-soft)",
                                  color: "var(--danger)",
                                  border: "1px solid color-mix(in srgb, var(--danger) 35%, transparent)"
                                }}
                              >
                                Cross-account · Same Phone
                              </span>
                            ) : null}
                          </span>
                          <span style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                            <span>
                              Line {formatMoney(dup.lineAmount)} · Already credited{" "}
                              {formatMoney(dup.existingAmount)} today
                              {dup.matchedCustomerName
                                ? ` on ${dup.matchedCustomerName}${dup.matchedAccountNumber ? ` (${dup.matchedAccountNumber})` : ""}`
                                : ""}{" "}
                              (
                              {dup.source === "posted_batch"
                                ? "earlier posted batch"
                                : dup.source === "same_batch"
                                  ? "duplicate line in this batch"
                                  : "counter / initial deposit"}
                              {dup.exactAmountMatch ? " — EXACT MATCH" : ""})
                            </span>
                            <button
                              type="button"
                              className="button secondary callover-batch-card__line-remove"
                              disabled={busyId !== null}
                              onClick={() => {
                                setExpandedId(batch.id);
                                openRemoveLine(batch.id, dup.lineId);
                              }}
                            >
                              Remove line
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                    <label className="callover-batch-card__diff-confirm">
                      <input
                        type="checkbox"
                        checked={Boolean(reviewedDupByBatchId[batch.id])}
                        onChange={(e) =>
                          setReviewedDupByBatchId((prev) => ({
                            ...prev,
                            [batch.id]: e.target.checked
                          }))
                        }
                      />
                      <span>
                        I have verified these are separate physical payments and NOT duplicate entries
                      </span>
                    </label>
                    {needsWrittenDupReason ? (
                      <label className="field" style={{ marginTop: "0.6rem" }}>
                        <span style={{ fontWeight: 600, color: "var(--danger)" }}>
                          Mandatory written explanation (exact-amount duplicate with initial/counter/cross-account deposit — logged in Audit trail)
                        </span>
                        <input
                          type="text"
                          value={dupReasonValue}
                          maxLength={240}
                          placeholder="Explain why customer paid this exact amount twice today (min 8 chars)…"
                          onChange={(e) =>
                            setDupReasonByBatchId((prev) => ({
                              ...prev,
                              [batch.id]: e.target.value
                            }))
                          }
                        />
                      </label>
                    ) : null}
                  </div>
                ) : null}

                {hasDiffs && batch.reportedDifferences && batch.reportedDifferences.length > 0 ? (
                  <div className="callover-batch-card__diff-box" role="alert">
                    <strong>
                      Agent reported {batch.reportedDifferences.length} difference
                      {batch.reportedDifferences.length === 1 ? "" : "s"} — held from auto-posting
                    </strong>
                    <ul className="callover-batch-card__diff-list">
                      {batch.reportedDifferences.map((diff, idx) => (
                        <li key={`${diff.customerId}-${idx}`}>
                          <span>{diff.customerName}</span>
                          <span>
                            Tally {formatMoney(diff.documentAmount)} vs System {formatMoney(diff.appAmount)} ({diff.varianceType})
                            {diff.notes ? ` · ${diff.notes}` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <label className="callover-batch-card__diff-confirm">
                      <input
                        type="checkbox"
                        checked={Boolean(reviewedDiffByBatchId[batch.id])}
                        onChange={(e) =>
                          setReviewedDiffByBatchId((prev) => ({
                            ...prev,
                            [batch.id]: e.target.checked
                          }))
                        }
                      />
                      <span>I have reviewed these differences and authorize posting this batch</span>
                    </label>
                  </div>
                ) : null}

                {batch.unlockReason ? (
                  <p className="muted" style={{ margin: "0 0 0.5rem", fontSize: "0.82rem" }}>
                    <strong>Extra batch reason:</strong> {batch.unlockReason}
                  </p>
                ) : null}

                {batch.agentNotes ? (
                  <blockquote className="callover-batch-card__notes">
                    <span className="callover-batch-card__notes-label">Agent notes</span>
                    {batch.agentNotes}
                  </blockquote>
                ) : null}

                {expanded ? (
                  <div className="callover-batch-card__lines">
                    <div className="callover-batch-card__lines-head">
                      <h3>Collection lines (tally sheet order)</h3>
                      <span className="muted">{batch.lines.length} entries</span>
                    </div>
                    <ul className="callover-batch-card__line-list">
                      {batch.lines.map((line, idx) => {
                        const customer = customerLabel(line.customerId);
                        const customerRecord = customerById.get(line.customerId);
                        const lineBoxHint =
                          customerRecord &&
                          customerRecord.dailyContributionAmount > 0 &&
                          (!customerRecord.accountType || customerRecord.accountType === "susu")
                            ? formatSusuPaymentBoxHint(line.amount, customerRecord.dailyContributionAmount)
                            : null;
                        const lineKey = `${batch.id}:${line.id}`;
                        const isRemoving = removingLineKey === lineKey;
                        const removeBusy = busyId === `remove-line:${line.id}`;
                        const isOnlyLine = batch.lines.length <= 1;
                        const isLinePosted = Boolean(line.transactionId);
                        return (
                          <li key={line.id} className="callover-batch-card__line-wrap">
                            <div className="callover-batch-card__line">
                              <div className="callover-batch-card__line-main">
                                <strong>
                                  <span className="callover-batch-card__line-num">#{idx + 1}</span>{" "}
                                  {customer.name}
                                  {isLinePosted ? (
                                    <span
                                      className="callover-batch-card__badge callover-batch-card__badge--ready"
                                      style={{ marginLeft: "0.45rem" }}
                                    >
                                      Posted
                                    </span>
                                  ) : null}
                                </strong>
                                {customer.sub ? <span className="muted">{customer.sub}</span> : null}
                                {lineBoxHint ? <span className="susu-box-hint">{lineBoxHint}</span> : null}
                              </div>
                              <div className="callover-batch-card__line-side">
                                <div className="callover-batch-card__line-side-top">
                                  <strong>{formatMoney(line.amount)}</strong>
                                  <button
                                    type="button"
                                    className="button secondary callover-batch-card__line-remove"
                                    disabled={busyId !== null || isLinePosted}
                                    title={
                                      isLinePosted
                                        ? "Already posted to customer account — reverse under Transactions instead"
                                        : undefined
                                    }
                                    onClick={() =>
                                      isRemoving
                                        ? setRemovingLineKey(null)
                                        : openRemoveLine(batch.id, line.id)
                                    }
                                  >
                                    {isLinePosted
                                      ? "Posted"
                                      : removeBusy
                                        ? "Removing…"
                                        : isRemoving
                                          ? "Close"
                                          : "Remove"}
                                  </button>
                                </div>
                                {line.notes ? (
                                  <span className="muted callover-batch-card__line-note">{line.notes}</span>
                                ) : null}
                              </div>
                            </div>
                            {isRemoving ? (
                              <div
                                className="callover-danger-form callover-danger-form--inline"
                                role="region"
                                aria-label={`Confirm remove line for ${customer.name}`}
                              >
                                <p className="callover-danger-form__note">
                                  Remove <strong>{formatMoney(line.amount)}</strong> for{" "}
                                  <strong>{customer.name}</strong>?{" "}
                                  {isOnlyLine
                                    ? "This is the only line in the batch, so the empty unposted batch will be canceled."
                                    : `Batch total will update to ${formatMoney(Math.max(0, batch.totalAmount - line.amount))}.`}{" "}
                                  No customer has been credited or alerted.
                                </p>
                                <label className="field">
                                  <span>Reason (recorded in Audit logs)</span>
                                  <input
                                    type="text"
                                    value={removeLineReason}
                                    maxLength={240}
                                    placeholder="e.g. Duplicate initial deposit — already settled"
                                    onChange={(e) => setRemoveLineReason(e.target.value)}
                                    disabled={removeBusy}
                                  />
                                </label>
                                <div className="callover-unlock-form__actions">
                                  <button
                                    type="button"
                                    className="button callover-danger-form__confirm"
                                    disabled={busyId !== null || removeLineReason.trim().length < 3}
                                    onClick={() => void handleConfirmRemoveLine(batch, line)}
                                  >
                                    {removeBusy
                                      ? "Removing…"
                                      : isOnlyLine
                                        ? "Remove & cancel batch"
                                        : "Confirm remove line"}
                                  </button>
                                  <button
                                    type="button"
                                    className="button secondary"
                                    disabled={removeBusy}
                                    onClick={() => {
                                      setRemovingLineKey(null);
                                      setRemoveLineReason("");
                                    }}
                                  >
                                    Keep line
                                  </button>
                                </div>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}

      <section className="callover-variance-section">
        <div className="callover-variance-section__head">
          <div className="callover-variance-section__title-row">
            <h2>Posted batches ({postedBatches.length})</h2>
          </div>
          <p className="muted">
            Already posted and credited for this date. If a field agent accidentally submitted call-over early, click{" "}
            <strong>Allow extra batch</strong> on today&apos;s posted batch to open Batch #2 (Batch #1 stays locked and
            audited, and today&apos;s totals add up automatically).
          </p>
        </div>
        {postedBatches.length === 0 ? (
          <article className="card callover-batches-empty">
            <p className="muted">No posted collection batches yet for this date and filter.</p>
          </article>
        ) : (
          <div className="callover-variance-list">
            {postedBatches.map((pb) => {
              const seq = pb.batchSequence ?? 1;
              const nextSeq = seq + 1;
              const isUnlocking = unlockingBatchId === pb.id;
              const unlockBusy = busyId === `unlock:${pb.id}`;
              const varianceBadgeClass =
                pb.cashVarianceStatus === "shortage"
                  ? "callover-batch-card__badge--shortage"
                  : pb.cashVarianceStatus === "overage"
                    ? "callover-batch-card__badge--overage"
                    : "callover-batch-card__badge--ready";
              const varianceLabel =
                pb.cashVarianceStatus === "shortage"
                  ? `Shortage ${formatMoney(Math.abs(pb.cashVariance ?? 0))}`
                  : pb.cashVarianceStatus === "overage"
                    ? `Overage ${formatMoney(pb.cashVariance ?? 0)}`
                    : "Balanced";
              return (
                <article key={pb.id} className="card callover-variance-card">
                  <div className="callover-variance-card__head">
                    <div>
                      <div className="callover-variance-card__title-row">
                        <h3>{pb.fieldAgentName}</h3>
                        <span className="callover-batch-card__badge callover-batch-card__badge--ready">
                          Batch #{seq}
                        </span>
                        <span className={`callover-batch-card__badge ${varianceBadgeClass}`}>
                          {varianceLabel}
                        </span>
                        {pb.hasOpenNextBatch ? (
                          <span className="callover-batch-card__badge callover-batch-card__badge--warn">
                            Batch #{pb.openNextBatchSequence ?? nextSeq}{" "}
                            {pb.openNextBatchStatus === "pending_approval" ? "pending" : "open"}
                          </span>
                        ) : null}
                        {(pb.reversedAmount ?? 0) > 0 ? (
                          <span
                            className="callover-batch-card__badge callover-batch-card__badge--shortage"
                            title={`Net posted after reversals: ${formatMoney(pb.netPostedAfterReversals ?? Math.max(0, pb.totalAmount - (pb.reversedAmount ?? 0)))}`}
                          >
                            Reversed {formatMoney(pb.reversedAmount ?? 0)} ({pb.reversedLinesCount ?? 1})
                          </span>
                        ) : null}
                      </div>
                      <p className="muted callover-batch-card__meta">
                        {branchLabel(pb.branchId)}
                        <span aria-hidden> · </span>
                        {pb.lineCount} line{pb.lineCount === 1 ? "" : "s"}
                        <span aria-hidden> · </span>
                        Batch {formatMoney(pb.totalAmount)}
                        {(pb.reversedAmount ?? 0) > 0 ? (
                          <>
                            <span aria-hidden> · </span>
                            Net after reversal{" "}
                            {formatMoney(
                              pb.netPostedAfterReversals ??
                                Math.max(0, pb.totalAmount - (pb.reversedAmount ?? 0))
                            )}
                          </>
                        ) : null}
                        {(pb.initialDepositHandover?.expectedTotal ?? 0) > 0 ? (
                          <>
                            <span aria-hidden> + </span>
                            Initial {formatMoney(pb.initialDepositHandover!.expectedTotal)}
                            <span aria-hidden> = </span>
                            Expected {formatMoney(pb.expectedCashHandover ?? pb.totalAmount)}
                          </>
                        ) : null}
                        {pb.cashReceivedAmount != null ? (
                          <>
                            <span aria-hidden> · </span>
                            Cash {formatMoney(pb.cashReceivedAmount)}
                          </>
                        ) : null}
                        <span aria-hidden> · </span>
                        Posted {formatSubmittedAt(pb.postedAt)}
                      </p>
                      {pb.unlockReason ? (
                        <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.8rem" }}>
                          Extra batch reason: {pb.unlockReason}
                        </p>
                      ) : null}
                    </div>
                    <div className="callover-variance-card__amount">
                      {pb.canUnlockExtraBatch && !isUnlocking ? (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={busyId !== null}
                          onClick={() => openUnlockExtra(pb)}
                        >
                          Allow extra batch (Batch #{nextSeq})
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {isUnlocking ? (
                    <div className="callover-unlock-form">
                      <label className="field">
                        <span>Reason for unlocking Batch #{nextSeq} (recorded in Audit logs)</span>
                        <input
                          type="text"
                          value={unlockReason}
                          maxLength={240}
                          placeholder="e.g. Early morning call-over submitted by mistake"
                          onChange={(e) => setUnlockReason(e.target.value)}
                          disabled={unlockBusy}
                        />
                      </label>
                      <div className="callover-unlock-form__actions">
                        <button
                          type="button"
                          className="button"
                          disabled={unlockBusy || unlockReason.trim().length < 3}
                          onClick={() => void handleConfirmUnlockExtra(pb)}
                        >
                          {unlockBusy ? "Unlocking…" : `Unlock Batch #${nextSeq}`}
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          disabled={unlockBusy}
                          onClick={() => {
                            setUnlockingBatchId(null);
                            setUnlockReason("");
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="callover-variance-section">
        <div className="callover-variance-section__head">
          <div className="callover-variance-section__title-row">
            <h2>Open cash variances</h2>
            <Link to="/app/susu/overages-shortages" className="button secondary">
              Open Overages/Shortages
            </Link>
          </div>
          <p className="muted">
            Shortages are agent debt (pay office). Overages need missing collection entries reconciled. They are never
            netted against each other. Use Overages/Shortages to filter by agent/date and credit customers from overages.
          </p>
        </div>
        {variances.length === 0 ? (
          <article className="card callover-batches-empty">
            <p className="muted">No open shortages or overages for this filter.</p>
          </article>
        ) : (
          <div className="callover-variance-list">
            {variances.map((v) => {
              const settling = settleId === v.id;
              return (
                <article
                  key={v.id}
                  className={`card callover-variance-card callover-variance-card--${v.varianceType}`}
                >
                  <div className="callover-variance-card__head">
                    <div>
                      <div className="callover-variance-card__title-row">
                        <h3>{v.fieldAgentName ?? v.fieldAgentId.slice(0, 8)}</h3>
                        <span className={`callover-batch-card__badge callover-batch-card__badge--${v.varianceType}`}>
                          {v.varianceType === "shortage" ? "Shortage" : "Overage"}
                        </span>
                      </div>
                      <p className="muted callover-batch-card__meta">
                        {v.businessDate}
                        <span aria-hidden> · </span>
                        Batch {formatMoney(v.batchTotal)} vs cash {formatMoney(v.cashReceived)}
                        <span aria-hidden> · </span>
                        {v.status.replace(/_/g, " ")}
                      </p>
                    </div>
                    <div className="callover-variance-card__amount">
                      <span className="callover-batch-card__stat-label">Outstanding</span>
                      <strong
                        className={
                          v.varianceType === "shortage"
                            ? "callover-batch-card__stat--shortage"
                            : "callover-batch-card__stat--overage"
                        }
                      >
                        {formatMoney(v.outstandingAmount)}
                      </strong>
                    </div>
                  </div>

                  {!settling ? (
                    <div className="callover-variance-card__actions">
                      <button
                        type="button"
                        className="button"
                        disabled={busyId !== null}
                        onClick={() => openSettle(v)}
                      >
                        {v.varianceType === "shortage" ? "Record repayment" : "Record reconciliation"}
                      </button>
                    </div>
                  ) : (
                    <div className="callover-variance-card__settle">
                      <label className="field">
                        <span>Amount (GHS)</span>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={settleAmount}
                          onChange={(e) => setSettleAmount(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span>Method</span>
                        <select
                          value={settleMethod}
                          onChange={(e) =>
                            setSettleMethod(e.target.value as CashVarianceSettlementMethod)
                          }
                        >
                          {v.varianceType === "shortage" ? (
                            <>
                              <option value="cash_repayment">Cash repayment</option>
                              <option value="salary_deduction">Salary deduction</option>
                              <option value="write_off">Write-off</option>
                              <option value="other">Other</option>
                            </>
                          ) : (
                            <>
                              <option value="customer_correction">Customer entry correction</option>
                              <option value="write_off">Write-off</option>
                              <option value="other">Other</option>
                            </>
                          )}
                        </select>
                      </label>
                      <label className="field">
                        <span>Notes</span>
                        <input
                          value={settleNotes}
                          onChange={(e) => setSettleNotes(e.target.value)}
                          placeholder={
                            v.varianceType === "shortage"
                              ? "e.g. Paid at office"
                              : "e.g. Credited missing customer X"
                          }
                        />
                      </label>
                      <div className="callover-variance-card__actions">
                        <button
                          type="button"
                          className="button"
                          disabled={busyId !== null}
                          onClick={() => void handleSettle()}
                        >
                          {busyId === `settle:${v.id}` ? "Saving…" : "Save settlement"}
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          disabled={busyId !== null}
                          onClick={() => setSettleId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
