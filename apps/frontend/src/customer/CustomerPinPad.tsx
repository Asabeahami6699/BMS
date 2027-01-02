import { FormEvent, useEffect, useRef, useState, type ReactNode } from "react";

type Props = {
  title: string;
  subtitle?: string;
  confirm?: boolean;
  askCurrent?: boolean;
  askCode?: boolean;
  autoSubmit?: boolean;
  busy?: boolean;
  error?: string | null;
  devCode?: string | null;
  submitLabel: string;
  layout?: "sheet" | "screen";
  onSubmit: (values: { pin: string; confirmPin: string; currentPin: string; code: string }) => void;
  onCancel?: () => void;
  footer?: ReactNode;
};

const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "back", "0", "ok"] as const;

export function CustomerPinPad({
  title,
  subtitle,
  confirm = false,
  askCurrent = false,
  askCode = false,
  autoSubmit = false,
  busy = false,
  error,
  devCode,
  submitLabel,
  layout = "sheet",
  onSubmit,
  onCancel,
  footer
}: Props) {
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [currentPin, setCurrentPin] = useState("");
  const [code, setCode] = useState("");
  const submittedPin = useRef("");
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;

  function digits(value: string): string {
    return value.replace(/\D/g, "").slice(0, 6);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSubmit({ pin, confirmPin, currentPin, code });
  }

  useEffect(() => {
    if (error) {
      setPin("");
      submittedPin.current = "";
    }
  }, [error]);

  useEffect(() => {
    if (!autoSubmit || confirm || askCurrent || askCode || busy) {
      return;
    }
    if (pin.length < 6) {
      submittedPin.current = "";
      return;
    }
    if (submittedPin.current === pin) {
      return;
    }
    submittedPin.current = pin;
    onSubmitRef.current({ pin, confirmPin, currentPin, code });
  }, [askCode, askCurrent, autoSubmit, busy, code, confirm, confirmPin, currentPin, pin]);

  useEffect(() => {
    if (layout !== "screen") {
      return;
    }
    function onKey(event: KeyboardEvent) {
      if (busy) {
        return;
      }
      if (event.key === "Escape") {
        onCancel?.();
        return;
      }
      if (event.key === "Backspace") {
        event.preventDefault();
        setPin((value) => value.slice(0, -1));
        return;
      }
      if (/^\d$/.test(event.key)) {
        setPin((value) => digits(value + event.key));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, layout, onCancel]);

  if (layout === "screen") {
    return (
      <div className="cust-pin-screen" role="dialog" aria-modal="true" aria-labelledby="cust-pin-screen-title">
        {onCancel ? (
          <button type="button" className="cust-pin-screen__close" onClick={onCancel} aria-label="Close">
            ×
          </button>
        ) : null}
        <h2 id="cust-pin-screen-title">{title}</h2>
        <div className="cust-pin-screen__dots" aria-hidden>
          {Array.from({ length: 6 }, (_, index) => (
            <span key={index} className={index < pin.length ? "is-filled" : ""} />
          ))}
        </div>
        {busy ? <p className="cust-pin-screen__status">Please wait…</p> : null}
        {error ? <p className="cust-login__error">{error}</p> : null}
        <div className="cust-pin-screen__pad">
          {PAD_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className={`cust-pin-screen__key${key === "ok" || key === "back" ? " is-action" : ""}`}
              disabled={busy || (key === "ok" && pin.length < 6)}
              onClick={() => {
                if (key === "back") {
                  setPin((value) => value.slice(0, -1));
                  return;
                }
                if (key === "ok") {
                  onSubmit({ pin, confirmPin, currentPin, code });
                  return;
                }
                setPin((value) => digits(value + key));
              }}
            >
              {key === "back" ? "←" : key === "ok" ? "Ok" : key}
            </button>
          ))}
        </div>
        {footer}
      </div>
    );
  }

  return (
    <form className="cust-pin" onSubmit={handleSubmit}>
      <h2>{title}</h2>
      {subtitle ? <p>{subtitle}</p> : null}
      {askCode ? (
        <label>
          <span>SMS code</span>
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6-digit code"
            value={code}
            onChange={(e) => setCode(digits(e.target.value))}
            required
          />
        </label>
      ) : null}
      {askCurrent ? (
        <label>
          <span>Current PIN</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            placeholder="••••••"
            value={currentPin}
            onChange={(e) => setCurrentPin(digits(e.target.value))}
            required
          />
        </label>
      ) : null}
      <label>
        <span>{confirm ? "New 6-digit PIN" : "6-digit PIN"}</span>
        <input
          inputMode="numeric"
          autoComplete="off"
          autoFocus={autoSubmit}
          placeholder="••••••"
          value={pin}
          onChange={(e) => setPin(digits(e.target.value))}
          required
        />
      </label>
      {confirm ? (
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
      ) : null}
      {devCode ? <p className="cust-empty">Local test code: {devCode}</p> : null}
      {error ? <p className="cust-login__error">{error}</p> : null}
      <button type="submit" disabled={busy}>
        {busy ? "Please wait…" : submitLabel}
      </button>
      {onCancel ? (
        <button type="button" className="cust-pin__cancel" onClick={onCancel}>
          Cancel
        </button>
      ) : null}
      {footer}
    </form>
  );
}
