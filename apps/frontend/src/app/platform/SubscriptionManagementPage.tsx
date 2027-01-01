import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ADDON_LABELS,
  COMPLIMENTARY_ONE_YEAR_PLAN_ID,
  COMPLIMENTARY_SIX_MONTH_PLAN_ID,
  MODULE_LABELS,
  SUBSCRIPTION_PACKAGE_TIER_LABELS,
  TENANT_BILLING_STATUS_LABELS,
  formatSubscriptionPlanPeriod,
  isComplimentarySubscriptionPlan,
  type TenantAddon,
  type TenantProductModule
} from "@bms/shared";
import {
  approvePlatformBillingClaim,
  assignPlatformTenantPlan,
  getPlatformBillingSettings,
  listPlatformBillingPlans,
  listPlatformPendingBillingClaims,
  rejectPlatformBillingClaim,
  resolveMomoAccountName,
  updatePlatformBillingSettings,
  type MomoLookupResult,
  type MomoNetworkCode,
  type PlatformBillingSettingsDto,
  type SubscriptionPaymentClaimDto,
  type SubscriptionPlanDto
} from "../api";
import { useToast } from "../../components/Toast";
import { usePlatformAdminStore } from "../stores/platformAdminStore";
import {
  detectGhanaMomoNetwork,
  isCompleteGhanaMomoPhone,
  MOMO_NETWORK_OPTIONS,
  momoNetworkLabel,
  parseMomoNetworkLabel,
  sanitizeDigitsOnly
} from "../../lib/momoPhone";
import { toUserFacingError } from "../../lib/networkError";

