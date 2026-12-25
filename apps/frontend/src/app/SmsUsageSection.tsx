import { formatAccountAmount } from "@bms/shared";
import type { ArkeselSmsPlanDto, SmsBundleSnapshotDto, SmsUsageWindowDto, TenantSmsUsageDto } from "./api";

export function formatSmsUnits(value: number): string {
  return value.toLocaleString("en-GH");
}

export function formatSmsCost(value: number | null): string {
  if (value == null) {
    return "Not priced yet";
  }
  return `GHS ${formatAccountAmount(value)}`;
}

function formatUnitPrice(value: number): string {
  return `GHS ${value.toFixed(4)}`;
}

function formatDay(iso: string | null | undefined): string {
  if (!iso) {
    return "—";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 10);
  }
  return date.toLocaleDateString("en-GH", { day: "numeric", month: "short", year: "numeric" });
}

function UsageKpi({
  label,
  window,
  tone
}: {
  label: string;
  window: SmsUsageWindowDto;
  tone: "primary" | "success" | "purple";
}) {
  return (
    <article className={`kpi-card kpi-card--${tone} sms-usage-kpi`}>
      <p className="kpi-label">{label}</p>
      <p className="kpi-value">{formatSmsUnits(window.units)}</p>
      <p className="sms-usage-kpi__meta">
        {formatSmsUnits(window.messages)} message{window.messages === 1 ? "" : "s"}
        <span>{formatSmsCost(window.costGhs)}</span>
      </p>
    </article>
  );
}

export function SmsCreditMeter({ bundle }: { bundle: SmsBundleSnapshotDto | null }) {
  if (!bundle) {
    return (
      <div className="sms-credit sms-credit--empty">
        <div>
          <p className="sms-credit__eyebrow">Shared Arkesel credit</p>
          <strong>No bundle recorded yet</strong>
          <p className="muted">SMS units are already counted. The cedi charge appears after the purchased bundle is saved.</p>
        </div>
      </div>
    );
  }

  const usedPct = Math.min(100, Math.round((bundle.usedUnits / Math.max(bundle.messagesPurchased, 1)) * 100));
  const low = bundle.remainingUnits <= bundle.messagesPurchased * 0.15;

  return (
    <div className={`sms-credit${low ? " sms-credit--low" : ""}`}>
      <div className="sms-credit__top">
        <div>
          <p className="sms-credit__eyebrow">Shared Arkesel credit</p>
          <strong>{bundle.plan.label}</strong>
          <p className="muted">
            Bought {formatDay(bundle.purchasedAt)}
            {bundle.expiresAt ? ` · expires ${formatDay(bundle.expiresAt)}` : " · no expiry"}
            {` · ${formatUnitPrice(bundle.unitPriceGhs)} per SMS`}
          </p>
        </div>
        <div className="sms-credit__left">
          <span>Left</span>
          <strong>{formatSmsUnits(bundle.remainingUnits)}</strong>
        </div>
      </div>
      <div className="sms-credit__track" aria-hidden="true">
        <span style={{ width: `${usedPct}%` }} />
      </div>
      <p className="sms-credit__foot">
        {formatSmsUnits(bundle.usedUnits)} used of {formatSmsUnits(bundle.messagesPurchased)} · {usedPct}% of this bundle
      </p>
    </div>
  );
}

export function SmsRateCard({
  plans,
  selectedPlanId
}: {
  plans: ArkeselSmsPlanDto[];
  selectedPlanId?: string | null;
}) {
  const expiring = plans.filter((plan) => plan.expires);
  const open = plans.filter((plan) => !plan.expires);
  return (
    <div className="sms-rate-board">
      <RateGroup title="Expire after 3 months" plans={expiring} selectedPlanId={selectedPlanId} />
      <RateGroup title="No expiry" plans={open} selectedPlanId={selectedPlanId} />
    </div>
  );
}

function RateGroup({
  title,
  plans,
  selectedPlanId
}: {
  title: string;
  plans: ArkeselSmsPlanDto[];
  selectedPlanId?: string | null;
}) {
  return (
    <div className="sms-rate-group">
      <h4>{title}</h4>
      <div className="sms-rate-grid">
        {plans.map((plan) => (
          <article key={plan.id} className={`sms-rate-tile${plan.id === selectedPlanId ? " is-selected" : ""}`}>
            <p className="sms-rate-tile__price">GHS {formatAccountAmount(plan.amountGhs)}</p>
            <strong>{formatSmsUnits(plan.messages)} SMS</strong>
            <span>{formatUnitPrice(plan.amountGhs / plan.messages)} each</span>
          </article>
        ))}
      </div>
    </div>
  );
}

export function TenantSmsUsageSection({
  usage,
  bundle,
  plans,
  loading,
  error,
  storageReady
}: {
  usage: TenantSmsUsageDto | null;
  bundle: SmsBundleSnapshotDto | null;
  plans: ArkeselSmsPlanDto[];
  loading: boolean;
  error: string | null;
  storageReady: boolean;
}) {
  return (
    <section className="card sms-usage-panel">
      <div className="sms-usage-panel__head">
        <div>
          <p className="sms-usage-panel__eyebrow">Arkesel</p>
          <h3>SMS usage</h3>
          <p className="muted">
            Counted from this company’s notification log, in Arkesel units, and priced from the shared bundle.
          </p>
        </div>
        {bundle ? (
          <span className="status-pill status-pill--active">{formatSmsUnits(bundle.remainingUnits)} left</span>
        ) : (
          <span className="status-pill status-pill--pending">Bundle not recorded</span>
        )}
      </div>

      {error ? <p className="sms-usage__error">{error}</p> : null}
      {!storageReady ? <p className="muted">Bundle storage is not installed yet. SMS counts still show below.</p> : null}
      {loading && !usage ? <p className="muted">Loading SMS usage…</p> : null}

      {usage ? (
        <div className="kpi-grid sms-usage-kpis">
          <UsageKpi
            label={bundle ? "Since this bundle" : "SMS units counted"}
            window={usage.sinceBundle}
            tone="primary"
          />
          <UsageKpi label="This month" window={usage.thisMonth} tone="success" />
          <UsageKpi label="All time" window={usage.allTime} tone="purple" />
        </div>
      ) : null}

      <SmsCreditMeter bundle={bundle} />

      {plans.length > 0 ? (
        <details className="sms-usage__rate-details">
          <summary>Arkesel bundle prices</summary>
          <SmsRateCard plans={plans} selectedPlanId={bundle?.plan.id} />
        </details>
      ) : null}
    </section>
  );
}
