import { useState } from "react";
import { CustomerAccountPassbookCarousel } from "../CustomerAccountPassbookCarousel";
import { CustomerPinPad } from "../CustomerPinPad";
import { CustomerPinRecoverForm } from "../CustomerPinRecoverForm";
import { customerAccountTypeLabel, customerMoney } from "../customerAccountFormat";
import { downloadCustomerPortalPassbook } from "../customerAccountPassbookPdf";
import { useCustomerAccountStore } from "../stores/customerAccountStore";
import { toUserFacingError } from "../../lib/networkError";

export function CustomerAccountPassbookPage() {
  const home = useCustomerAccountStore((s) => s.home);
  const passbook = useCustomerAccountStore((s) => s.passbook);
  const unlockPin = useCustomerAccountStore((s) => s.unlockPin);
  const startPinRecovery = useCustomerAccountStore((s) => s.startPinRecovery);
  const recoverPin = useCustomerAccountStore((s) => s.recoverPin);
  const susu = passbook?.susu?.passbook;
  const amountsHidden = !(passbook?.amountsVisible ?? home?.amountsVisible);
  const [pinOpen, setPinOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [recoverQuestion, setRecoverQuestion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = useCustomerAccountStore((s) => s.status);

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
      <section className="cust-page-head">
        <h1>Passbook</h1>
        <p>
          {home?.accountNumber || "Account"} · {customerAccountTypeLabel(home?.accountType)}
        </p>
      </section>

      {amountsHidden ? (
        <button type="button" className="cust-balance-banner cust-balance-banner--page" onClick={() => setPinOpen(true)}>
          Show passbook amounts
        </button>
      ) : (
        <button
          type="button"
          className="cust-download"
          disabled={downloading || !home}
          onClick={() => {
            if (!home) {
              return;
            }
            setDownloading(true);
            setError(null);
            void downloadCustomerPortalPassbook({
              home,
              susu,
              statement: passbook?.statement ?? [],
              companyName: status?.name
            })
              .catch((err) => setError(toUserFacingError(err, "Could not download passbook")))
              .finally(() => setDownloading(false));
          }}
        >
          {downloading ? "Preparing PDF…" : "Download passbook"}
        </button>
      )}
      {error && !pinOpen && !resetOpen ? <p className="cust-login__error">{error}</p> : null}

      {pinOpen ? (
        <div className="cust-pin-sheet">
          <CustomerPinPad
            title="Enter your PIN"
            subtitle="Passbook amounts will stay visible for 5 minutes."
            busy={busy}
            error={error}
            submitLabel="Show passbook"
            onSubmit={({ pin }) => {
              setBusy(true);
              setError(null);
              void unlockPin(pin, "amounts")
                .then(() => setPinOpen(false))
                .catch((err) => {
                  const message = toUserFacingError(err, "Could not unlock passbook");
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

      {susu ? (
        <CustomerAccountPassbookCarousel susu={susu} amountsHidden={amountsHidden} />
      ) : (
        <section className="cust-panel">
          <div className="cust-panel__head">
            <h2>Savings lines</h2>
          </div>
          {(passbook?.statement ?? []).length === 0 ? (
            <p className="cust-empty">No passbook lines yet.</p>
          ) : (
            <ul className="cust-txns">
              {(passbook?.statement ?? []).slice(0, 20).map((line) => (
                <li key={line.id}>
                  <span className={`cust-txn-icon cust-txn-icon--${line.entryType}`} aria-hidden>
                    {line.entryType === "credit" ? "↓" : "↑"}
                  </span>
                  <div>
                    <strong>{line.entryType === "credit" ? "Deposit" : "Withdrawal"}</strong>
                    <small>{new Date(line.createdAt).toLocaleDateString()}</small>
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
      )}
    </div>
  );
}
