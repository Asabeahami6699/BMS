import { useMemo, useState } from "react";
import { CustomerPinPad } from "../CustomerPinPad";
import { CustomerPinRecoverForm } from "../CustomerPinRecoverForm";
import { customerActivityLabel, customerMoney, customerWhen } from "../customerAccountFormat";
import { downloadCustomerPortalStatement } from "../customerAccountStatementPdf";
import { useCustomerAccountStore } from "../stores/customerAccountStore";
import { toUserFacingError } from "../../lib/networkError";

type Filter = "7d" | "30d" | "all" | "custom";
type KindFilter = "all" | "credit" | "debit";

function isoLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function startOfLocalDay(isoDate: string): number {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(year!, month! - 1, day!, 0, 0, 0, 0).getTime();
}

function endOfLocalDay(isoDate: string): number {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(year!, month! - 1, day!, 23, 59, 59, 999).getTime();
}

function rangeForChip(filter: Exclude<Filter, "custom">): { fromDate: string; toDate: string } {
  const today = isoLocalDate(new Date());
  if (filter === "all") {
    return { fromDate: "", toDate: "" };
  }
  const days = filter === "7d" ? 7 : 30;
  const from = new Date();
  from.setDate(from.getDate() - days);
  return { fromDate: isoLocalDate(from), toDate: today };
}

