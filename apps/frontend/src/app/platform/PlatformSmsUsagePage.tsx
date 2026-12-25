import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useToast } from "../../components/Toast";
import {
  formatSmsCost,
  formatSmsUnits,
  SmsCreditMeter,
  SmsRateCard
} from "../SmsUsageSection";
import { usePlatformSmsUsageStore } from "../stores/platformSmsUsageStore";

function todayInput(): string {
  return new Date().toISOString().slice(0, 10);
}

export function PlatformSmsUsagePage() {
  const { showToast } = useToast();
  const { data, loading, saving, error, hydrate, saveBundle } = usePlatformSmsUsageStore(
    useShallow((s) => ({
      data: s.data,
      loading: s.loading,
      saving: s.saving,
      error: s.error,
      hydrate: s.hydrate,
      saveBundle: s.saveBundle
    }))
  );
  const [planId, setPlanId] = useState("");
  const [purchasedAt, setPurchasedAt] = useState(todayInput);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (data?.bundle?.plan.id) {
      setPlanId(data.bundle.plan.id);
      setPurchasedAt(data.bundle.purchasedAt.slice(0, 10));
    }
  }, [data?.bundle?.plan.id, data?.bundle?.purchasedAt]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  const plans = data?.plans ?? [];
  const selected = useMemo(() => plans.find((plan) => plan.id === planId) ?? null, [planId, plans]);
  const peakUnits = Math.max(1, ...(data?.tenants ?? []).map((row) => row.sinceBundle.units));

  async function handleSave() {
    if (!planId) {
      showToast("Choose the Arkesel bundle that was bought", "error");
      return;
    }
    try {
      await saveBundle(planId, purchasedAt);
      showToast("Arkesel bundle saved. Usage is now priced from that bundle.", "success");
    } catch (saveError) {
      showToast(saveError instanceof Error ? saveError.message : "Could not save the Arkesel bundle", "error");
    }
  }

  return (
    <div className="sms-usage-page">
      <header className="sms-usage-hero">
        <div>
          <p className="sms-usage-hero__eyebrow">Shared Arkesel account</p>
          <h2>SMS usage</h2>
          <p className="muted">
            Every company sends through the same Arkesel account. This page counts each company’s notification log
            and prices those SMS from the bundle that was bought.
          </p>
        </div>
        <span className={`status-pill status-pill--${data?.bundle ? "active" : "pending"}`}>
          {data?.bundle ? `${formatSmsUnits(data.bundle.remainingUnits)} SMS left` : "Bundle not recorded"}
        </span>
      </header>

      {loading && !data ? <p className="muted">Loading SMS usage…</p> : null}
      {data && !data.storageReady ? (
        <p className="muted">Apply migration 130 so the purchased bundle can be saved. Counts still load.</p>
      ) : null}

      {data ? (
        <section className="kpi-grid">
          <article className="kpi-card kpi-card--primary sms-usage-kpi">
            <p className="kpi-label">Since this bundle</p>
            <p className="kpi-value">{formatSmsUnits(data.totals.sinceBundle.units)}</p>
            <p className="sms-usage-kpi__meta">
              {formatSmsUnits(data.totals.sinceBundle.messages)} messages
              <span>{formatSmsCost(data.totals.sinceBundle.costGhs)}</span>
            </p>
          </article>
          <article className="kpi-card kpi-card--success sms-usage-kpi">
            <p className="kpi-label">This month</p>
            <p className="kpi-value">{formatSmsUnits(data.totals.thisMonth.units)}</p>
            <p className="sms-usage-kpi__meta">
              {formatSmsUnits(data.totals.thisMonth.messages)} messages
              <span>{formatSmsCost(data.totals.thisMonth.costGhs)}</span>
            </p>
          </article>
          <article className="kpi-card kpi-card--purple sms-usage-kpi">
            <p className="kpi-label">All time</p>
            <p className="kpi-value">{formatSmsUnits(data.totals.allTime.units)}</p>
            <p className="sms-usage-kpi__meta">
              {formatSmsUnits(data.totals.allTime.messages)} messages
              <span>{formatSmsCost(data.totals.allTime.costGhs)}</span>
            </p>
          </article>
          <article className="kpi-card kpi-card--warning sms-usage-kpi">
            <p className="kpi-label">Credit left</p>
            <p className="kpi-value">{data.bundle ? formatSmsUnits(data.bundle.remainingUnits) : "—"}</p>
            <p className="sms-usage-kpi__meta">
              {data.bundle ? `of ${formatSmsUnits(data.bundle.messagesPurchased)}` : "Record a bundle"}
              <span>{data.bundle ? `GHS ${data.bundle.amountGhs.toFixed(2)}` : "No price yet"}</span>
            </p>
          </article>
        </section>
      ) : null}

      <section className="card sms-usage-panel">
        <SmsCreditMeter bundle={data?.bundle ?? null} />
        <form
          className="sms-usage__bundle-form"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
        >
          <label className="field">
            <span>Arkesel bundle bought</span>
            <select value={planId} onChange={(event) => setPlanId(event.target.value)}>
              <option value="">Choose a bundle</option>
              <optgroup label="Expires after 3 months">
                {plans
                  .filter((plan) => plan.expires)
                  .map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.label}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="No expiry">
                {plans
                  .filter((plan) => !plan.expires)
                  .map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.label}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
          <label className="field">
            <span>Purchase date</span>
            <input type="date" value={purchasedAt} onChange={(event) => setPurchasedAt(event.target.value)} />
          </label>
          <button type="submit" className="button" disabled={saving || !selected}>
            {saving ? "Saving…" : "Save bundle"}
          </button>
        </form>
      </section>

      <section className="card sms-usage-panel">
        <div className="sms-usage-panel__head">
          <div>
            <p className="sms-usage-panel__eyebrow">Companies</p>
            <h3>Usage by company</h3>
          </div>
        </div>
        <div className="sms-company-list">
          {(data?.tenants ?? []).map((row) => {
            const share = Math.round((row.sinceBundle.units / peakUnits) * 100);
            return (
              <article key={row.tenantId} className="sms-company-row">
                <div className="sms-company-row__who">
                  <strong>{row.tenantName}</strong>
                  <span className="muted">{row.subdomain || row.tenantId}</span>
                </div>
                <div className="sms-company-row__bar" aria-hidden="true">
                  <span style={{ width: `${share}%` }} />
                </div>
                <div className="sms-company-row__nums">
                  <div>
                    <span>Since bundle</span>
                    <strong>{formatSmsUnits(row.sinceBundle.units)}</strong>
                  </div>
                  <div>
                    <span>Charge</span>
                    <strong>{formatSmsCost(row.sinceBundle.costGhs)}</strong>
                  </div>
                  <div>
                    <span>This month</span>
                    <strong>{formatSmsUnits(row.thisMonth.units)}</strong>
                  </div>
                  <div>
                    <span>All time</span>
                    <strong>{formatSmsUnits(row.allTime.units)}</strong>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {plans.length > 0 ? (
        <section className="card sms-usage-panel">
          <div className="sms-usage-panel__head">
            <div>
              <p className="sms-usage-panel__eyebrow">Arkesel</p>
              <h3>Bundle prices</h3>
            </div>
          </div>
          <SmsRateCard plans={plans} selectedPlanId={data?.bundle?.plan.id} />
        </section>
      ) : null}
    </div>
  );
}
