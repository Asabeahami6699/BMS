import { useState } from "react";
import { usePwaInstall } from "../pwa/usePwaInstall";

const DISMISS_KEY = "bms.customer-app.install-dismissed";

export function readCustomerInstallDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeCustomerInstallDismissed(): void {
  try {
    localStorage.setItem(DISMISS_KEY, "1");
  } catch {
    // ignore storage failures
  }
}

function isChromeBrowser(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return /Chrome|Chromium|Edg/i.test(navigator.userAgent) && !/OPR|Opera/i.test(navigator.userAgent);
}

type Props = {
  companyName: string;
  open: boolean;
  onClose: () => void;
};

export function CustomerInstallPrompt({ companyName, open, onClose }: Props) {
  const { canInstall, installed, isIos, promptInstall } = usePwaInstall();
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  if (!open || installed) {
    return null;
  }

  const handleInstall = async () => {
    if (canInstall) {
      setBusy(true);
      try {
        const outcome = await promptInstall();
        if (outcome === "accepted") {
          onClose();
        }
      } finally {
        setBusy(false);
      }
      return;
    }
    if (isIos) {
      setHint("On iPhone or iPad, tap Share, then Add to Home Screen.");
      return;
    }
    if (isChromeBrowser()) {
      setHint("In Chrome, open the menu (⋮), then Install app or Add to Home screen.");
      return;
    }
    setHint("Open your browser menu and choose Install app or Add to Home Screen.");
  };

  return (
    <div className="cust-install-sheet" role="dialog" aria-modal="true" aria-labelledby="cust-install-title">
      <div className="cust-install">
        <p className="cust-install__kicker">{companyName}</p>
        <h2 id="cust-install-title">Install the customer app</h2>
        <p>
          Add this app to your home screen. The next time you open it, it goes straight to your
          customer account so you can sign in with your phone and PIN.
        </p>
        {hint ? <p className="cust-install__hint">{hint}</p> : null}
        <button type="button" className="cust-install__primary" disabled={busy} onClick={() => void handleInstall()}>
          {busy ? "Installing…" : "Install app"}
        </button>
        <button
          type="button"
          className="cust-install__later"
          onClick={() => {
            writeCustomerInstallDismissed();
            onClose();
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