export function CustomerAccountStatementPage() {
  const home = useCustomerAccountStore((s) => s.home);
  const status = useCustomerAccountStore((s) => s.status);
  const statement = useCustomerAccountStore((s) => s.statement);
  const unlockPin = useCustomerAccountStore((s) => s.unlockPin);
  const startPinRecovery = useCustomerAccountStore((s) => s.startPinRecovery);
  const recoverPin = useCustomerAccountStore((s) => s.recoverPin);
  const initialRange = rangeForChip("30d");
  const [filter, setFilter] = useState<Filter>("30d");
  const [kind, setKind] = useState<KindFilter>("all");
  const [fromDate, setFromDate] = useState(initialRange.fromDate);
  const [toDate, setToDate] = useState(initialRange.toDate);
  const [pinOpen, setPinOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [recoverQuestion, setRecoverQuestion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  async function beginRecovery() {
    setBusy(true);
    setError(null);
    try {
      const result = await startPinRecovery();
      setRecoverQuestion(result.question);
      setResetOpen(true);
    } catch (err) {
      setError(toUserFacingError(err, "Visit the office to reset this PIN."));
      setResetOpen(true);
    } finally {
      setBusy(false);
    }
  }

  const amountsHidden = !home?.amountsVisible;
  const today = isoLocalDate(new Date());

  const rows = useMemo(() => {
    const fromMs = fromDate ? startOfLocalDay(fromDate) : null;
    const toMs = toDate ? endOfLocalDay(toDate) : null;
    if (fromMs == null && toMs == null) {
      return statement;
    }
    return statement.filter((line) => {
      const time = new Date(line.createdAt).getTime();
      if (Number.isNaN(time)) {
        return false;
      }
      if (fromMs != null && time < fromMs) {
        return false;
      }
      if (toMs != null && time > toMs) {
        return false;
      }
      return true;
    }).filter((line) => kind === "all" || line.entryType === kind);
  }, [fromDate, kind, statement, toDate]);

  function applyChip(next: Exclude<Filter, "custom">) {
    const range = rangeForChip(next);
    setFilter(next);
    setFromDate(range.fromDate);
    setToDate(range.toDate);
  }

  function applyFromDate(value: string) {
    setFilter("custom");
    setFromDate(value);
    if (value && toDate && value > toDate) {
      setToDate(value);
    }
  }

  function applyToDate(value: string) {
    setFilter("custom");
    setToDate(value);
    if (value && fromDate && value < fromDate) {
      setFromDate(value);
    }
  }

  async function handleDownload() {
    if (!home) {
      return;
    }
    if (amountsHidden) {
      setPinOpen(true);
      return;
    }
    setDownloadError(null);
    setDownloading(true);
    try {
      await downloadCustomerPortalStatement({
        home,
        statement: rows,
        companyName: status?.name,
        logoUrl: status?.logoUrl,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined
      });
    } catch (err) {
      setDownloadError(toUserFacingError(err, "Could not download statement"));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="cust-page">
      <section className="cust-page-head">
        <h1>Statement</h1>
        <p>Balance {customerMoney(home?.accountBalance, !home?.balanceVisible)}</p>
      </section>

      <div className="cust-filters" role="tablist" aria-label="Statement period">
        {(
          [
            ["7d", "7 days"],
            ["30d", "30 days"],
            ["all", "All"]
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            className={filter === id ? "is-active" : undefined}
            onClick={() => applyChip(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="cust-filters" role="tablist" aria-label="Statement type">
        {(
          [
            ["all", "All"],
            ["credit", "Deposit"],
            ["debit", "Withdrawal"]
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={kind === id}
            className={kind === id ? "is-active" : undefined}
            onClick={() => setKind(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="cust-date-range">
        <label>
          <span>From</span>
          <input
            type="date"
            value={fromDate}
            max={toDate || today}
            onChange={(event) => applyFromDate(event.target.value)}
          />
        </label>
        <label>
          <span>To</span>
          <input
            type="date"
            value={toDate}
            min={fromDate || undefined}
            max={today}
            onChange={(event) => applyToDate(event.target.value)}
          />
        </label>
      </div>

      {amountsHidden ? (
        <button type="button" className="cust-balance-banner cust-balance-banner--page" onClick={() => setPinOpen(true)}>
          Show statement amounts
        </button>
      ) : (
        <button type="button" className="cust-download" onClick={() => void handleDownload()} disabled={downloading}>
          {downloading ? "Preparing PDF…" : "Download statement"}
        </button>
      )}
      {downloadError ? <p className="cust-login__error">{downloadError}</p> : null}

      {pinOpen ? (
        <div className="cust-pin-sheet">
          <CustomerPinPad
            title="Enter your PIN"
            subtitle="Statement amounts will stay visible for 5 minutes."
            busy={busy}
            error={error}
            submitLabel="Show statement"
            onSubmit={({ pin }) => {
              setBusy(true);
              setError(null);
              void unlockPin(pin, "amounts")
                .then(() => setPinOpen(false))
                .catch((err) => {
                  const message = toUserFacingError(err, "Could not unlock statement");
                  setError(message);
                  if (/locked/i.test(message)) {
                    setPinOpen(false);
                    void beginRecovery();
                  }
                })
                .finally(() => setBusy(false));
            }}
            onCancel={() => {
              setPinOpen(false);
              setError(null);
            }}
            footer={
              <button
                type="button"
                className="cust-pin__cancel"
                onClick={() => {
                  setPinOpen(false);
                  void beginRecovery();
                }}
              >
                Forgot PIN?
              </button>
            }
          />
        </div>
      ) : null}

      {resetOpen ? (
        <div className="cust-pin-sheet">
          {recoverQuestion ? (
            <CustomerPinRecoverForm
              question={recoverQuestion}
              busy={busy}
              error={error}
              onSubmit={({ securityAnswer, pin, confirmPin }) => {
                setBusy(true);
                setError(null);
                void recoverPin(securityAnswer, pin, confirmPin)
                  .then(() => {
                    setResetOpen(false);
                    setRecoverQuestion(null);
                  })
                  .catch((err) => setError(toUserFacingError(err, "Could not reset PIN")))
                  .finally(() => setBusy(false));
              }}
              onCancel={() => {
                setResetOpen(false);
                setRecoverQuestion(null);
                setError(null);
              }}
            />
          ) : (
            <div className="cust-pin">
              <h2>PIN reset</h2>
              <p>{error || "Visit the office to reset this PIN."}</p>
              <button
                type="button"
                className="cust-pin__cancel"
                onClick={() => {
                  setResetOpen(false);
                  setError(null);
                }}
              >
                Close
              </button>
            </div>
          )}
        </div>
      ) : null}

      <section className="cust-panel">
        {rows.length === 0 ? (
          <p className="cust-empty">No transactions in this period.</p>
        ) : (
          <ul className="cust-txns">
            {rows.map((line) => (
              <li key={line.id}>
                <span className={`cust-txn-icon cust-txn-icon--${line.entryType}`} aria-hidden>
                  {line.entryType === "credit" ? "↓" : "↑"}
                </span>
                <div>
                  <strong>{customerActivityLabel(line.reason, line.entryType)}</strong>
                  <small>
                    {customerWhen(line.createdAt)}
                    {line.reversalStatus === "reversed" ? " · Reversed" : ""}
                  </small>
                  <small>Balance after {customerMoney(line.balanceAfter, amountsHidden)}</small>
                </div>
                <b className={line.entryType === "credit" ? "is-in" : "is-out"}>
                  {amountsHidden
                    ? "GHS ••••••"
                    : `${line.entryType === "credit" ? "+" : "−"}${customerMoney(line.amount)}`}
                </b>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
