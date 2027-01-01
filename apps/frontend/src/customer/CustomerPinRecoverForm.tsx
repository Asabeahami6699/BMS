import { FormEvent, useState } from "react";

type Props = {
  question: string;
  busy?: boolean;
  error?: string | null;
  onSubmit: (values: { securityAnswer: string; pin: string; confirmPin: string }) => void;
  onCancel?: () => void;
};

export function CustomerPinRecoverForm({ question, busy = false, error, onSubmit, onCancel }: Props) {
  const [securityAnswer, setSecurityAnswer] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");

  function digits(value: string): string {
    return value.replace(/\D/g, "").slice(0, 6);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSubmit({ securityAnswer, pin, confirmPin });
  }

  return (
    <form className="cust-pin" onSubmit={handleSubmit}>
      <h2>Reset PIN</h2>
      <p>{question}</p>
      <p className="cust-empty">Choose a new PIN. The old PIN cannot be used.</p>
      <label>
        <span>Answer</span>
        <input
          autoComplete="off"
          value={securityAnswer}
          onChange={(e) => setSecurityAnswer(e.target.value)}
          required
        />
      </label>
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
      {error ? <p className="cust-login__error">{error}</p> : null}
      <button type="submit" disabled={busy}>
        {busy ? "Please wait…" : "Save new PIN"}
      </button>
      {onCancel ? (
        <button type="button" className="cust-pin__cancel" onClick={onCancel}>
          Cancel
        </button>
      ) : null}
      <p className="cust-empty">If you cannot answer, visit the office for a PIN reset.</p>
    </form>
  );
}
