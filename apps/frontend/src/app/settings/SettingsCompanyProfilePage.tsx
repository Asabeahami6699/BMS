import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { tenantHasSusuAndLoans } from "@bms/shared";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/Toast";
import { compressCompanyLogoDataUrl, isDataUrlWithinLimit } from "../../lib/imageCompress";
import type { CompanyProfile } from "../api";
import { applyTenantFontStep, clampFontSizeStep, FONT_SIZE_OPTIONS } from "../fontSize";
import { useSettingsWorkspaceStore } from "../stores/settingsWorkspaceStore";

export const COMPANY_PROFILE_UPDATED_EVENT = "bms:company-profile-updated";

const DEFAULT_BRAND = "#3d5afe";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) ?? "CO").toUpperCase();
}

export function SettingsCompanyProfilePage() {
  const { showToast } = useToast();
  const { user, refreshMe } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const {
    loading,
    saving,
    lastFetchedAt,
    error,
    hydrateSection,
    startLiveSync,
    stopLiveSync,
    saveCompanyProfile
  } = useSettingsWorkspaceStore(
    useShallow((s) => ({
      loading: s.section.companyProfile.loading,
      saving: s.savingCompanyProfile,
      lastFetchedAt: s.section.companyProfile.lastFetchedAt,
      error: s.section.companyProfile.error,
      hydrateSection: s.hydrateSection,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync,
      saveCompanyProfile: s.saveCompanyProfile
    }))
  );
  const companyProfile = useSettingsWorkspaceStore((s) => s.companyProfile);
  const appliedProfileKey = useRef("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [taxId, setTaxId] = useState("");
  const [logoUrl, setLogoUrl] = useState<string | undefined>();
  const [brandColor, setBrandColor] = useState(DEFAULT_BRAND);
  const [fontSizeStep, setFontSizeStep] = useState(0);
  const [susuLoanBridgeEnabled, setSusuLoanBridgeEnabled] = useState(false);
  const [customerAccountEnabled, setCustomerAccountEnabled] = useState(false);
  const [customerWithdrawalEnabled, setCustomerWithdrawalEnabled] = useState(false);
  const savedFontStep = useRef(0);
  const canConfigureBridge = tenantHasSusuAndLoans(user?.subscribedModules);

  useEffect(() => {
    hydrateSection("companyProfile");
    startLiveSync("companyProfile");
    return () => stopLiveSync();
  }, [hydrateSection, startLiveSync, stopLiveSync]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  useEffect(() => {
    if (!companyProfile || saving) {
      return;
    }
    const key = JSON.stringify(companyProfile);
    if (key === appliedProfileKey.current) {
      return;
    }
    applyProfile(companyProfile);
    appliedProfileKey.current = key;
  }, [companyProfile, saving]);

  useEffect(() => {
    return () => {
      applyTenantFontStep(savedFontStep.current);
    };
  }, []);

  function applyProfile(profile: CompanyProfile) {
    setName(profile.name);
    setPhone(profile.phone ?? "");
    setEmail(profile.email ?? "");
    setAddress(profile.address ?? "");
    setTaxId(profile.taxId ?? "");
    setLogoUrl(profile.logoUrl);
    setBrandColor(profile.brandColor ?? DEFAULT_BRAND);
    const step = clampFontSizeStep(profile.fontSizeStep);
    savedFontStep.current = step;
    setFontSizeStep(step);
    applyTenantFontStep(step);
    setSusuLoanBridgeEnabled(Boolean(profile.susuLoanBridgeEnabled));
    setCustomerAccountEnabled(Boolean(profile.customerAccountEnabled));
    setCustomerWithdrawalEnabled(Boolean(profile.customerWithdrawalEnabled));
  }

  function onLogoFile(file: File) {
    if (!file.type.startsWith("image/")) {
      showToast("Choose a JPEG, PNG, or WebP logo.", "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      void (async () => {
        if (typeof reader.result !== "string") {
          return;
        }
        try {
          const compressed = await compressCompanyLogoDataUrl(reader.result);
          if (!isDataUrlWithinLimit(compressed)) {
            showToast("Could not compress the logo enough. Try a smaller image.", "error");
            return;
          }
          setLogoUrl(compressed);
        } catch {
          showToast("Could not read that image.", "error");
        }
      })();
    };
    reader.readAsDataURL(file);
  }

  async function handleSave() {
    if (!name.trim()) {
      showToast("Enter the company name", "error");
      return;
    }
    try {
      const saved = await saveCompanyProfile({
        name: name.trim(),
        phone: phone.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        taxId: taxId.trim() || null,
        logoUrl: logoUrl ?? null,
        brandColor,
        fontSizeStep,
        ...(canConfigureBridge ? { susuLoanBridgeEnabled } : {}),
        customerAccountEnabled,
        customerWithdrawalEnabled: customerAccountEnabled && customerWithdrawalEnabled
      });
      applyProfile(saved);
      window.dispatchEvent(new CustomEvent(COMPANY_PROFILE_UPDATED_EVENT, { detail: saved }));
      await refreshMe();
      showToast("Company profile saved", "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to save company profile", "error");
    }
  }

  const fontLabel = FONT_SIZE_OPTIONS.find((option) => option.step === fontSizeStep)?.label ?? "Default";

  if (loading && lastFetchedAt == null) {
    return (
      <section className="company-profile-page" aria-busy="true">
        <header className="company-profile-hero">
          <div>
            <p className="company-profile-page__eyebrow">Settings</p>
            <h2>Company profile</h2>
            <p className="muted">Loading company details…</p>
          </div>
        </header>
      </section>
    );
  }

  return (
    <section className="company-profile-page">
      <header className="company-profile-hero">
        <div>
          <p className="company-profile-page__eyebrow">Settings</p>
          <h2>Company profile</h2>
          <p className="muted">
            Name, logo, and contact details shown on statements, receipts, and the company sign-in page.
          </p>
        </div>
        <button type="button" className="button" disabled={saving} onClick={() => void handleSave()}>
          {saving ? "Saving…" : "Save profile"}
        </button>
      </header>

      <div className="company-profile-kpis" aria-label="Company profile summary">
        <article className="company-profile-kpi">
          <span>Brand</span>
          <strong>
            <i style={{ background: brandColor }} aria-hidden />
            {brandColor.toUpperCase()}
          </strong>
        </article>
        <article className="company-profile-kpi">
          <span>Font size</span>
          <strong>{fontLabel}</strong>
        </article>
        <article className="company-profile-kpi">
          <span>Customer account</span>
          <strong>{customerAccountEnabled ? "On" : "Off"}</strong>
        </article>
        <article className="company-profile-kpi">
          <span>Logo</span>
          <strong>{logoUrl ? "Added" : "Missing"}</strong>
        </article>
      </div>

      <div className="company-profile-grid">
        <section className="company-profile-panel" aria-label="Company identity">
          <div className="company-profile-panel__head">
            <p className="company-profile-page__eyebrow">Identity</p>
            <h3>Company details</h3>
          </div>
          <div className="company-profile-fields">
            <label className="field">
              <span>Company name</span>
              <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>Phone</span>
              <input
                type="tel"
                value={phone}
                maxLength={30}
                placeholder="0244123456"
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Email</span>
              <input
                type="email"
                value={email}
                maxLength={120}
                placeholder="office@company.com"
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Tax identification number</span>
              <input value={taxId} maxLength={40} onChange={(e) => setTaxId(e.target.value)} />
            </label>
            <label className="field company-profile-fields__wide">
              <span>Address</span>
              <textarea
                value={address}
                maxLength={300}
                rows={3}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
          </div>
        </section>

        <section className="company-profile-panel" aria-label="Branding">
          <div className="company-profile-panel__head">
            <p className="company-profile-page__eyebrow">Look</p>
            <h3>Brand and sign-in</h3>
          </div>
          <article className="company-profile-preview" style={{ borderColor: brandColor }}>
            <div className="company-profile-mark" style={{ background: brandColor }}>
              {logoUrl ? <img src={logoUrl} alt="" /> : <span>{initials(name || "Company")}</span>}
            </div>
            <div>
              <strong>{name.trim() || "Company name"}</strong>
              <p className="muted">{phone.trim() || "Phone"}</p>
              <p className="muted">{email.trim() || "Email"}</p>
              <p className="muted">{address.trim() || "Address"}</p>
              <p className="muted">{taxId.trim() ? `TIN ${taxId.trim()}` : "Tax identification number"}</p>
            </div>
          </article>

          <div className="company-profile-logo-row">
            <div>
              <strong>Logo</strong>
              <p className="muted">JPEG, PNG, or WebP. Shown on login and printed statements.</p>
            </div>
            <div className="company-profile-logo-actions">
              <button type="button" className="button secondary" onClick={() => fileRef.current?.click()}>
                {logoUrl ? "Replace" : "Upload"}
              </button>
              {logoUrl ? (
                <button type="button" className="button secondary" onClick={() => setLogoUrl(undefined)}>
                  Remove
                </button>
              ) : null}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) {
                  onLogoFile(file);
                }
              }}
            />
          </div>

          <label className="field">
            <span>Brand color</span>
            <span className="company-profile-color">
              <input
                type="color"
                value={brandColor}
                aria-label="Brand color"
                onChange={(e) => setBrandColor(e.target.value)}
              />
              <input
                value={brandColor}
                maxLength={7}
                onChange={(e) => {
                  const next = e.target.value;
                  if (/^#[0-9A-Fa-f]{0,6}$/.test(next)) {
                    setBrandColor(next);
                  }
                }}
                onBlur={() => {
                  if (!/^#[0-9A-Fa-f]{6}$/.test(brandColor)) {
                    setBrandColor(DEFAULT_BRAND);
                  }
                }}
              />
            </span>
          </label>

          <label className="field">
            <span>Font size</span>
            <select
              value={fontSizeStep}
              onChange={(e) => {
                const step = clampFontSizeStep(Number(e.target.value));
                setFontSizeStep(step);
                applyTenantFontStep(step);
              }}
            >
              {FONT_SIZE_OPTIONS.map((option) => (
                <option key={option.step} value={option.step}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="muted">Applies to everyone in this company. Default keeps the current size.</p>
          </label>
        </section>
      </div>

      <section className="company-profile-panel" aria-label="Company features">
        <div className="company-profile-panel__head">
          <p className="company-profile-page__eyebrow">Features</p>
          <h3>What this company can use</h3>
        </div>
        <div className="company-profile-toggles">
          <button
            type="button"
            className={`company-profile-toggle${customerAccountEnabled ? " is-on" : ""}`}
            aria-pressed={customerAccountEnabled}
            onClick={() => setCustomerAccountEnabled((on) => !on)}
          >
            <span>
              <strong>Customer account page</strong>
              <small>
                {customerAccountEnabled
                  ? "Customers can sign in with their phone and view balance and statement."
                  : "Customers cannot open the account page."}
              </small>
            </span>
            <span className="company-profile-switch" aria-hidden />
          </button>
          <button
            type="button"
            className={`company-profile-toggle${customerWithdrawalEnabled && customerAccountEnabled ? " is-on" : ""}`}
            aria-pressed={customerWithdrawalEnabled && customerAccountEnabled}
            disabled={!customerAccountEnabled}
            onClick={() => setCustomerWithdrawalEnabled((on) => !on)}
          >
            <span>
              <strong>Customer app withdrawals</strong>
              <small>
                {!customerAccountEnabled
                  ? "Turn on the customer account page first."
                  : customerWithdrawalEnabled
                    ? "Customers can request cash or MoMo. The office still approves and pays."
                    : "Customers can view the account, but cannot request a withdrawal."}
              </small>
            </span>
            <span className="company-profile-switch" aria-hidden />
          </button>
          {canConfigureBridge ? (
            <button
              type="button"
              className={`company-profile-toggle${susuLoanBridgeEnabled ? " is-on" : ""}`}
              aria-pressed={susuLoanBridgeEnabled}
              onClick={() => setSusuLoanBridgeEnabled((on) => !on)}
            >
              <span>
                <strong>Susu and loans bridge</strong>
                <small>
                  {susuLoanBridgeEnabled
                    ? "Susu can benchmark loan applications and fund repayments."
                    : "Susu and loans stay separate."}
                </small>
              </span>
              <span className="company-profile-switch" aria-hidden />
            </button>
          ) : null}
        </div>
      </section>
    </section>
  );
}
