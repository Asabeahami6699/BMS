import { FormEvent, useEffect, useMemo, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import {
  customerAccountPhoneError,
  parseTenantSubdomain,
  sanitizeCustomerAccountPhoneInput
} from "@bms/shared";
import type { CustomerAccountChoice, CustomerAccountHome } from "@bms/shared";
import { API_BASE_URL } from "../app/api";
import { brandColorStyle } from "../app/brandColor";
import { applyDocumentBranding } from "../lib/documentBranding";
import { toUserFacingError } from "../lib/networkError";
import { usePwaInstall } from "../pwa/usePwaInstall";
import { CustomerAccountShell } from "./CustomerAccountShell";
import {
  loginCustomerAccountWithPin,
  logoutCustomerAccount,
  readCustomerAccountSubdomain,
  readCustomerAccountToken,
  recoverCustomerAccountPinLogin,
  requestCustomerAccountOtp,
  selectCustomerAccount,
  startCustomerAccountLogin,
  startCustomerAccountPinRecoveryLogin,
  verifyCustomerAccountOtp,
  writeCustomerAccountSubdomain,
  writeCustomerAccountToken
} from "./customerAccountApi";
import { CustomerPinRecoverForm } from "./CustomerPinRecoverForm";
import { CustomerPinSetupForm } from "./CustomerPinSetupForm";
import { CustomerAccountLoader } from "./CustomerAccountLoader";
import {
  CustomerInstallPrompt,
  readCustomerInstallDismissed
} from "./CustomerInstallPrompt";
import { CustomerAccountHomePage } from "./pages/CustomerAccountHomePage";
import { CustomerAccountNotificationsPage } from "./pages/CustomerAccountNotificationsPage";
import { CustomerAccountPassbookPage } from "./pages/CustomerAccountPassbookPage";
import { CustomerAccountStatementPage } from "./pages/CustomerAccountStatementPage";
import { CustomerAccountLoanPage } from "./pages/CustomerAccountLoanPage";
import { CustomerAccountWithdrawPage } from "./pages/CustomerAccountWithdrawPage";
import { useCustomerAccountStore } from "./stores/customerAccountStore";

function resolveSubdomain(): string {
  const host = parseTenantSubdomain(window.location.hostname);
  if (host) {
    return host;
  }
  const params = new URLSearchParams(window.location.search);
  return (params.get("company") || readCustomerAccountSubdomain() || "").trim().toLowerCase();
}

export function CustomerAccountApp() {
  const navigate = useNavigate();
  const hydrate = useCustomerAccountStore((s) => s.hydrate);
  const refresh = useCustomerAccountStore((s) => s.refresh);
  const startLiveSync = useCustomerAccountStore((s) => s.startLiveSync);
  const stopLiveSync = useCustomerAccountStore((s) => s.stopLiveSync);
  const clear = useCustomerAccountStore((s) => s.clear);
  const status = useCustomerAccountStore((s) => s.status);
  const home = useCustomerAccountStore((s) => s.home);
  const acceptHome = useCustomerAccountStore((s) => s.acceptHome);
  const setupPin = useCustomerAccountStore((s) => s.setupPin);
  const setupSecurityQuestion = useCustomerAccountStore((s) => s.setupSecurityQuestion);
  const error = useCustomerAccountStore((s) => s.error);
  const refreshing = useCustomerAccountStore((s) => s.refreshing);
  const loading = useCustomerAccountStore((s) => s.loading);

  const [subdomain, setSubdomain] = useState(resolveSubdomain);
  const [companyDraft, setCompanyDraft] = useState(subdomain);
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [pinVisible, setPinVisible] = useState(false);
  const [code, setCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [smsAvailable, setSmsAvailable] = useState(true);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [choiceToken, setChoiceToken] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<CustomerAccountChoice[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [recoverQuestion, setRecoverQuestion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [holdSplash, setHoldSplash] = useState(() => Boolean(readCustomerAccountToken()));
  const [installOpen, setInstallOpen] = useState(false);
  const { installed } = usePwaInstall();
  const signedIn = Boolean(readCustomerAccountToken() && home);
  const showingLoginForm = !readCustomerAccountToken() && !otpSent;

  useEffect(() => {
    if (!holdSplash) {
      return;
    }
    if (home && status) {
      setHoldSplash(false);
    }
  }, [holdSplash, home, status]);

  useEffect(() => {
    if (!recoverQuestion) {
      return;
    }
    document.querySelector(".cust-login__sheet")?.scrollTo({ top: 0 });
  }, [recoverQuestion]);

  useEffect(() => {
    function rejectSavedLogin() {
      const phoneEl = document.querySelector<HTMLInputElement>('input[name="customer-phone"]');
      const pinEl = document.querySelector<HTMLInputElement>('input[name="customer-pin"]');
      if (phoneEl && (/@|[a-z]/i.test(phoneEl.value) || /@|[a-z]/i.test(phone))) {
        phoneEl.value = "";
        setPhone("");
      } else if (phoneEl) {
        const sanitized = sanitizeCustomerAccountPhoneInput(phoneEl.value);
        if (sanitized !== phoneEl.value) {
          phoneEl.value = sanitized;
          setPhone(sanitized);
        }
      }
      if (pinEl && /\D/.test(pinEl.value)) {
        pinEl.value = "";
        setPin("");
      }
    }
    if (!showingLoginForm) {
      return;
    }
    rejectSavedLogin();
    const interval = window.setInterval(rejectSavedLogin, 250);
    window.addEventListener("pageshow", rejectSavedLogin);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pageshow", rejectSavedLogin);
    };
  }, [otpSent, phone, showingLoginForm]);

  useEffect(() => {
    if (!subdomain) {
      return;
    }
    writeCustomerAccountSubdomain(subdomain);
    void hydrate({ subdomain });
  }, [hydrate, subdomain]);

  useEffect(() => {
    const companyName = status?.name || subdomain;
    if (!companyName) {
      return;
    }
    applyDocumentBranding({
      companyName,
      pagePrefix: "Customer account",
      logoUrl: status?.logoUrl,
      brandColor: status?.brandColor,
      subdomain,
      tenantId: status?.tenantId,
      apiBaseUrl: API_BASE_URL,
      audience: "customer"
    });
  }, [status?.name, status?.logoUrl, status?.brandColor, status?.tenantId, subdomain]);

  useEffect(() => {
    if (installed || readCustomerInstallDismissed() || !showingLoginForm || !status?.enabled) {
      return;
    }
    setInstallOpen(true);
  }, [installed, showingLoginForm, status?.enabled]);

  useEffect(() => {
    if (!signedIn) {
      return;
    }
    startLiveSync();
    return () => stopLiveSync();
  }, [signedIn, startLiveSync, stopLiveSync]);

  const brandStyle = status?.brandColor ? brandColorStyle(status.brandColor) : undefined;
  const companyName = status?.name || subdomain || "Customer account";

  async function finishSignIn(token: string, customer?: CustomerAccountHome) {
    writeCustomerAccountToken(token);
    if (customer) {
      acceptHome(customer);
      setHoldSplash(false);
    } else {
      setHoldSplash(true);
    }
    navigate("/account/home", { replace: true });
    void hydrate({ subdomain });
  }

  function isPinLockedMessage(message: string): boolean {
    return /PIN is locked after 3 wrong tries/i.test(message);
  }

  async function handleStart(event: FormEvent) {
    event.preventDefault();
    if (/@|[a-z]/i.test(phone)) {
      setPhone("");
      setFormError("Enter the phone number registered on the account.");
      return;
    }
    const phoneError = customerAccountPhoneError(phone);
    if (phoneError) {
      setFormError(phoneError);
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const result = await startCustomerAccountLogin(subdomain, phone);
      setSmsAvailable(result.smsAvailable);
      setAccounts(result.accounts);
      if (result.method === "pin") {
        const account = result.accounts[0];
        if (account?.pinLocked) {
          setBusy(false);
          await handleStartRecover(account.id);
          return;
        }
        if (pin.length !== 6) {
          setFormError("Enter your 6-digit PIN.");
          return;
        }
        try {
          const signedIn = await loginCustomerAccountWithPin(subdomain, phone, pin);
          await finishSignIn(signedIn.token, signedIn.customer);
        } catch (err) {
          const message = toUserFacingError(err, "Could not sign in");
          if (isPinLockedMessage(message) && account?.id) {
            setBusy(false);
            await handleStartRecover(account.id);
            return;
          }
          setFormError(message);
        }
        return;
      }
      const otp = await requestCustomerAccountOtp(subdomain, phone);
      setOtpSent(true);
      setDevCode(otp.devCode ?? null);
    } catch (err) {
      setFormError(toUserFacingError(err, "Could not sign in"));
    } finally {
      setBusy(false);
    }
  }

  async function handleUseSms() {
    const phoneError = customerAccountPhoneError(phone);
    if (phoneError) {
      setFormError(phoneError);
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const otp = await requestCustomerAccountOtp(subdomain, phone);
      setOtpSent(true);
      setDevCode(otp.devCode ?? null);
    } catch (err) {
      setFormError(toUserFacingError(err, "Could not send sign-in code"));
    } finally {
      setBusy(false);
    }
  }

  async function handleStartRecover(accountId?: string) {
    const phoneError = customerAccountPhoneError(phone);
    if (phoneError) {
      setFormError(phoneError);
      return;
    }
    const targetId = accountId ?? selectedAccountId;
    setBusy(true);
    setFormError(null);
    try {
      let accountsForPhone = accounts;
      if (!targetId) {
        const started = await startCustomerAccountLogin(subdomain, phone);
        if (started.method !== "pin" || started.accounts.length === 0) {
          setFormError("This phone does not have a PIN yet. Use the SMS code.");
          return;
        }
        accountsForPhone = started.accounts;
        setAccounts(started.accounts);
        setSmsAvailable(started.smsAvailable);
      }
      const recoverId = targetId ?? accountsForPhone[0]?.id;
      if (!recoverId) {
        setFormError("This phone does not have a PIN yet. Use the SMS code.");
        return;
      }
      setSelectedAccountId(recoverId);
      const result = await startCustomerAccountPinRecoveryLogin(subdomain, phone, recoverId);
      setRecoverQuestion(result.question);
      setRecovering(false);
    } catch (err) {
      setFormError(toUserFacingError(err, "Visit the office to reset this PIN."));
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      const result = await verifyCustomerAccountOtp(subdomain, phone, code);
      if ("needsAccountChoice" in result) {
        const preferred =
          result.accounts.find((account) => (account.accountType ?? "susu") === "susu") ??
          result.accounts.find((account) => account.accountType === "savings") ??
          result.accounts.find((account) => account.accountType !== "meba_daakye") ??
          result.accounts[0];
        if (!preferred) {
          setFormError("No active account was found for this phone.");
          return;
        }
        const opened = await selectCustomerAccount(result.choiceToken, preferred.id);
        await finishSignIn(opened.token, opened.customer);
        return;
      }
      await finishSignIn(result.token, result.customer);
    } catch (err) {
      setFormError(toUserFacingError(err, "Could not verify sign-in code"));
    } finally {
      setBusy(false);
    }
  }

  async function handleSelect(customerId: string) {
    if (!choiceToken) {
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const result = await selectCustomerAccount(choiceToken, customerId);
      setChoiceToken(null);
      await finishSignIn(result.token, result.customer);
    } catch (err) {
      setFormError(toUserFacingError(err, "Could not open that account"));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await logoutCustomerAccount();
    clear();
    setOtpSent(false);
    setRecovering(false);
    setPin("");
    setPinVisible(false);
    setCode("");
    setRecoverQuestion(null);
    setSelectedAccountId(null);
    navigate("/account", { replace: true });
  }

  const loginCard = useMemo(() => {
    if (!subdomain) {
      return (
        <form
          className="cust-login__form"
          onSubmit={(event) => {
            event.preventDefault();
            setSubdomain(companyDraft.trim().toLowerCase());
          }}
        >
          <label>
            <span>Company address</span>
            <input
              value={companyDraft}
              onChange={(e) => setCompanyDraft(e.target.value)}
              placeholder="yourcompany"
              required
            />
          </label>
          <button type="submit">Continue</button>
        </form>
      );
    }
    if (!status) {
      return error ? null : <p className="cust-empty">Loading company account…</p>;
    }
    if (!status.enabled) {
      return <p className="cust-empty">Customer account access is not enabled for this company.</p>;
    }
    if (choiceToken) {
      return (
        <div className="cust-choice">
          <p>Choose the account to open.</p>
          {accounts.map((account) => (
            <button
              key={account.id}
              type="button"
              disabled={busy}
              onClick={() => void handleSelect(account.id)}
            >
              <strong>{account.fullName}</strong>
              <small>
                {account.accountNumber || "Pending account"} · {(account.accountType ?? "susu").replace(/_/g, " ")}
                {account.pinLocked ? " · PIN locked" : ""}
              </small>
            </button>
          ))}
        </div>
      );
    }
    if (recoverQuestion && selectedAccountId) {
      return (
        <CustomerPinRecoverForm
          question={recoverQuestion}
          busy={busy}
          error={formError}
          onSubmit={({ securityAnswer, pin, confirmPin }) => {
            setBusy(true);
            setFormError(null);
            void recoverCustomerAccountPinLogin({
              subdomain,
              phone,
              customerId: selectedAccountId,
              securityAnswer,
              pin,
              confirmPin
            })
              .then((result) => finishSignIn(result.token, result.customer))
              .catch((err) => setFormError(toUserFacingError(err, "Could not reset PIN")))
              .finally(() => setBusy(false));
          }}
          onCancel={() => {
            setRecoverQuestion(null);
            setFormError(null);
          }}
        />
      );
    }
    if (!otpSent) {
      return (
        <form
          className="cust-login__form cust-login__form--signin"
          autoComplete="off"
          onSubmit={(event) => void handleStart(event)}
        >
          <label>
            <span>Phone number</span>
            <input
              type="tel"
              name="customer-phone"
              inputMode="tel"
              autoComplete="off"
              placeholder="0244123456 or +233244123456"
              maxLength={13}
              value={phone}
              onAnimationStart={(e) => {
                if (e.animationName === "cust-autofill-start" && /@|[a-z]/i.test(e.currentTarget.value)) {
                  e.currentTarget.value = "";
                  setPhone("");
                }
              }}
              onChange={(e) => {
                const next = e.target.value;
                setPhone(/@|[a-z]/i.test(next) ? "" : sanitizeCustomerAccountPhoneInput(next));
              }}
              required
            />
          </label>
          <label>
            <span>PIN</span>
            <span className="cust-login__pin">
              <input
                type="text"
                name="customer-pin"
                className={pinVisible ? undefined : "is-masked"}
                inputMode="numeric"
                autoComplete="off"
                placeholder="6-digit PIN"
                value={pin}
                onAnimationStart={(e) => {
                  if (e.animationName === "cust-autofill-start" && /\D/.test(e.currentTarget.value)) {
                    e.currentTarget.value = "";
                    setPin("");
                  }
                }}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
              />
              <button
                type="button"
                className="cust-login__eye"
                onClick={() => setPinVisible((visible) => !visible)}
                aria-label={pinVisible ? "Hide PIN" : "Show PIN"}
                aria-pressed={pinVisible}
              >
                {pinVisible ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <path d="M1 1l22 22" />
                    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </span>
          </label>
          <div className="cust-login__links">
            <button type="button" className="cust-login__text-btn" onClick={() => void handleStartRecover()}>
              Forgot PIN?
            </button>
            {smsAvailable ? (
              <button type="button" className="cust-login__text-btn" onClick={() => void handleUseSms()}>
                First time? Use SMS code
              </button>
            ) : (
              <span />
            )}
          </div>
          <button type="submit" className="cust-login__continue" disabled={busy}>
            {busy ? "Checking…" : "Continue"}
          </button>
        </form>
      );
    }
    return (
      <form className="cust-login__form" onSubmit={(event) => void handleVerify(event)}>
        <label>
          <span>SMS code</span>
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            required
          />
        </label>
        {devCode ? <p className="cust-empty">Local test code: {devCode}</p> : null}
        <button type="submit" disabled={busy}>
          {busy ? "Checking…" : "Open account"}
        </button>
      </form>
    );
  }, [
    accounts,
    busy,
    choiceToken,
    code,
    companyDraft,
    devCode,
    formError,
    otpSent,
    phone,
    pin,
    pinVisible,
    recoverQuestion,
    recovering,
    selectedAccountId,
    smsAvailable,
    status,
    subdomain,
    error
  ]);

  if (subdomain && !status && !error) {
    return <CustomerAccountLoader companyName={companyName} brandStyle={brandStyle} />;
  }

  if (readCustomerAccountToken() && (loading || home || holdSplash || !status)) {
    if (!home || holdSplash || !status) {
      return (
        <CustomerAccountLoader
          logoUrl={status?.logoUrl}
          companyName={companyName}
          brandStyle={brandStyle}
        />
      );
    }
    if (!home.pinSet) {
      return (
        <main className="cust-login" style={brandStyle}>
          <section className="cust-login__hero">
            <p>{companyName}</p>
            <h1>Create your PIN</h1>
            <small>
              Set one 6-digit PIN for this phone. It opens Susu, Savings, and Meba Daakye.
            </small>
          </section>
          <section className="cust-login__sheet">
            <CustomerPinSetupForm
              busy={busy}
              error={formError}
              submitLabel="Save PIN"
              onSubmit={({ pin, confirmPin, securityQuestion, securityAnswer }) => {
                setBusy(true);
                setFormError(null);
                void setupPin(pin, confirmPin, securityQuestion, securityAnswer)
                  .then(() => navigate("/account/home", { replace: true }))
                  .catch((err) => setFormError(toUserFacingError(err, "Could not save PIN")))
                  .finally(() => setBusy(false));
              }}
            />
          </section>
        </main>
      );
    }
    if (!home.securityQuestionSet) {
      return (
        <main className="cust-login" style={brandStyle}>
          <section className="cust-login__hero">
            <p>{companyName}</p>
            <h1>Set a security question</h1>
            <small>This is asked if the PIN is locked after 3 wrong tries.</small>
          </section>
          <section className="cust-login__sheet">
            <CustomerPinSetupForm
              askPin={false}
              busy={busy}
              error={formError}
              submitLabel="Save question"
              onSubmit={({ securityQuestion, securityAnswer }) => {
                setBusy(true);
                setFormError(null);
                void setupSecurityQuestion(securityQuestion, securityAnswer)
                  .then(() => navigate("/account/home", { replace: true }))
                  .catch((err) => setFormError(toUserFacingError(err, "Could not save security question")))
                  .finally(() => setBusy(false));
              }}
            />
          </section>
        </main>
      );
    }
    return (
      <>
        <CustomerAccountShell
          companyName={companyName}
          logoUrl={status?.logoUrl}
          brandStyle={brandStyle}
          home={home}
          onRefresh={() => void refresh()}
          refreshing={refreshing}
          onLogout={() => void handleLogout()}
          onInstall={() => setInstallOpen(true)}
        >
          <Routes>
            <Route index element={<Navigate to="home" replace />} />
            <Route path="home" element={<CustomerAccountHomePage />} />
            <Route path="statement" element={<CustomerAccountStatementPage />} />
            <Route path="passbook" element={<CustomerAccountPassbookPage />} />
            <Route path="withdraw" element={<CustomerAccountWithdrawPage />} />
            <Route path="loan" element={<CustomerAccountLoanPage />} />
            <Route path="notifications" element={<CustomerAccountNotificationsPage />} />
            <Route path="*" element={<Navigate to="home" replace />} />
          </Routes>
        </CustomerAccountShell>
        <CustomerInstallPrompt
          companyName={companyName}
          open={installOpen}
          onClose={() => setInstallOpen(false)}
        />
      </>
    );
  }

  return (
    <main className="cust-login" style={brandStyle}>
      <section className="cust-login__hero">
        {status?.logoUrl ? (
          <img src={status.logoUrl} alt="" />
        ) : (
          <span className="cust-login__mark">{companyName.slice(0, 2).toUpperCase()}</span>
        )}
        <p>{companyName}</p>
        <h1>Welcome to {companyName}</h1>
        <small>Sign in with your phone number and PIN.</small>
      </section>
      <section className="cust-login__sheet">
        {error || formError ? <p className="cust-login__error">{formError || error}</p> : null}
        {loginCard}
        {!installed ? (
          <button type="button" className="cust-login__text-btn" onClick={() => setInstallOpen(true)}>
            Install customer app
          </button>
        ) : null}
        <p className="cust-login__powered">Powered by aabanker</p>
      </section>
      <CustomerInstallPrompt
        companyName={companyName}
        open={installOpen}
        onClose={() => setInstallOpen(false)}
      />
    </main>
  );
}
