import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CustomerAccountBalanceCarousel } from "../CustomerAccountBalanceCarousel";
import { CustomerPinPad } from "../CustomerPinPad";
import { CustomerPinRecoverForm } from "../CustomerPinRecoverForm";
import {
  customerActivityLabel,
  customerMoney,
  customerWhen
} from "../customerAccountFormat";
import { CustomerAccountLoader } from "../CustomerAccountLoader";
import { useCustomerAccountStore } from "../stores/customerAccountStore";
import { toUserFacingError } from "../../lib/networkError";

export function CustomerAccountHomePage() {
  const home = useCustomerAccountStore((s) => s.home);
  const refreshSilent = useCustomerAccountStore((s) => s.refreshSilent);
  const status = useCustomerAccountStore((s) => s.status);
  const statement = useCustomerAccountStore((s) => s.statement);
  const loading = useCustomerAccountStore((s) => s.loading);
  const unlockPin = useCustomerAccountStore((s) => s.unlockPin);
  const hideBalance = useCustomerAccountStore((s) => s.hideBalance);
  const switchAccount = useCustomerAccountStore((s) => s.switchAccount);
  const startPinRecovery = useCustomerAccountStore((s) => s.startPinRecovery);
  const recoverPin = useCustomerAccountStore((s) => s.recoverPin);
  const [pinOpen, setPinOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [recoverQuestion, setRecoverQuestion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingSwitchRef = useRef<Promise<void> | null>(null);

  function beginSwitch(customerId: string) {
    setSwitching(true);
    setError(null);
    const task = switchAccount(customerId)
      .catch((err) => {
        setError(toUserFacingError(err, "Could not switch account"));
        throw err;
      })
      .finally(() => {
        setSwitching(false);
        if (pendingSwitchRef.current === task) {
          pendingSwitchRef.current = null;
        }
      });
    pendingSwitchRef.current = task;
    return task;
  }

  useEffect(() => {
    if (home?.accountType !== "meba_daakye") {
      return;
    }
    const next = (home.linkedAccounts ?? []).find((account) => account.accountType !== "meba_daakye");
    if (next) {
      void switchAccount(next.id);
    }
  }, [home?.accountType, home?.linkedAccounts, switchAccount]);

  useEffect(() => {
    if (!home?.pendingWithdrawal) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshSilent();
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [home?.pendingWithdrawal, refreshSilent]);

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
  const amountsHidden = !home.amountsVisible;

  async function handleUnlock(pin: string) {
    setBusy(true);
    setError(null);
    try {
      if (pendingSwitchRef.current) {
        await pendingSwitchRef.current;
      }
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
        <CustomerAccountBalanceCarousel
          home={home}
          switching={switching}
          onShowBalance={(customerId) => {
            setPinOpen(true);
            if (customerId && customerId !== home.id) {
              void beginSwitch(customerId);
            }
          }}
          onHideBalance={() => void hideBalance()}
          onSwitchAccount={(customerId) => {
            void beginSwitch(customerId);
          }}
        />
      </section>

      {pinOpen ? (
        <CustomerPinPad
          layout="screen"
          title="Please enter current PIN to continue"
          autoSubmit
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
              className="cust-pin-screen__forgot"
              onClick={() => {
                setPinOpen(false);
                void beginRecovery();
              }}
            >
              Forgot?
            </button>
          }
        />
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

      {error && !pinOpen && !resetOpen ? <p className="cust-login__error">{error}</p> : null}

      {home.pendingWithdrawal ? (
        <Link to="/account/withdraw" className="cust-withdraw-banner">
          <strong>
            {home.pendingWithdrawal.status === "pending"
              ? "Withdrawal in progress"
              : home.pendingWithdrawal.status === "completed"
                ? "Withdrawal paid"
                : "Withdrawal approved"}
          </strong>
          <span>
            {hidden ? "" : `${customerMoney(home.pendingWithdrawal.amount)} · `}
            {home.pendingWithdrawal.fulfillmentMode === "momo" ? "MoMo" : "Cash at branch"}
            {" · "}
            {home.pendingWithdrawal.status === "pending"
              ? "Waiting for office"
              : home.pendingWithdrawal.status === "completed"
                ? "Paid"
                : "Teller paying"}
          </span>
        </Link>
      ) : null}

      <section className="cust-quick" aria-label="Account shortcuts">
        {home.withdrawalEnabled ? (
          <Link to="/account/withdraw" className="cust-quick__item cust-quick__item--withdraw">
            <span aria-hidden>↗</span>
            Withdraw
          </Link>
        ) : null}
        {home.loanRequestEnabled ? (
          <Link to="/account/loan" className="cust-quick__item cust-quick__item--loan">
            <span aria-hidden>₵</span>
            {home.pendingLoan ? "Loan status" : "Request loan"}
          </Link>
        ) : null}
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
