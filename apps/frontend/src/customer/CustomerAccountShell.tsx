import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import type { CustomerAccountHome } from "@bms/shared";
import { toUserFacingError } from "../lib/networkError";
import { CustomerPinPad } from "./CustomerPinPad";
import { CustomerPinRecoverForm } from "./CustomerPinRecoverForm";
import { customerAccountTypeLabel, customerInitials, customerWhen } from "./customerAccountFormat";
import { CustomerCallOffice } from "./CustomerCallOffice";
import { CustomerPullToRefresh } from "./CustomerPullToRefresh";
import { useCustomerAccountStore } from "./stores/customerAccountStore";
import { usePwaInstall } from "../pwa/usePwaInstall";

type Props = {
  companyName: string;
  logoUrl?: string;
  brandStyle?: CSSProperties;
  home: CustomerAccountHome;
  onRefresh: () => void;
  refreshing: boolean;
  onLogout: () => void;
  onInstall: () => void;
  children: ReactNode;
};

export function CustomerAccountShell({
  companyName,
  logoUrl,
  brandStyle,
  home,
  onRefresh,
  refreshing,
  onLogout,
  onInstall,
  children
}: Props) {
  const { installed } = usePwaInstall();
  const [menuOpen, setMenuOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [pinMode, setPinMode] = useState<"change" | "reset" | null>(null);
  const [recoverQuestion, setRecoverQuestion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const location = useLocation();
  const hideAmounts = useCustomerAccountStore((s) => s.hideAmounts);
  const refreshSilent = useCustomerAccountStore((s) => s.refreshSilent);
  const changePin = useCustomerAccountStore((s) => s.changePin);
  const startPinRecovery = useCustomerAccountStore((s) => s.startPinRecovery);
  const recoverPin = useCustomerAccountStore((s) => s.recoverPin);
  const switchAccount = useCustomerAccountStore((s) => s.switchAccount);
  const linkedAccounts = (home.linkedAccounts ?? []).filter((account) => account.accountType !== "meba_daakye");
  const canSwitch = linkedAccounts.length > 1;

  useEffect(() => {
    window.scrollTo(0, 0);
    setMenuOpen(false);
    setDetailsOpen(false);
    setSwitchOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!home.amountsVisible || !home.amountsUnlockExpiresAt) {
      return;
    }
    const wait = Math.max(0, new Date(home.amountsUnlockExpiresAt).getTime() - Date.now());
    const timer = window.setTimeout(() => {
      hideAmounts();
      void refreshSilent();
    }, wait);
    return () => window.clearTimeout(timer);
  }, [hideAmounts, home.amountsUnlockExpiresAt, home.amountsVisible, refreshSilent]);

  return (
    <div className="cust-app" style={brandStyle}>
      <header className="cust-top">
        <button
          type="button"
          className="cust-icon-btn"
          onClick={() => {
            setDetailsOpen(false);
            setMenuOpen(true);
          }}
          aria-label="Open account menu"
        >
          <span aria-hidden>☰</span>
        </button>
        <div className="cust-top__brand">
          {logoUrl ? <img src={logoUrl} alt="" /> : <span>{customerInitials(companyName)}</span>}
          <div>
            <strong>{companyName}</strong>
            <small>Customer banking</small>
          </div>
        </div>
        {canSwitch ? (
          <button
            type="button"
            className="cust-account-switch"
            onClick={() => {
              setSwitchError(null);
              setSwitchOpen(true);
            }}
            aria-label="Switch account"
          >
            <span>{customerAccountTypeLabel(home.accountType)}</span>
            <span aria-hidden>▾</span>
          </button>
        ) : (
          <button
            type="button"
            className="cust-icon-btn"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="Refresh account"
          >
            <span aria-hidden>{refreshing ? "…" : "↻"}</span>
          </button>
        )}
      </header>

      <main className="cust-main">
        <CustomerPullToRefresh
          refreshing={refreshing}
          disabled={menuOpen || switchOpen || pinMode !== null}
          onRefresh={onRefresh}
        >
          {children}
        </CustomerPullToRefresh>
      </main>

      <nav className="cust-tabs" aria-label="Customer account navigation">
        <NavLink to="/account/home" className={({ isActive }) => `cust-tab${isActive ? " is-active" : ""}`}>
          <span aria-hidden>⌂</span>
          Home
        </NavLink>
        <NavLink
          to="/account/statement"
          className={({ isActive }) => `cust-tab${isActive ? " is-active" : ""}`}
        >
          <span aria-hidden>☰</span>
          Statement
        </NavLink>
        <NavLink
          to="/account/passbook"
          className={({ isActive }) => `cust-tab${isActive ? " is-active" : ""}`}
        >
          <span aria-hidden>▤</span>
          Passbook
        </NavLink>
        <NavLink
          to="/account/notifications"
          className={({ isActive }) => `cust-tab${isActive ? " is-active" : ""}`}
        >
          <span className="cust-tab__icon" aria-hidden>
            🔔
            {(home.unreadNotificationCount ?? 0) > 0 ? (
              <i>{home.unreadNotificationCount}</i>
            ) : null}
          </span>
          Alerts
        </NavLink>
      </nav>

      {menuOpen ? (
        <div
          className="cust-menu-backdrop"
          role="presentation"
          onClick={() => {
            setMenuOpen(false);
            setDetailsOpen(false);
          }}
        >
          <aside
            className="cust-menu"
            aria-label="Account menu"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cust-menu__head">
              <div className="cust-avatar">{customerInitials(home.fullName)}</div>
              <div>
                <strong>{home.fullName}</strong>
                <p>{home.accountNumber || "Account number pending"}</p>
              </div>
              <button
                type="button"
                className="cust-icon-btn"
                onClick={() => {
                  setMenuOpen(false);
                  setDetailsOpen(false);
                }}
                aria-label="Close menu"
              >
                ✕
              </button>
            </div>
            <p className="cust-menu__summary">
              {[customerAccountTypeLabel(home.accountType), home.status.replace(/_/g, " "), home.branchName]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <div className="cust-menu__body">
              <section className="cust-menu__group">
                <h2>Account</h2>
                {canSwitch ? (
                  <button
                    type="button"
                    className="cust-menu__action"
                    onClick={() => {
                      setMenuOpen(false);
                      setDetailsOpen(false);
                      setSwitchError(null);
                      setSwitchOpen(true);
                    }}
                  >
                    Switch account
                  </button>
                ) : null}
                <CustomerCallOffice label="Call office" className="cust-menu__action cust-menu__call" />
              </section>
              <section className="cust-menu__group">
                <h2>Security</h2>
                <button
                  type="button"
                  className="cust-menu__action"
                  onClick={() => {
                    setMenuOpen(false);
                    setDetailsOpen(false);
                    setPinMode("change");
                    setPinError(null);
                  }}
                >
                  Change PIN
                </button>
                <button
                  type="button"
                  className="cust-menu__action"
                  onClick={() => {
                    setMenuOpen(false);
                    setDetailsOpen(false);
                    setPinMode("reset");
                    setPinError(null);
                    setRecoverQuestion(null);
                    void startPinRecovery()
                      .then((result) => setRecoverQuestion(result.question))
                      .catch((err) => setPinError(toUserFacingError(err, "Visit the office to reset this PIN.")));
                  }}
                >
                  Forgot PIN
                </button>
              </section>
              {!installed ? (
                <section className="cust-menu__group">
                  <h2>App</h2>
                  <button
                    type="button"
                    className="cust-menu__action"
                    onClick={() => {
                      setMenuOpen(false);
                      setDetailsOpen(false);
                      onInstall();
                    }}
                  >
                    Install app
                  </button>
                </section>
              ) : null}
              <section className="cust-menu__group">
                <button
                  type="button"
                  className="cust-menu__details-toggle"
                  aria-expanded={detailsOpen}
                  onClick={() => setDetailsOpen((open) => !open)}
                >
                  Account details
                  <span aria-hidden>{detailsOpen ? "▴" : "▾"}</span>
                </button>
                {detailsOpen ? (
                  <dl className="cust-menu__meta">
                    <div>
                      <dt>Account type</dt>
                      <dd>{customerAccountTypeLabel(home.accountType)}</dd>
                    </div>
                    <div>
                      <dt>Phone</dt>
                      <dd>{home.phone}</dd>
                    </div>
                    <div>
                      <dt>Status</dt>
                      <dd>{home.status.replace(/_/g, " ")}</dd>
                    </div>
                    {home.branchName ? (
                      <div>
                        <dt>Branch</dt>
                        <dd>{home.branchName}</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt>Last sign-in</dt>
                      <dd>{home.lastSignedInAt ? customerWhen(home.lastSignedInAt) : "This sign-in"}</dd>
                    </div>
                  </dl>
                ) : null}
              </section>
            </div>
            <div className="cust-menu__foot">
              <button
                type="button"
                className="cust-signout"
                onClick={() => {
                  setMenuOpen(false);
                  setDetailsOpen(false);
                  onLogout();
                }}
              >
                Sign out
              </button>
            </div>
          </aside>
        </div>
      ) : null}

      {switchOpen ? (
        <div
          className="cust-menu-backdrop"
          role="presentation"
          onClick={() => setSwitchOpen(false)}
        >
          <aside
            className="cust-switch"
            aria-label="Switch account"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cust-switch__head">
              <strong>Switch account</strong>
              <button
                type="button"
                className="cust-icon-btn"
                onClick={() => setSwitchOpen(false)}
                aria-label="Close account switcher"
              >
                ✕
              </button>
            </div>
            <p>All accounts on this number use the same PIN.</p>
            {switchError ? <p className="cust-login__error">{switchError}</p> : null}
            {linkedAccounts.map((account) => (
              <button
                key={account.id}
                type="button"
                className={`cust-switch__item${account.id === home.id ? " is-active" : ""}`}
                disabled={busy || account.id === home.id}
                onClick={() => {
                  setBusy(true);
                  setSwitchError(null);
                  void switchAccount(account.id)
                    .then(() => setSwitchOpen(false))
                    .catch((err) => setSwitchError(toUserFacingError(err, "Could not switch account")))
                    .finally(() => setBusy(false));
                }}
              >
                <strong>{account.fullName}</strong>
                <small>
                  {account.accountNumber || "Pending account"} · {customerAccountTypeLabel(account.accountType)}
                </small>
              </button>
            ))}
          </aside>
        </div>
      ) : null}

      {pinMode === "change" ? (
        <div className="cust-pin-sheet">
          <CustomerPinPad
            title="Change PIN"
            subtitle="This PIN opens every account on this phone. Enter the current PIN, then a different 6-digit PIN."
            confirm
            askCurrent
            busy={busy}
            error={pinError}
            submitLabel="Save PIN"
            onSubmit={({ currentPin, pin, confirmPin }) => {
              if (pin === currentPin) {
                setPinError("Choose a different PIN. The old PIN cannot be used.");
                return;
              }
              setBusy(true);
              setPinError(null);
              void changePin(currentPin, pin, confirmPin)
                .then(() => setPinMode(null))
                .catch((err) => setPinError(toUserFacingError(err, "Could not save PIN")))
                .finally(() => setBusy(false));
            }}
            onCancel={() => {
              setPinMode(null);
              setPinError(null);
            }}
          />
        </div>
      ) : null}

      {pinMode === "reset" ? (
        <div className="cust-pin-sheet">
          {recoverQuestion ? (
            <CustomerPinRecoverForm
              question={recoverQuestion}
              busy={busy}
              error={pinError}
              onSubmit={({ securityAnswer, pin, confirmPin }) => {
                setBusy(true);
                setPinError(null);
                void recoverPin(securityAnswer, pin, confirmPin)
                  .then(() => {
                    setPinMode(null);
                    setRecoverQuestion(null);
                  })
                  .catch((err) => setPinError(toUserFacingError(err, "Could not reset PIN")))
                  .finally(() => setBusy(false));
              }}
              onCancel={() => {
                setPinMode(null);
                setRecoverQuestion(null);
                setPinError(null);
              }}
            />
          ) : (
            <div className="cust-pin">
              <h2>PIN reset</h2>
              <p>{pinError || "Visit the office to reset this PIN."}</p>
              <button
                type="button"
                className="cust-pin__cancel"
                onClick={() => {
                  setPinMode(null);
                  setPinError(null);
                }}
              >
                Close
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
