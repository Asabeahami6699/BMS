import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { CustomerAccountMomoLookupResult, CustomerAccountMomoNetwork } from "@bms/shared";
import { CustomerCallOffice } from "../CustomerCallOffice";
import { CustomerPinPad } from "../CustomerPinPad";
import { customerMoney, customerWhen } from "../customerAccountFormat";
import { downloadCustomerWithdrawalReceipt } from "../customerAccountPassbookPdf";
import { useCustomerAccountStore } from "../stores/customerAccountStore";
import { toUserFacingError } from "../../lib/networkError";
import {
  detectGhanaMomoNetwork,
  isCompleteGhanaMomoPhone,
  sanitizeDigitsOnly
} from "../../lib/momoPhone";

const PROVIDERS: Array<{
  code: CustomerAccountMomoNetwork;
  name: string;
  hint: string;
  tone: string;
}> = [
  { code: "MTN", name: "MTN", hint: "MoMo", tone: "mtn" },
  { code: "VOD", name: "Telecel", hint: "Cash", tone: "telecel" },
  { code: "ATL", name: "AirtelTigo", hint: "AT Money", tone: "at" }
];

const AMOUNT_CHIPS = [50, 100, 200, 500];

function statusLabel(status: string): string {
  if (status === "pending") return "Waiting for office";
  if (status === "cs_approved" || status === "approved" || status === "bank_executed") {
    return "Approved · teller paying";
  }
  if (status === "completed") return "Paid";
  if (status === "cancelled") return "Cancelled";
  if (status === "rejected") return "Declined";
  return status.replace(/_/g, " ");
}

function providerName(code?: CustomerAccountMomoNetwork): string {
  return PROVIDERS.find((item) => item.code === code)?.name ?? "MoMo";
}

