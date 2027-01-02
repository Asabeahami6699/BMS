import { FormEvent, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { CustomerAccountLoanRequest } from "@bms/shared";
import { CustomerPinPad } from "../CustomerPinPad";
import { customerMoney, customerWhen } from "../customerAccountFormat";
import { useCustomerAccountStore } from "../stores/customerAccountStore";
import { toUserFacingError } from "../../lib/networkError";

const PURPOSES: Array<{ id: CustomerAccountLoanRequest["loanPurpose"]; label: string }> = [
  { id: "working_capital", label: "Working capital" },
  { id: "business_expansion", label: "Business expansion" },
  { id: "education", label: "Education" },
  { id: "medical", label: "Medical" },
  { id: "home_improvement", label: "Home improvement" },
  { id: "debt_consolidation", label: "Debt consolidation" },
  { id: "equipment", label: "Equipment" },
  { id: "personal", label: "Personal" },
  { id: "other", label: "Other" }
];

const INCOME: Array<{ id: CustomerAccountLoanRequest["sourceOfIncome"]; label: string }> = [
  { id: "salary", label: "Salary" },
  { id: "business", label: "Business" },
  { id: "trading", label: "Trading" },
  { id: "farming", label: "Farming" },
  { id: "pension", label: "Pension" },
  { id: "remittance", label: "Remittance" },
  { id: "other", label: "Other" }
];

function statusLabel(status: string): string {
  if (status === "pending_approval") return "Waiting for office review";
  if (status === "approved") return "Approved · waiting for disbursement";
  if (status === "rejected") return "Declined";
  if (status === "disbursed") return "Disbursed";
  if (status === "closed") return "Closed";
  return status.replace(/_/g, " ");
}

export function CustomerAccountLoanPage() {
  const home = useCustomerAccountStore((s) => s.home);
  const portal = useCustomerAccountStore((s) => s.loanPortal);
  const submitLoan = useCustomerAccountStore((s) => s.submitLoan);
  const refreshSilent = useCustomerAccountStore((s) => s.refreshSilent);
  const [productId, setProductId] = useState("");
  const [amount, setAmount] = useState("");
  const [purpose, setPurpose] = useState<CustomerAccountLoanRequest["loanPurpose"]>("personal");
  const [purposeOther, setPurposeOther] = useState("");
  const [income, setIncome] = useState<CustomerAccountLoanRequest["sourceOfIncome"]>("business");
  const [incomeOther, setIncomeOther] = useState("");
  const [occupation, setOccupation] = useState("");
  const [monthlyIncome, setMonthlyIncome] = useState("");
  const [guarantorName, setGuarantorName] = useState("");
  const [guarantorPhone, setGuarantorPhone] = useState("");
  const [relationship, setRelationship] = useState("");
  const [guarantorOccupation, setGuarantorOccupation] = useState("");
  const [guarantorLocation, setGuarantorLocation] = useState("");
  const [pinOpen, setPinOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const selected = portal?.products.find((product) => product.id === productId) ?? portal?.products[0];
  const amountValue = Number(amount);
  const maxAmount = Math.min(
    selected?.maxAmount ?? Number.POSITIVE_INFINITY,
    portal?.suggestedMaxLoanGhs || Number.POSITIVE_INFINITY
  );
  const openLoan = portal?.applications.find((row) =>
    ["pending_approval", "approved", "disbursed"].includes(row.status)
  );

  const canSubmit = useMemo(() => {
    if (!portal?.qualified || !portal.kycReady || openLoan) return false;
    if (!selected) return false;
    if (!Number.isFinite(amountValue) || amountValue < selected.minAmount || amountValue > maxAmount) {
      return false;
    }
    if (!occupation.trim() || !(Number(monthlyIncome) > 0)) return false;
    if (purpose === "other" && !purposeOther.trim()) return false;
    if (income === "other" && !incomeOther.trim()) return false;
    return Boolean(
      guarantorName.trim() &&
        guarantorPhone.trim() &&
        relationship.trim() &&
        guarantorOccupation.trim() &&
        guarantorLocation.trim()
    );
  }, [
    amountValue,
    guarantorLocation,
    guarantorName,
    guarantorOccupation,
    guarantorPhone,
    income,
    incomeOther,
    maxAmount,
    monthlyIncome,
    occupation,
    openLoan,
    portal?.kycReady,
    portal?.qualified,
    purpose,
    purposeOther,
    relationship,
    selected
  ]);

  if (home?.loanRequestEnabled && !portal) {
    return <p className="cust-empty">Loading loan request…</p>;
  }

  if (!home?.loanRequestEnabled) {
    return (
      <div className="cust-page">
        <section className="cust-page-head">
          <p>Loans</p>
          <h1>Request a loan</h1>
        </section>
        <p className="cust-empty">Loan requests are not open on this account.</p>
        <Link to="/account/home" className="cust-withdraw__lookup">
          Back home
        </Link>
      </div>
    );
  }

  function handleReview(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!canSubmit) {
      setError("Complete the loan request before sending it.");
      return;
    }
    setPinOpen(true);
  }

  return (
    <div className="cust-page">
      <section className="cust-page-head">
        <p>Loans</p>
        <h1>Request a loan</h1>
      </section>

      {done ? <p className="cust-withdraw__done">{done}</p> : null}
      {error && !pinOpen ? <p className="cust-login__error">{error}</p> : null}

      {portal?.applications.length ? (
        <section className="cust-withdraw__card">
          <h2>Your loan requests</h2>
          <ul className="cust-loan-list">
            {portal.applications.map((row) => (
              <li key={row.id}>
                <strong>{customerMoney(row.principalAmount)}</strong>
                <span>{row.productName || "Loan"}</span>
                <small>
                  {statusLabel(row.status)} · {customerWhen(row.appliedAt)}
                </small>
                {row.rejectionReason ? <small>{row.rejectionReason}</small> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {openLoan ? (
        <p className="cust-empty">The office is handling your current loan. You will get an alert at each step.</p>
      ) : !portal?.kycReady ? (
        <p className="cust-empty">Loans need Full KYC. Visit the office to upgrade this account.</p>
      ) : !portal?.qualified ? (
        <p className="cust-empty">
          {portal?.reasons[0] || "This account does not qualify for a loan yet."}
        </p>
      ) : (
        <form className="cust-loan-form" onSubmit={handleReview}>
          <section className="cust-withdraw__card">
            <label>
              <span>Loan product</span>
              <select
                value={selected?.id ?? ""}
                onChange={(e) => setProductId(e.target.value)}
              >
                {(portal?.products ?? []).map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name} · {product.termMonths} months
                  </option>
                ))}
              </select>
            </label>
            {selected ? (
              <p className="cust-loan-hint">
                {customerMoney(selected.minAmount)} to {customerMoney(Math.min(selected.maxAmount, maxAmount))} ·{" "}
                {selected.interestRatePercent}% · {selected.repaymentFrequency}
              </p>
            ) : (
              <p className="cust-empty">No loan product is open yet. Visit the office.</p>
            )}
            <label>
              <span>Amount</span>
              <input
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
              />
            </label>
          </section>

          <section className="cust-withdraw__card">
            <label>
              <span>Purpose</span>
              <select
                value={purpose}
                onChange={(e) => setPurpose(e.target.value as CustomerAccountLoanRequest["loanPurpose"])}
              >
                {PURPOSES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {purpose === "other" ? (
              <label>
                <span>Describe the purpose</span>
                <input value={purposeOther} onChange={(e) => setPurposeOther(e.target.value)} />
              </label>
            ) : null}
            <label>
              <span>Source of income</span>
              <select
                value={income}
                onChange={(e) => setIncome(e.target.value as CustomerAccountLoanRequest["sourceOfIncome"])}
              >
                {INCOME.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {income === "other" ? (
              <label>
                <span>Describe the income</span>
                <input value={incomeOther} onChange={(e) => setIncomeOther(e.target.value)} />
              </label>
            ) : null}
            <label>
              <span>Occupation</span>
              <input value={occupation} onChange={(e) => setOccupation(e.target.value)} />
            </label>
            <label>
              <span>Monthly income</span>
              <input
                inputMode="decimal"
                value={monthlyIncome}
                onChange={(e) => setMonthlyIncome(e.target.value.replace(/[^\d.]/g, ""))}
              />
            </label>
          </section>

          <section className="cust-withdraw__card">
            <h2>Guarantor</h2>
            <label>
              <span>Full name</span>
              <input value={guarantorName} onChange={(e) => setGuarantorName(e.target.value)} />
            </label>
            <label>
              <span>Phone</span>
              <input
                inputMode="tel"
                value={guarantorPhone}
                onChange={(e) => setGuarantorPhone(e.target.value)}
              />
            </label>
            <label>
              <span>Relationship</span>
              <input value={relationship} onChange={(e) => setRelationship(e.target.value)} />
            </label>
            <label>
              <span>Occupation</span>
              <input value={guarantorOccupation} onChange={(e) => setGuarantorOccupation(e.target.value)} />
            </label>
            <label>
              <span>Location</span>
              <input value={guarantorLocation} onChange={(e) => setGuarantorLocation(e.target.value)} />
            </label>
          </section>

          <button type="submit" className="cust-withdraw__submit" disabled={!canSubmit || busy}>
            Continue with PIN
          </button>
        </form>
      )}

      {pinOpen ? (
        <div className="cust-pin-sheet">
          <CustomerPinPad
            title="Request with PIN"
            subtitle="Enter your PIN to send this loan request to the office."
            autoSubmit
            busy={busy}
            error={error}
            submitLabel="Send request"
            onSubmit={({ pin }) => {
              if (!selected) return;
              setBusy(true);
              setError(null);
              void submitLoan({
                pin,
                productId: selected.id,
                principalAmount: amountValue,
                loanPurpose: purpose,
                loanPurposeOther: purposeOther || undefined,
                sourceOfIncome: income,
                sourceOfIncomeOther: incomeOther || undefined,
                occupation: occupation.trim(),
                monthlyIncome: Number(monthlyIncome),
                guarantor: {
                  fullName: guarantorName.trim(),
                  phone: guarantorPhone.trim(),
                  relationship: relationship.trim(),
                  occupation: guarantorOccupation.trim(),
                  location: guarantorLocation.trim()
                }
              })
                .then(() => {
                  setPinOpen(false);
                  setDone("Loan request sent. The office will review it, and you will get an alert at each step.");
                  setAmount("");
                  void refreshSilent();
                })
                .catch((err) => setError(toUserFacingError(err, "Could not send loan request")))
                .finally(() => setBusy(false));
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
