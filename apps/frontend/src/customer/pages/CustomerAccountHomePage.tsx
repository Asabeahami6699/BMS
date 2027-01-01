import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CustomerPinPad } from "../CustomerPinPad";
import { CustomerPinRecoverForm } from "../CustomerPinRecoverForm";
import {
  customerAccountTypeLabel,
  customerActivityLabel,
  customerMoney,
  customerWhen
} from "../customerAccountFormat";
import { CustomerAccountLoader } from "../CustomerAccountLoader";
import { useCustomerAccountStore } from "../stores/customerAccountStore";
import { toUserFacingError } from "../../lib/networkError";

export function CustomerAccountHomePage() {
  const home = useCustomerAccountStore((s) => s.home);
  const status = useCustomerAccountStore((s) => s.status);
  const statement = useCustomerAccountStore((s) => s.statement);
  const loading = useCustomerAccountStore((s) => s.loading);
  const unlockPin = useCustomerAccountStore((s) => s.unlockPin);
  const hideBalance = useCustomerAccountStore((s) => s.hideBalance);
  const startPinRecovery = useCustomerAccountStore((s) => s.startPinRecovery);
  const recoverPin = useCustomerAccountStore((s) => s.recoverPin);
  const [pinOpen, setPinOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [recoverQuestion, setRecoverQuestion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!home?.balanceVisible || !home.balanceUnlockExpiresAt) {
      return;
    }
    const wait = Math.max(0, new Date(home.balanceUnlockExpiresAt).getTime() - Date.now());
    const timer = window.setTimeout(() => {
      void hideBalance();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [hideBalance, home?.balanceUnlockExpiresAt, home?.balanceVisible]);

  useEffect(() => {
    function onHide() {
      if (document.visibilityState === "hidden" && home?.balanceVisible) {
        void hideBalance();
      }
    }
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [hideBalance, home?.balanceVisible]);

  if (!home) {
    return loading ? (
      <CustomerAccountLoader logoUrl={status?.logoUrl} companyName={status?.name || "Account"} />
    ) : (
      <p className="cust-empty">Account details are not available.</p>
    );
  }

  const hidden = !home.balanceVisible;
  const locked = Math.max(0, (home.accountBalance ?? 0) - (home.withdrawableBalance ?? 0));
  const amountsHidden = !home.amountsVisible;

  async function handleUnlock(pin: string) {
    setBusy(true);
    setError(null);
    try {
      await unlockPin(pin, "balance");
      setPinOpen(false);
    } catch (err) {
      const message = toUserFacingError(err, "Could not unlock balance");
      setError(message);
      if (/locked/i.test(message)) {
        setPinOpen(false);
        void beginRecovery();
      }
    } finally {
      setBusy(false);
    }
  }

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

  return (
    <div className="cust-page">
      <section className="cust-hero">
        <p className="cust-hero__label">My accounts</p>
        <div className="cust-balance-card">
          <div className="cust-balance-card__acct">
            <strong>{customerAccountTypeLabel(home.accountType)} Account</strong>
            <span>{home.accountNumber || "Pending account"}</span>
          </div>
          <div className="cust-balance-card__top">
            <span>Available balance</span>
            {hidden ? null : (
              <button type="button" onClick={() => void hideBalance()}>
                Hide
              </button>
            )}
          </div>
          <strong className="cust-balance-card__amount">{customerMoney(home.accountBalance, hidden)}</strong>
          <div className="cust-balance-card__row">
            <span>Withdrawable {customerMoney(home.withdrawableBalance, hidden)}</span>
            {!hidden && locked > 0 ? <span>Locked {customerMoney(locked)}</span> : null}
          </div>
          {hidden ? (
            <button type="button" className="cust-balance-card__show" onClick={() => setPinOpen(true)}>
              Show my balance
            </button>
          ) : null}
        </div>
      </section>

      {pinOpen ? (
        <div className="cust-pin-sheet">
          <CustomerPinPad
            title="Enter your PIN"
            subtitle="Your balance will show for 30 seconds."
            busy={busy}
            error={error}
            submitLabel="Show balance"
            onSubmit={({ pin }) => void handleUnlock(pin)}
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

      <section className="cust-quick" aria-label="Account shortcuts">
        <Link to="/account/statement" className="cust-quick__item">
          <span aria-hidden>☰</span>
          Statement
        </Link>
        <Link to="/account/passbook" className="cust-quick__item">
          <span aria-hidden>▤</span>
          Passbook
        </Link>
      </section>

      <section className="cust-panel">
        <div className="cust-panel__head">
          <h2>Recent activity</h2>
          <Link to="/account/statement">See all</Link>
        </div>
        {amountsHidden ? (
          <button type="button" className="cust-balance-banner cust-balance-banner--page" onClick={() => setPinOpen(true)}>
            Show amounts
          </button>
        ) : null}
        {statement.length === 0 ? (
          <p className="cust-empty">No transactions yet.</p>
        ) : (
          <ul className="cust-txns">
            {statement.slice(0, 6).map((line) => (
              <li key={line.id}>
                <span className={`cust-txn-icon cust-txn-icon--${line.entryType}`} aria-hidden>
                  {line.entryType === "credit" ? "↓" : "↑"}
                </span>
                <div>
                  <strong>{customerActivityLabel(line.reason, line.entryType)}</strong>
                  <small>{customerWhen(line.createdAt)}</small>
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