function formatMoney(amount: number): string {
  return `GHS ${amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function companyInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  }
  return (parts[0]?.slice(0, 2) ?? "CO").toUpperCase();
}

function moduleLabel(module: string): string {
  return MODULE_LABELS[module as TenantProductModule] ?? module;
}

function addonLabel(addon: string): string {
  return ADDON_LABELS[addon as TenantAddon] ?? addon;
}

export function SubscriptionManagementPage() {
  const { showToast } = useToast();
  const { tenants, statusMessage, loading, lastFetchedAt, hydrate, refresh } = usePlatformAdminStore(
    useShallow((s) => ({
      tenants: s.tenants,
      statusMessage: s.statusMessage,
      loading: s.loading,
      lastFetchedAt: s.lastFetchedAt,
      hydrate: s.hydrate,
      refresh: s.refresh
    }))
  );

  const [settings, setSettings] = useState<PlatformBillingSettingsDto | null>(null);
  const [plans, setPlans] = useState<SubscriptionPlanDto[]>([]);
  const [claims, setClaims] = useState<SubscriptionPaymentClaimDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [assignTenantId, setAssignTenantId] = useState("");
  const [assignPlanId, setAssignPlanId] = useState("");
  const [grantTenantId, setGrantTenantId] = useState("");
  const [momoLookupBusy, setMomoLookupBusy] = useState(false);
  const [momoLookup, setMomoLookup] = useState<MomoLookupResult | null>(null);
  const [momoLookupError, setMomoLookupError] = useState<string | null>(null);
  const momoLookupSeqRef = useRef(0);
  const lastVerifiedKeyRef = useRef<string | null>(null);

  async function runSettingsMomoLookup(phone: string, network: MomoNetworkCode) {
    if (!isCompleteGhanaMomoPhone(phone)) {
      return;
    }
    const seq = ++momoLookupSeqRef.current;
    setMomoLookupBusy(true);
    setMomoLookupError(null);
    try {
      const result = await resolveMomoAccountName(phone, network);
      if (seq !== momoLookupSeqRef.current) return;
      setMomoLookup(result);
      lastVerifiedKeyRef.current = `${network}:${phone}`;
      if (result.verified && result.accountName) {
        setSettings((prev) =>
          prev ? { ...prev, momoAccountName: result.accountName ?? prev.momoAccountName } : prev
        );
      }
    } catch (error) {
      if (seq !== momoLookupSeqRef.current) return;
      setMomoLookup(null);
      setMomoLookupError(toUserFacingError(error, "Could not verify MoMo number"));
    } finally {
      if (seq === momoLookupSeqRef.current) {
        setMomoLookupBusy(false);
      }
    }
  }

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    void (async () => {
      try {
        const [billingSettings, billingPlans, pending] = await Promise.all([
          getPlatformBillingSettings(),
          listPlatformBillingPlans(),
          listPlatformPendingBillingClaims()
        ]);
        setSettings(billingSettings);
        setPlans(billingPlans);
        setClaims(pending);
        if (!assignPlanId) {
          const firstPaid = billingPlans.find(
            (plan) => plan.isActive && !isComplimentarySubscriptionPlan(plan)
          );
          if (firstPaid?.id) {
            setAssignPlanId(firstPaid.id);
          }
        }
      } catch (error) {
        showToast(toUserFacingError(error, "Failed to load billing"), "error");
      }
    })();
  }, [assignPlanId, showToast]);

  const active = tenants.filter((t) => t.subscriptionStatus === "active").length;
  const grace = tenants.filter((t) => t.billingStatus === "grace" || t.billingStatus === "due_soon").length;
  const complimentary = tenants.filter(
    (t) => t.planId === COMPLIMENTARY_SIX_MONTH_PLAN_ID || t.planId === COMPLIMENTARY_ONE_YEAR_PLAN_ID
  ).length;
  const showStatus = statusMessage && loading && lastFetchedAt == null;
  const planName = (planId?: string | null) => plans.find((plan) => plan.id === planId)?.name ?? planId ?? "No plan";

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) {
      return;
    }
    setBusy(true);
    try {
      const next = await updatePlatformBillingSettings(settings);
      setSettings(next);
      showToast("MoMo billing settings saved", "success");
    } catch (error) {
      showToast(toUserFacingError(error, "Save failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function approveClaim(claimId: string) {
    setBusy(true);
    try {
      await approvePlatformBillingClaim(claimId);
      setClaims((prev) => prev.filter((c) => c.id !== claimId));
      await refresh();
      showToast("Payment approved — company subscription activated", "success");
    } catch (error) {
      showToast(toUserFacingError(error, "Approve failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function rejectClaim(claimId: string) {
    const reason = window.prompt("Rejection reason");
    if (!reason?.trim()) {
      return;
    }
    setBusy(true);
    try {
      await rejectPlatformBillingClaim(claimId, reason.trim());
      setClaims((prev) => prev.filter((c) => c.id !== claimId));
      showToast("Payment claim rejected", "success");
    } catch (error) {
      showToast(toUserFacingError(error, "Reject failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function assignPlan(e: React.FormEvent) {
    e.preventDefault();
    if (!assignTenantId || !assignPlanId) {
      showToast("Select company and plan", "error");
      return;
    }
    setBusy(true);
    try {
      await assignPlatformTenantPlan(assignTenantId, { planId: assignPlanId, activate: true });
      await refresh();
      showToast("Plan assigned and period started", "success");
    } catch (error) {
      showToast(toUserFacingError(error, "Assign failed"), "error");
    } finally {
      setBusy(false);
    }
  }

  async function grantComplimentary(planId: string, label: string) {
    if (!grantTenantId) {
      showToast("Select a company for complimentary access", "error");
      return;
    }
    setBusy(true);
    try {
      await assignPlatformTenantPlan(grantTenantId, { planId, activate: true });
      await refresh();
      showToast(`${label} granted — full product access is live`, "success");
    } catch (error) {
      showToast(toUserFacingError(error, "Could not grant complimentary access"), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="subscription-admin-page workspace-animate-in">
      <header className="subscription-admin-hero">
        <div>
          <p className="subscription-admin-hero__eyebrow">Platform billing</p>
          <h2>Subscription management</h2>
          <p className="muted">
            Collect MoMo fees, approve payment claims, assign paid packages, and grant complimentary full
            access for 6 months or 1 year.
          </p>
        </div>
        <span className={`status-pill status-pill--${claims.length ? "pending" : "active"}`}>
          {claims.length ? `${claims.length} claim${claims.length === 1 ? "" : "s"} waiting` : "No pending claims"}
        </span>
      </header>

      <section className="kpi-grid subscription-admin-kpis">
        <article className="kpi-card kpi-card--primary">
          <p className="kpi-label">Companies</p>
          <p className="kpi-value">{tenants.length}</p>
        </article>
        <article className="kpi-card kpi-card--success">
          <p className="kpi-label">Active</p>
          <p className="kpi-value">{active}</p>
        </article>
        <article className="kpi-card kpi-card--warning">
          <p className="kpi-label">Due / grace</p>
          <p className="kpi-value">{grace}</p>
        </article>
        <article className="kpi-card kpi-card--purple">
          <p className="kpi-label">Complimentary</p>
          <p className="kpi-value">{complimentary}</p>
        </article>
        <article className="kpi-card">
          <p className="kpi-label">Pending MoMo claims</p>
          <p className="kpi-value">{claims.length}</p>
        </article>
      </section>

      <section className="subscription-admin-panel subscription-admin-panel--grant">
        <div className="subscription-admin-panel__head">
          <div>
            <p className="subscription-admin-panel__eyebrow">Super admin only</p>
            <h3>Grant complimentary access</h3>
            <p className="muted">
              Give a company 6 months or 1 year free with every product and add-on. Companies cannot start
              these grants themselves.
            </p>
          </div>
        </div>
        <label className="field">
          <span>Company</span>
          <select value={grantTenantId} onChange={(e) => setGrantTenantId(e.target.value)}>
            <option value="">Select company</option>
            {tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <div className="subscription-admin-grant-grid">
          <article className="subscription-admin-grant-card">
            <p className="subscription-admin-grant-card__term">6 months</p>
            <strong>Full access, no package fee</strong>
            <p className="muted">Every product and add-on stays on until the grant ends.</p>
            <button
              type="button"
              className="button primary"
              disabled={busy || !grantTenantId}
              onClick={() => void grantComplimentary(COMPLIMENTARY_SIX_MONTH_PLAN_ID, "6 months free")}
            >
              Grant 6 months free
            </button>
          </article>
          <article className="subscription-admin-grant-card">
            <p className="subscription-admin-grant-card__term">1 year</p>
            <strong>Full access, no package fee</strong>
            <p className="muted">Same full suite, with a longer complimentary period.</p>
            <button
              type="button"
              className="button primary"
              disabled={busy || !grantTenantId}
              onClick={() => void grantComplimentary(COMPLIMENTARY_ONE_YEAR_PLAN_ID, "1 year free")}
            >
              Grant 1 year free
            </button>
          </article>
        </div>
      </section>

      <div className="subscription-admin-split">
        <section className="subscription-admin-panel">
          <div className="subscription-admin-panel__head">
            <div>
              <p className="subscription-admin-panel__eyebrow">Pay-to account</p>
              <h3>MoMo details</h3>
              <p className="muted">Companies send subscription fees to this number. Approve claims after payment.</p>
            </div>
          </div>
          {settings ? (
            <form onSubmit={(e) => void saveSettings(e)}>
              <label className="field">
                <span>Network</span>
                <select
                  value={parseMomoNetworkLabel(settings.momoNetwork) ?? "MTN"}
                  onChange={(e) => {
                    const nextCode = e.target.value as MomoNetworkCode;
                    const label = momoNetworkLabel(nextCode);
                    setSettings({ ...settings, momoNetwork: label });
                    setMomoLookup(null);
                    setMomoLookupError(null);
                    lastVerifiedKeyRef.current = null;
                    if (isCompleteGhanaMomoPhone(settings.momoNumber)) {
                      void runSettingsMomoLookup(settings.momoNumber, nextCode);
                    }
                  }}
                >
                  {MOMO_NETWORK_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>MoMo number</span>
                <div className="momo-lookup-row">
                  <input
                    type="tel"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="tel"
                    maxLength={12}
                    value={settings.momoNumber}
                    onChange={(e) => {
                      const digits = sanitizeDigitsOnly(e.target.value, 12);
                      const detected = detectGhanaMomoNetwork(digits);
                      const nextNetwork = detected
                        ? momoNetworkLabel(detected)
                        : settings.momoNetwork;
                      setSettings({
                        ...settings,
                        momoNumber: digits,
                        momoNetwork: nextNetwork
                      });
                      setMomoLookup(null);
                      setMomoLookupError(null);
                      lastVerifiedKeyRef.current = null;
                      if (isCompleteGhanaMomoPhone(digits)) {
                        const code = detected ?? parseMomoNetworkLabel(nextNetwork) ?? "MTN";
                        void runSettingsMomoLookup(digits, code);
                      }
                    }}
                    placeholder="0244123456"
                    required
                  />
                  <button
                    type="button"
                    className="button secondary momo-lookup-btn"
                    disabled={busy || momoLookupBusy || !isCompleteGhanaMomoPhone(settings.momoNumber)}
                    onClick={() => {
                      const code =
                        parseMomoNetworkLabel(settings.momoNetwork) ??
                        detectGhanaMomoNetwork(settings.momoNumber) ??
                        "MTN";
                      void runSettingsMomoLookup(settings.momoNumber, code);
                    }}
                  >
                    {momoLookupBusy ? "Checking…" : "Verify"}
                  </button>
                </div>
                {momoLookupBusy ? (
                  <div className="momo-lookup-status momo-lookup-status--loading">
                    Looking up MoMo account name…
                  </div>
                ) : momoLookup?.verified && momoLookup.accountName ? (
                  <div className="momo-lookup-status momo-lookup-status--verified">
                    <span>✓</span>
                    <span>
                      Verified ({momoLookup.networkLabel}): <strong>{momoLookup.accountName}</strong>
                    </span>
                  </div>
                ) : momoLookupError ? (
                  <div className="momo-lookup-status momo-lookup-status--warn">{momoLookupError}</div>
                ) : momoLookup && !momoLookup.verified && momoLookup.message ? (
                  <div className="momo-lookup-status momo-lookup-status--warn">{momoLookup.message}</div>
                ) : null}
              </label>
              <label className="field">
                <span>Account name</span>
                <input
                  value={settings.momoAccountName}
                  onChange={(e) => setSettings({ ...settings, momoAccountName: e.target.value })}
                  required
                />
              </label>
              <div className="subscription-claim-actions">
                <button type="submit" className="button primary" disabled={busy}>
                  Save MoMo settings
                </button>
              </div>
            </form>
          ) : (
            <p className="muted">Loading…</p>
          )}
        </section>

        <section className="subscription-admin-panel">
          <div className="subscription-admin-panel__head">
            <div>
              <p className="subscription-admin-panel__eyebrow">Manual activation</p>
              <h3>Assign or renew a plan</h3>
              <p className="muted">Start a billing period without waiting for a MoMo claim.</p>
            </div>
          </div>
          <form onSubmit={(e) => void assignPlan(e)}>
            <label className="field">
              <span>Company</span>
              <select value={assignTenantId} onChange={(e) => setAssignTenantId(e.target.value)} required>
                <option value="">Select company</option>
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Plan</span>
              <select value={assignPlanId} onChange={(e) => setAssignPlanId(e.target.value)} required>
                {plans
                  .filter((plan) => plan.isActive)
                  .map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {isComplimentarySubscriptionPlan(plan)
                        ? `${plan.name} — free · ${formatSubscriptionPlanPeriod(plan)} · full access`
                        : `${plan.name} — ${formatMoney(plan.priceGhs)}/mo · setup ${formatMoney(plan.setupFeeGhs ?? 0)}`}
                    </option>
                  ))}
              </select>
            </label>
            <div className="subscription-claim-actions">
              <button type="submit" className="button primary" disabled={busy}>
                Assign &amp; activate
              </button>
            </div>
          </form>
        </section>
      </div>

      <section className="subscription-admin-panel">
        <div className="subscription-admin-panel__head">
          <div>
            <p className="subscription-admin-panel__eyebrow">Approvals</p>
            <h3>Pending MoMo payment claims</h3>
            <p className="muted">Approve after you confirm the MoMo credit on your phone.</p>
          </div>
        </div>
        {!claims.length ? (
          <div className="subscription-empty">
            <strong>No pending claims</strong>
            <p className="muted">New company payments will appear here for approval.</p>
          </div>
        ) : (
          <div className="subscription-admin-claim-list">
            {claims.map((claim) => (
              <article className="subscription-admin-claim" key={claim.id}>
                <div>
                  <strong>
                    {claim.tenantName ?? claim.tenantId} · {formatMoney(claim.amountGhs)}
                  </strong>
                  <p className="muted">
                    {claim.planName ?? claim.planId} · Ref {claim.momoReference}
                  </p>
                  <p className="muted">
                    {claim.payerName} · {claim.payerNumber}
                  </p>
                  {claim.notes ? <p className="muted">{claim.notes}</p> : null}
                </div>
                <div className="button-row">
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() => void approveClaim(claim.id)}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy}
                    onClick={() => void rejectClaim(claim.id)}
                  >
                    Reject
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="subscription-admin-panel">
        <div className="subscription-admin-panel__head">
          <div>
            <p className="subscription-admin-panel__eyebrow">Renewal periods</p>
            <h3>Companies</h3>
            <p className="muted">Current plan, billing status, and product access for each company.</p>
          </div>
        </div>
        {showStatus ? <p className="muted">{statusMessage}</p> : null}
        <div className="subscription-admin-company-list">
          {tenants.map((tenant) => {
            const billing = tenant.billingStatus ?? "none";
            return (
              <article className="subscription-admin-company" key={tenant.id}>
                <div className="subscription-admin-company__identity">
                  <div className="subscription-admin-company__avatar" aria-hidden>
                    {companyInitials(tenant.name)}
                  </div>
                  <div>
                    <strong>{tenant.name}</strong>
                    <p className="muted">{planName(tenant.planId)}</p>
                  </div>
                </div>
                <div className="subscription-admin-company__meta">
                  <span
                    className={`status-pill status-pill--${
                      tenant.subscriptionStatus === "active" ? "active" : "inactive"
                    }`}
                  >
                    {tenant.subscriptionStatus}
                  </span>
                  <span
                    className={`status-pill status-pill--${
                      billing === "active" ? "active" : billing === "suspended" ? "inactive" : "pending"
                    }`}
                  >
                    {TENANT_BILLING_STATUS_LABELS[billing] ?? billing}
                  </span>
                  <span className="muted">
                    {tenant.periodStart ? `${tenant.periodStart} → ${tenant.periodEnd ?? "—"}` : "No period set"}
                  </span>
                </div>
                <p className="subscription-admin-company__products">
                  {(tenant.subscribedModules ?? []).map(moduleLabel).join(" · ") || "No products"}
                  {(tenant.subscribedAddons ?? []).length > 0
                    ? ` · ${(tenant.subscribedAddons ?? []).map(addonLabel).join(" · ")}`
                    : ""}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      <section className="subscription-admin-panel">
        <div className="subscription-admin-panel__head">
          <div>
            <p className="subscription-admin-panel__eyebrow">Catalog</p>
            <h3>Package catalog</h3>
            <p className="muted">
              Monthly package fees are enrollment charges. SMS is usage-based and separate from the package
              price. First enrollment also collects the setup fee.
            </p>
          </div>
        </div>
        <div className="subscription-admin-catalog">
          {plans.map((plan) => (
            <article
              className={`subscription-admin-plan${
                isComplimentarySubscriptionPlan(plan) ? " subscription-admin-plan--grant" : ""
              }`}
              key={plan.id}
            >
              <span className="subscription-plan-tier">
                {SUBSCRIPTION_PACKAGE_TIER_LABELS[plan.packageTier ?? "standard"] ?? "Package"}
              </span>
              <strong>{plan.name}</strong>
              <span className="subscription-plan-price">
                {isComplimentarySubscriptionPlan(plan)
                  ? `Free · ${formatSubscriptionPlanPeriod(plan)}`
                  : `${plan.isCustom ? "from " : ""}${formatMoney(plan.priceGhs)} / ${plan.interval}`}
              </span>
              <span className="subscription-plan-setup">
                {isComplimentarySubscriptionPlan(plan)
                  ? "Super admin grant · full product access"
                  : `Setup fee: ${plan.isCustom ? "from " : ""}${formatMoney(plan.setupFeeGhs ?? 0)}`}
              </span>
              <ul className="subscription-plan-bullets">
                {(plan.featureBullets ?? []).map((bullet) => (
                  <li key={bullet}>{bullet}</li>
                ))}
              </ul>
              <small className="muted">
                {(plan.modules ?? []).map(moduleLabel).join(" · ") || "No modules"}
              </small>
              <span className={`status-pill status-pill--${plan.isActive ? "active" : "inactive"}`}>
                {plan.isActive ? "active" : "inactive"}
              </span>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