export function CustomerAccountWithdrawPage() {
  const home = useCustomerAccountStore((s) => s.home);
  const withdrawals = useCustomerAccountStore((s) => s.withdrawals);
  const lookupMomo = useCustomerAccountStore((s) => s.lookupMomo);
  const submitWithdrawal = useCustomerAccountStore((s) => s.submitWithdrawal);
  const unlockPin = useCustomerAccountStore((s) => s.unlockPin);
  const cancelWithdrawal = useCustomerAccountStore((s) => s.cancelWithdrawal);
  const status = useCustomerAccountStore((s) => s.status);

  const [mode, setMode] = useState<"next_day_cash" | "momo">("momo");
  const [amount, setAmount] = useState("");
  const [phone, setPhone] = useState("");
  const [network, setNetwork] = useState<CustomerAccountMomoNetwork | null>(null);
  const [lookup, setLookup] = useState<CustomerAccountMomoLookupResult | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const lookupKey = useRef("");
  const [pinOpen, setPinOpen] = useState(false);
  const [pinPurpose, setPinPurpose] = useState<"request" | "balance" | "cancel">("request");
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const refreshSilent = useCustomerAccountStore((s) => s.refreshSilent);
  const lastMomo =
    withdrawals.find(
      (row) => row.status === "completed" && row.fulfillmentMode === "momo" && row.momoNumber
    ) ?? withdrawals.find((row) => row.fulfillmentMode === "momo" && row.momoNumber);

  useEffect(() => {
    if (phone || !lastMomo?.momoNumber) {
      return;
    }
    setPhone(lastMomo.momoNumber);
    if (lastMomo.momoNetwork) {
      setNetwork(lastMomo.momoNetwork);
    } else {
      const detected = detectGhanaMomoNetwork(lastMomo.momoNumber);
      if (detected) {
        setNetwork(detected);
      }
    }
  }, [lastMomo?.momoNetwork, lastMomo?.momoNumber, phone]);

  const available = home?.withdrawableBalance ?? null;
  const pending = home?.pendingWithdrawal ?? null;
  const amountValue = Number(amount);
  const insufficientBalance =
    available != null && Number.isFinite(amountValue) && amountValue > 0 && amountValue > available;
  const phoneReady = isCompleteGhanaMomoPhone(phone);
  const lookupReady = Boolean(lookup && lookup.phone && (!lookup.configured || lookup.verified));

  const canReview = useMemo(() => {
    if (!home?.withdrawalEnabled || pending) return false;
    if (!Number.isFinite(amountValue) || amountValue <= 0) return false;
    if (available != null && amountValue > available) return false;
    if (mode === "momo") {
      return phoneReady && Boolean(network) && lookupReady;
    }
    return true;
  }, [amountValue, available, home?.withdrawalEnabled, lookupReady, mode, network, pending, phoneReady]);

  useEffect(() => {
    if (!pending) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshSilent();
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [pending, refreshSilent]);

  async function handleLookup() {
    if (!network || !phoneReady) {
      setError("Enter the MoMo number, then choose MTN, Telecel, or AirtelTigo.");
      return;
    }
    setLookingUp(true);
    setError(null);
    try {
      const result = await lookupMomo(phone, network);
      setLookup(result);
      if (result.configured && !result.verified) {
        setError(
          result.message ||
            "Number and provider do not match. Check the MoMo number and choose MTN, Telecel, or AirtelTigo."
        );
      }
    } catch (err) {
      setLookup(null);
      const message = toUserFacingError(
        err,
        "Number and provider do not match. Check the MoMo number and provider."
      );
      setError(
        /resolve account name|check parameters|enter the account name manually/i.test(message)
          ? "Number and provider do not match. Check the MoMo number and choose MTN, Telecel, or AirtelTigo."
          : message
      );
    } finally {
      setLookingUp(false);
    }
  }

  useEffect(() => {
    if (mode !== "momo" || !phoneReady || !network) {
      lookupKey.current = "";
      return;
    }
    const key = `${phone}:${network}`;
    if (lookupKey.current === key) {
      return;
    }
    lookupKey.current = key;
    void handleLookup();
  }, [mode, network, phone, phoneReady]);

  if (!home) {
    return <p className="cust-empty">Account details are not available.</p>;
  }
  const accountName = home.fullName;

  if (!home.withdrawalEnabled) {
    return (
      <div className="cust-page">
        <section className="cust-panel">
          <h2>Withdraw</h2>
          <p className="cust-empty">This company has not turned on customer-app withdrawals yet.</p>
          <Link to="/account/home">Back to home</Link>
        </section>
      </div>
    );
  }

  async function handleSubmit(pin: string) {
    setBusy(true);
    setError(null);
    try {
      const created = await submitWithdrawal({
        pin,
        amount: amountValue,
        fulfillmentMode: mode,
        momoNumber: mode === "momo" ? phone : undefined,
        momoNetwork: mode === "momo" ? network ?? undefined : undefined,
        momoAccountName: mode === "momo" ? lookup?.accountName ?? accountName : undefined
      });
      setPinOpen(false);
      setReviewing(false);
      setDone(
        created.fulfillmentMode === "momo"
          ? "Request sent. The office will approve it, then send the MoMo."
          : "Request sent. After approval, collect cash at the branch."
      );
      setAmount("");
      setLookup(null);
      setPhone("");
    } catch (err) {
      setError(toUserFacingError(err, "Could not submit withdrawal"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cust-page cust-withdraw">
      <section className="cust-withdraw__hero">
        <p>Withdraw</p>
        <h1>Move money out</h1>
        <small>
          Available {home.balanceVisible ? customerMoney(home.withdrawableBalance) : "after you show your balance"}
        </small>
        {!home.balanceVisible ? (
          <button
            type="button"
            className="cust-withdraw__unlock"
            onClick={() => {
              setPinPurpose("balance");
              setPinOpen(true);
              setError(null);
            }}
          >
            Show available amount
          </button>
        ) : null}
        <CustomerCallOffice />
      </section>

      {pending ? (
        <section className="cust-withdraw__hold">
          <strong>Request in progress</strong>
          <p>
            {home.balanceVisible ? `${customerMoney(pending.amount)} · ` : ""}
            {pending.fulfillmentMode === "momo" ? "MoMo" : "Cash at branch"} · {statusLabel(pending.status)}
          </p>
          {pending.fulfillmentMode === "next_day_cash" ? (
            <p>
              Collect cash at {home.branchName || "the branch"}
              {home.officeAddress ? ` · ${home.officeAddress}` : ""}.
            </p>
          ) : null}
          {pending.status === "pending" ? (
            <button
              type="button"
              className="cust-withdraw__lookup"
              onClick={() => {
                setPinPurpose("cancel");
                setPinOpen(true);
                setError(null);
              }}
            >
              Cancel request
            </button>
          ) : null}
          <CustomerCallOffice />
        </section>
      ) : null}

      {done ? <p className="cust-withdraw__done">{done}</p> : null}

      {reviewing ? (
        <section className="cust-withdraw__card cust-withdraw__review">
          <p className="cust-withdraw__label">Review</p>
          <strong>{customerMoney(amountValue)}</strong>
          <span>{mode === "momo" ? "MoMo" : "Cash at the branch"}</span>
          {mode === "momo" ? (
            <>
              <span>
                {providerName(network ?? undefined)} · {phone}
              </span>
              <span>{lookup?.accountName || accountName}</span>
            </>
          ) : (
            <span>
              Collect cash at {home.branchName || "the branch"}
              {home.officeAddress ? ` · ${home.officeAddress}` : ""} after approval.
            </span>
          )}
          <button
            type="button"
            className="cust-withdraw__submit"
            disabled={busy}
            onClick={() => {
              setPinPurpose("request");
              setError(null);
              setPinOpen(true);
            }}
          >
            Request
          </button>
          <button
            type="button"
            className="cust-withdraw__lookup"
            onClick={() => {
              setReviewing(false);
              setError(null);
            }}
          >
            Edit details
          </button>
        </section>
      ) : (
        <>
      <section className="cust-withdraw__modes" aria-label="Withdrawal method">
        <button
          type="button"
          className={`cust-withdraw__mode${mode === "momo" ? " is-active" : ""}`}
          onClick={() => {
            setMode("momo");
            setError(null);
          }}
        >
          <span>MoMo</span>
          <small>MTN, Telecel, AirtelTigo</small>
        </button>
        <button
          type="button"
          className={`cust-withdraw__mode${mode === "next_day_cash" ? " is-active" : ""}`}
          onClick={() => {
            setMode("next_day_cash");
            setError(null);
          }}
        >
          <span>Cash</span>
          <small>Collect at the branch</small>
        </button>
      </section>

      <section className="cust-withdraw__card">
        <label>
          <span>Amount</span>
          <input
            inputMode="decimal"
            placeholder="0.00"
            value={amount}
            aria-invalid={insufficientBalance}
            className={insufficientBalance ? "is-insufficient" : undefined}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
          />
          {insufficientBalance ? <small className="cust-withdraw__insufficient">Insufficient balance</small> : null}
        </label>
        <div className="cust-withdraw__chips">
          {AMOUNT_CHIPS.map((chip) => (
            <button key={chip} type="button" onClick={() => setAmount(String(chip))}>
              {chip}
            </button>
          ))}
          {available != null ? (
            <button type="button" onClick={() => setAmount(String(available))}>
              All
            </button>
          ) : null}
        </div>
      </section>

      {mode === "momo" ? (
        <section className="cust-withdraw__card">
          <label>
            <span>MoMo number</span>
            <input
              inputMode="tel"
              placeholder="0244123456"
              value={phone}
              onChange={(e) => {
                const next = sanitizeDigitsOnly(e.target.value, 12);
                setPhone(next);
                setLookup(null);
                const detected = detectGhanaMomoNetwork(next);
                if (detected) {
                  setNetwork(detected);
                }
              }}
            />
          </label>
          <p className="cust-withdraw__label">Provider</p>
          <div className="cust-withdraw__providers">
            {PROVIDERS.map((provider) => (
              <button
                key={provider.code}
                type="button"
                className={`cust-provider cust-provider--${provider.tone}${
                  network === provider.code ? " is-active" : ""
                }`}
                onClick={() => {
                  setNetwork(provider.code);
                  setLookup(null);
                }}
              >
                <strong>{provider.name}</strong>
                <small>{provider.hint}</small>
              </button>
            ))}
          </div>
          {lookingUp ? <p className="cust-withdraw__note">Looking up the MoMo name…</p> : null}
          {!lookingUp && error && phoneReady && network && !lookup ? (
            <button
              type="button"
              className="cust-withdraw__lookup"
              onClick={() => {
                lookupKey.current = "";
                void handleLookup();
              }}
            >
              Look up again
            </button>
          ) : null}
          {lookup ? (
            <div className={`cust-withdraw__name${lookup.verified || !lookup.configured ? " is-ok" : ""}`}>
              <small>{lookup.verified ? "Verified name" : "Account name"}</small>
              <strong>{lookup.accountName || accountName}</strong>
              <span>
                {providerName(lookup.network)} · {lookup.phone}
              </span>
              {!lookup.configured ? (
                <em>Automatic lookup is offline. The office will confirm this name before paying.</em>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : (
        <section className="cust-withdraw__card">
          <p className="cust-withdraw__note">
            Cash stays at {home.branchName || "the branch"}
            {home.officeAddress ? ` (${home.officeAddress})` : ""}. After the office approves and the
            teller pays, you collect it in person.
          </p>
        </section>
      )}

      {error && !pinOpen ? <p className="cust-login__error">{error}</p> : null}

      <button
        type="button"
        className="cust-withdraw__submit"
        disabled={!canReview || busy}
        onClick={() => {
          setError(null);
          setReviewing(true);
        }}
      >
        Review
      </button>
        </>
      )}

      <section className="cust-panel">
        <div className="cust-panel__head">
          <h2>Your requests</h2>
          <button
            type="button"
            className="cust-withdraw__check"
            disabled={checkingStatus}
            onClick={() => {
              setCheckingStatus(true);
              void refreshSilent().finally(() => setCheckingStatus(false));
            }}
          >
            {checkingStatus ? "Checking…" : "Check status"}
          </button>
        </div>
        {withdrawals.length === 0 ? (
          <p className="cust-empty">No withdrawal requests yet.</p>
        ) : (
          <ul className="cust-withdraw__list">
            {withdrawals.map((row) => (
              <li key={row.id}>
                <div>
                  <strong>{customerMoney(row.amount)}</strong>
                  <small>
                    {row.fulfillmentMode === "momo"
                      ? `${providerName(row.momoNetwork)} · ${row.momoAccountName ?? row.momoNumber ?? "MoMo"}`
                      : "Cash at branch"}
                  </small>
                  <small>{customerWhen(row.requestedAt)}</small>
                  {row.status === "rejected" && row.rejectedReason ? (
                    <small>Reason: {row.rejectedReason}</small>
                  ) : null}
                  {row.status === "completed" && row.fulfillmentMode === "next_day_cash" ? (
                    <small>Collect at {home.branchName || "the branch"}.</small>
                  ) : null}
                  {row.status === "completed" && row.fulfillmentMode === "momo" ? (
                    <small>If the money has not arrived within 10 minutes, call the office.</small>
                  ) : null}
                </div>
                <div className="cust-withdraw__actions">
                  <span className={`cust-withdraw__status is-${row.status}`}>{statusLabel(row.status)}</span>
                  {row.status === "completed" ? (
                    <button type="button" className="cust-withdraw__check" onClick={() => setReceiptId(row.id)}>
                      Receipt
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {receiptId ? (
        <section className="cust-panel cust-receipt">
          {(() => {
            const receipt = withdrawals.find((row) => row.id === receiptId);
            if (!receipt) {
              return <p className="cust-empty">That receipt is no longer on this account.</p>;
            }
            return (
              <>
                <h2>Withdrawal receipt</h2>
                <p>{customerMoney(receipt.amount)}</p>
                <p>
                  {receipt.fulfillmentMode === "momo"
                    ? `${providerName(receipt.momoNetwork)} · ${receipt.momoAccountName ?? receipt.momoNumber ?? "MoMo"}`
                    : `Cash at ${home.branchName || "the branch"}`}
                </p>
                <p>Requested {customerWhen(receipt.requestedAt)}</p>
                <p>Paid {receipt.paidAt ? customerWhen(receipt.paidAt) : "by the office"}</p>
                <button
                  type="button"
                  className="cust-withdraw__submit"
                  onClick={() => {
                    void downloadCustomerWithdrawalReceipt({
                      home,
                      companyName: status?.name,
                      amount: receipt.amount,
                      fulfillmentMode: receipt.fulfillmentMode,
                      momoAccountName: receipt.momoAccountName,
                      momoNumber: receipt.momoNumber,
                      paidAt: receipt.paidAt,
                      requestedAt: receipt.requestedAt,
                      branchName: home.branchName
                    });
                  }}
                >
                  Download receipt
                </button>
                <button type="button" className="cust-withdraw__lookup" onClick={() => setReceiptId(null)}>
                  Close
                </button>
              </>
            );
          })()}
        </section>
      ) : null}

      {pinOpen ? (
        <div className="cust-pin-sheet">
          <CustomerPinPad
            title={
              pinPurpose === "cancel"
                ? "Cancel with PIN"
                : pinPurpose === "request"
                  ? "Request with PIN"
                  : "Enter your PIN"
            }
            subtitle={
              pinPurpose === "cancel"
                ? "Enter your PIN to cancel this waiting request."
                : pinPurpose === "request"
                  ? "Enter your PIN to send this withdrawal request."
                  : "Your available amount will show for 1 minute."
            }
            autoSubmit
            busy={busy}
            error={error}
            submitLabel={pinPurpose === "cancel" ? "Cancel" : pinPurpose === "request" ? "Request" : "Continue"}
            onSubmit={({ pin }) => {
              if (pinPurpose === "cancel" && pending) {
                setBusy(true);
                setError(null);
                void cancelWithdrawal(pending.id, pin)
                  .then(() => {
                    setPinOpen(false);
                    setDone("Request cancelled. You can send a new withdrawal.");
                  })
                  .catch((err) => setError(toUserFacingError(err, "Could not cancel withdrawal")))
                  .finally(() => setBusy(false));
                return;
              }
              if (pinPurpose === "balance") {
                setBusy(true);
                setError(null);
                void unlockPin(pin, "balance")
                  .then(() => setPinOpen(false))
                  .catch((err) => setError(toUserFacingError(err, "Could not unlock balance")))
                  .finally(() => setBusy(false));
                return;
              }
              void handleSubmit(pin);
            }}
            onCancel={() => {
              setPinOpen(false);
              setError(null);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
