import { FormEvent, useState } from "react";
import {
  CUSTOMER_ACCOUNT_SECURITY_QUESTIONS,
  type CustomerAccountSecurityQuestionId
} from "@bms/shared";

type Props = {
  busy?: boolean;
  error?: string | null;
  submitLabel: string;
  askPin?: boolean;
  onSubmit: (values: {
    pin: string;
    confirmPin: string;
    securityQuestion: CustomerAccountSecurityQuestionId;
    securityAnswer: string;
  }) => void;
};

export function CustomerPinSetupForm({
  busy = false,
  error,
  submitLabel,
  askPin = true,
  onSubmit
}: Props) {
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [securityQuestion, setSecurityQuestion] =
    useState<CustomerAccountSecurityQuestionId>("birth_town");
  const [securityAnswer, setSecurityAnswer] = useState("");

  function digits(value: string): string {
    return value.replace(/\D/g, "").slice(0, 6);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSubmit({ pin, confirmPin, securityQuestion, securityAnswer });
  }

  return (
    <form className="cust-pin" onSubmit={handleSubmit}>
      <h2>{askPin ? "Set a 6-digit PIN" : "Set a security question"}</h2>
      <p>
        {askPin
          ? "Avoid sequences such as 123456. The security question is used if this PIN is locked."
          : "This question is asked if the PIN is locked after 3 wrong tries."}
      </p>
      {askPin ? (
        <>
          <label>
            <span>New 6-digit PIN</span>
            <input
              inputMode="numeric"
              autoComplete="off"
              placeholder="••••••"
              value={pin}
              onChange={(e) => setPin(digits(e.target.value))}
              required
            />
          </label>
          <label>
            <span>Confirm PIN</span>
            <input
              inputMode="numeric"
              autoComplete="off"
              placeholder="••••••"
              value={confirmPin}
              onChange={(e) => setConfirmPin(digits(e.target.value))}
              required
            />
          </label>
        </>
      ) : null}
      <label>
        <span>Security question</span>
        <select
          value={securityQuestion}
          onChange={(e) => setSecurityQuestion(e.target.value as CustomerAccountSecurityQuestionId)}
        >
          {CUSTOMER_ACCOUNT_SECURITY_QUESTIONS.map((question) => (
            <option key={question.id} value={question.id}>
              {question.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Answer</span>
        <input
          autoComplete="off"
          value={securityAnswer}
          onChange={(e) => setSecurityAnswer(e.target.value)}
          required
        />
      </label>
      {error ? <p className="cust-login__error">{error}</p> : null}
      <button type="submit" disabled={busy}>
        {busy ? "Please wait…" : submitLabel}
      </button>
    </form>
  );
}
