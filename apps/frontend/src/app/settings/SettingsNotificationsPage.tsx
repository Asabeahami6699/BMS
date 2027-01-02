import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  formatAccountAmount,
  hasTenantAddon,
  hasTenantModule,
  isHomeSusuOnlyTenant,
  MAX_SMS_MONTHLY_CHARGE_GHS,
  type TenantAddon,
  type TenantProductModule
} from "@bms/shared";
import { sendTenantTestSms, type MessageLogItem, type TenantSmsSettings } from "../api";
import { useAuth } from "../../auth/AuthContext";
import { useToast } from "../../components/Toast";
import { useSettingsWorkspaceStore } from "../stores/settingsWorkspaceStore";
import { useSmsUsageStore } from "../stores/smsUsageStore";
import { TenantSmsUsageSection } from "../SmsUsageSection";
import { SettingsSmsBroadcastCard } from "./SettingsSmsBroadcastCard";

type Props = {
  subscribedAddons: TenantAddon[] | undefined;
  subscribedModules?: TenantProductModule[];
};

const EVENT_LABELS: Record<string, string> = {
  deposit: "Deposit credited",
  withdrawal: "Withdrawal debited",
  daily_susu: "Daily susu",
  home_susu_invite: "Home Susu invite",
  home_susu_contribution: "Home Susu contribution",
  home_susu_payout: "Home Susu payout",
  home_susu_cycle: "Home Susu cycle",
  broadcast: "All customers",
  account_opened: "Account opened",
  owner_alert: "Owner security alert",
  test: "Test"
};

function eventLabel(eventType: string): string {
  return EVENT_LABELS[eventType] ?? eventType;
}

function statusLabel(item: MessageLogItem): string {
  if (item.status === "sent") {
    if (item.deliveryStatus === "delivered") {
      return "Delivered";
    }
    if (item.deliveryStatus === "sent_v1") {
      return "Sent (v1)";
    }
    if (item.deliveryStatus === "submitted") {
      return "Submitted";
    }
    return "Sent";
  }
  if (item.status === "failed") {
    return "Failed";
  }
  if (item.status === "logged") {
    return "Not delivered";
  }
  return "Waiting";
}

function statusClass(item: MessageLogItem): string {
  if (item.status === "sent") {
    return "status-pill status-pill--active";
  }
  if (item.status === "failed") {
    return "status-pill status-pill--failed";
  }
  return "status-pill status-pill--pending";
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleString(undefined, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function withSmsChargeDefaults(settings: TenantSmsSettings): TenantSmsSettings {
  return {
    ...settings,
    notifyHomeSusu: settings.notifyHomeSusu !== false,
    smsChargesEnabled: Boolean(settings.smsChargesEnabled),
    smsChargeAmountGhs: Math.min(
      MAX_SMS_MONTHLY_CHARGE_GHS,
      Math.max(0, Number(settings.smsChargeAmountGhs) || 0)
    )
  };
}

export function SettingsNotificationsPage({ subscribedAddons, subscribedModules }: Props) {
  const hasSms = hasTenantAddon(subscribedAddons, "sms_notifications");
  const hasEmail = hasTenantAddon(subscribedAddons, "email_notifications");
  const hasHomeSusu = hasTenantModule(subscribedModules, "home_susu");
  const homeSusuOnly = isHomeSusuOnlyTenant(subscribedModules);
  const showLedgerAlerts =
    hasTenantModule(subscribedModules, "banking") || hasTenantModule(subscribedModules, "susu_management");
  const { showToast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [testing, setTesting] = useState(false);
  const [testPhone, setTestPhone] = useState("");

  const {
    loading,
    saving,
    lastFetchedAt,
    error,
    smsReady,
    settings,
    logLoading,
    logLoadingMore,
    logHasMore,
    logItems,
    logCounts,
    logReady,
    logFilters,
    retryingMessageIds,
    retryingAllFailed,
    retryingAllUnsent,
    hydrateSection,
    startLiveSync,
    stopLiveSync,
    setNotificationsChannels,
    setSmsSettings,
    saveSmsSettings,
    setMessageLogFilters,
    resetMessageLogFilters,
    refreshMessageLog,
    loadMoreMessageLog,
    retryMessageLogItem,
    retryAllFailedMessages,
    retryAllUnsentMessages
  } = useSettingsWorkspaceStore(
    useShallow((s) => ({
      loading: s.section.notifications.loading,
      saving: s.savingNotifications,
      lastFetchedAt: s.section.notifications.lastFetchedAt,
      error: s.section.notifications.error,
      smsReady: s.smsReady,
      settings: s.smsSettings,
      logLoading: s.messageLogLoading,
      logLoadingMore: s.messageLogLoadingMore,
      logHasMore: s.messageLogHasMore,
      logItems: s.messageLogItems,
      logCounts: s.messageLogCounts,
      logReady: s.messageLogReady,
      logFilters: s.messageLogFilters,
      retryingMessageIds: s.retryingMessageIds,
      retryingAllFailed: s.retryingAllFailed,
      retryingAllUnsent: s.retryingAllUnsent,
      hydrateSection: s.hydrateSection,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync,
      setNotificationsChannels: s.setNotificationsChannels,
      setSmsSettings: s.setSmsSettings,
      saveSmsSettings: s.saveSmsSettings,
      setMessageLogFilters: s.setMessageLogFilters,
      resetMessageLogFilters: s.resetMessageLogFilters,
      refreshMessageLog: s.refreshMessageLog,
      loadMoreMessageLog: s.loadMoreMessageLog,
      retryMessageLogItem: s.retryMessageLogItem,
      retryAllFailedMessages: s.retryAllFailedMessages,
      retryAllUnsentMessages: s.retryAllUnsentMessages
    }))
  );
  const {
    usageData,
    usageLoading,
    usageError,
    hydrateUsage,
    startUsageLiveSync,
    stopUsageLiveSync
  } = useSmsUsageStore(
    useShallow((s) => ({
      usageData: s.data,
      usageLoading: s.loading,
      usageError: s.error,
      hydrateUsage: s.hydrate,
      startUsageLiveSync: s.startLiveSync,
      stopUsageLiveSync: s.stopLiveSync
    }))
  );

  useEffect(() => {
    setNotificationsChannels({ hasSms, hasEmail });
    if (hasSms || hasEmail) {
      hydrateSection("notifications");
      startLiveSync("notifications");
    }
    if (hasSms) {
      hydrateUsage();
      startUsageLiveSync();
    }
    return () => {
      stopLiveSync();
      stopUsageLiveSync();
    };
  }, [
    hasEmail,
    hasSms,
    hydrateSection,
    hydrateUsage,
    setNotificationsChannels,
    startLiveSync,
    startUsageLiveSync,
    stopLiveSync,
    stopUsageLiveSync
  ]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  function updateSettings(patch: Partial<TenantSmsSettings>) {
    if (!settings) {
      return;
    }
    setSmsSettings(withSmsChargeDefaults({ ...settings, ...patch }));
  }

  async function handleSave() {
    if (!smsSettings) {
      return;
    }
    const chargeAmount = Number(smsSettings.smsChargeAmountGhs ?? 0);
    if (smsSettings.smsChargesEnabled) {
      if (!(chargeAmount > 0)) {
        showToast("Enter an SMS charge greater than zero", "error");
        return;
      }
      if (chargeAmount > MAX_SMS_MONTHLY_CHARGE_GHS) {
        showToast(`SMS charge cannot exceed GHS ${formatAccountAmount(MAX_SMS_MONTHLY_CHARGE_GHS)}`, "error");
        return;
      }
    }
    try {
      const updated = await saveSmsSettings({
        enabled: smsSettings.enabled,
        notifyDeposit: smsSettings.notifyDeposit,
        notifyWithdrawal: smsSettings.notifyWithdrawal,
        notifyDailySusu: smsSettings.notifyDailySusu,
        notifyHomeSusu: smsSettings.notifyHomeSusu !== false,
        smsChargesEnabled: Boolean(smsSettings.smsChargesEnabled),
        smsChargeAmountGhs: Math.min(
          MAX_SMS_MONTHLY_CHARGE_GHS,
          Math.max(0, chargeAmount)
        ),
        senderId: smsSettings.senderId?.trim() || undefined
      });
      setSmsSettings(withSmsChargeDefaults(updated));
      showToast("SMS settings saved", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to save SMS settings", "error");
    }
  }

  async function handleTestSms() {
    if (!testPhone.trim()) {
      showToast("Enter a mobile number for the test SMS", "error");
      return;
    }
    setTesting(true);
    try {
      const result = await sendTenantTestSms({ phone: testPhone.trim() });
      const via = result.transport === "v1" ? " (via Arkesel v1 fallback)" : "";
      showToast(`Test SMS sent to ${result.phone}${via}`, "success");
      await refreshMessageLog();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Test SMS failed", "error");
      await refreshMessageLog();
    } finally {
      setTesting(false);
    }
  }

  async function handleRetryItem(item: MessageLogItem) {
    try {
      const result = await retryMessageLogItem(item.id);
      const via = result.transport === "v1" ? " (via Arkesel v1 fallback)" : "";
      showToast(`Resent ${item.channel.toUpperCase()} to ${result.recipient}${via}`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Retry failed", "error");
    }
  }

  async function handleRetryAllFailed() {
    try {
      const summary = await retryAllFailedMessages();
      if (summary.attempted === 0) {
        showToast("No failed messages to retry", "info");
      } else if (summary.failed === 0) {
        showToast(`Resent ${summary.succeeded} failed message${summary.succeeded === 1 ? "" : "s"}`, "success");
      } else {
        showToast(
          `Retried ${summary.attempted}: ${summary.succeeded} sent, ${summary.failed} still failed`,
          summary.succeeded > 0 ? "info" : "error"
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to retry messages", "error");
    }
  }

  async function handleResendAllUnsent() {
    try {
      const summary = await retryAllUnsentMessages();
      if (summary.attempted === 0) {
        showToast("No unsent or unverified messages found to resend", "info");
      } else if (summary.failed === 0) {
        const more = summary.remaining && summary.remaining > 0
          ? ` (${summary.remaining} more remaining — click again to continue)`
          : "";
        showToast(
          `Resent ${summary.succeeded} unsent message${summary.succeeded === 1 ? "" : "s"} via Arkesel v2${more}`,
          "success"
        );
      } else {
        const more = summary.remaining && summary.remaining > 0
          ? ` · ${summary.remaining} more remaining`
          : "";
        showToast(
          `Resent ${summary.succeeded} of ${summary.attempted} (${summary.failed} failed${more})`,
          summary.succeeded > 0 ? "info" : "error"
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to resend unsent messages", "error");
    }
  }

  function applyQuickStatusFilter(target: typeof logFilters.status) {
    const next = logFilters.status === target ? "all" : target;
    setMessageLogFilters({ status: next });
    void refreshMessageLog();
  }

  const smsLoading = hasSms && loading && lastFetchedAt == null;
  const smsSettings = settings ? withSmsChargeDefaults(settings) : null;
  const failedCount = logCounts?.failed ?? logItems.filter((item) => item.status === "failed").length;
  const unverifiedV1Count =
    logCounts?.unverifiedV1 ??
    logItems.filter(
      (item) => item.channel === "sms" && item.status === "sent" && item.deliveryStatus === "sent_v1"
    ).length;
  const pendingCount = logCounts?.pending ?? logItems.filter((item) => item.status === "pending").length;
  const totalUnsentCount =
    logCounts?.totalUnsent ??
    failedCount +
      pendingCount +
      logItems.filter((item) => item.channel === "email" && item.status === "logged").length;
  const bulkBusy = retryingAllFailed || retryingAllUnsent;
  const hasActiveFilters = Boolean(
    logFilters.from ||
      logFilters.to ||
      logFilters.status !== "all" ||
      logFilters.channel !== "all" ||
      logFilters.q.trim()
  );

  return (
    <div className={`notifications-page${homeSusuOnly ? " notifications-page--simple" : ""}`}>
      <section className="notifications-hero">
        <div>
          <p className="notifications-hero__eyebrow">{homeSusuOnly ? "Home Susu" : "Communications"}</p>
          <h2>{homeSusuOnly ? "SMS & alerts" : "Notification Settings"}</h2>
          <p className="muted">
            {homeSusuOnly
              ? "Turn on SMS so members get invites, contribution reminders, and payout messages on their phone."
              : "Configure customer alerts, monthly SMS billing, and monitor live carrier delivery status."}
          </p>
        </div>
        <div className="notifications-hero__badges">
          <span className={`status-pill status-pill--${hasSms ? "active" : "inactive"}`}>
            SMS: {hasSms ? (smsReady === false ? "Needs API key" : "Active") : "Not enabled"}
          </span>
          {homeSusuOnly ? null : (
            <span className={`status-pill status-pill--${hasEmail ? "active" : "inactive"}`}>
              Email: {hasEmail ? "Active" : "Not enabled"}
            </span>
          )}
        </div>
      </section>

      <div className="notifications-channel-grid">
        <article className="card notifications-channel-card">
          <div className="notifications-channel-card__head">
            <div>
              <h3>{homeSusuOnly ? "SMS to members" : "SMS Notifications (Arkesel)"}</h3>
              <p className="muted">
                {homeSusuOnly
                  ? "Messages go to the phone numbers on each Home Susu group."
                  : "Automated customer SMS receipts and account alerts."}
              </p>
            </div>
            <span className={`status-pill status-pill--${hasSms ? "active" : "inactive"}`}>
              {hasSms ? "Active add-on" : "Not on subscription"}
            </span>
          </div>

          {!hasSms ? (
            <p className="muted">Contact platform support to add SMS notifications to your subscription.</p>
          ) : smsLoading ? (
            <p className="muted">Loading SMS settings…</p>
          ) : smsSettings ? (
            <div className="notifications-channel-card__body">
              {smsReady === false ? (
                <div className="notifications-callout notifications-callout--warn" role="status">
                  Arkesel is not configured on the server yet. Ask your platform administrator to add the Arkesel API
                  key.
                </div>
              ) : (
                <p className="muted notifications-channel-card__desc">
                  {homeSusuOnly
                    ? "Members receive SMS when they are invited, a cycle starts, they pay, or they receive the pot."
                    : `Customers receive SMS when deposits, withdrawals, or daily susu collections are posted to their account${
                        hasHomeSusu
                          ? ", and Home Susu members receive invite, cycle, contribution, and payout alerts"
                          : ""
                      }.`}
                </p>
              )}

              <div className="notifications-toggle-group">
                <label className="checkbox-row notifications-toggle-row notifications-toggle-row--master">
                  <input
                    type="checkbox"
                    checked={smsSettings.enabled}
                    onChange={(e) => updateSettings({ enabled: e.target.checked })}
                  />
                  <span>
                    <strong>{homeSusuOnly ? "Send SMS to members" : "Enable customer SMS alerts"}</strong>
                    <small className="muted">
                      {homeSusuOnly
                        ? "Master switch. You can still turn SMS off on a single group."
                        : "Master switch for all automated customer SMS messages"}
                    </small>
                  </span>
                </label>

                <div className="notifications-toggle-subgrid">
                  {showLedgerAlerts ? (
                    <>
                      <label className="checkbox-row notifications-toggle-row">
                        <input
                          type="checkbox"
                          checked={smsSettings.notifyDeposit}
                          disabled={!smsSettings.enabled}
                          onChange={(e) => updateSettings({ notifyDeposit: e.target.checked })}
                        />
                        <span>Deposit credited</span>
                      </label>

                      <label className="checkbox-row notifications-toggle-row">
                        <input
                          type="checkbox"
                          checked={smsSettings.notifyWithdrawal}
                          disabled={!smsSettings.enabled}
                          onChange={(e) => updateSettings({ notifyWithdrawal: e.target.checked })}
                        />
                        <span>Withdrawal debited</span>
                      </label>

                      <label className="checkbox-row notifications-toggle-row">
                        <input
                          type="checkbox"
                          checked={smsSettings.notifyDailySusu}
                          disabled={!smsSettings.enabled}
                          onChange={(e) => updateSettings({ notifyDailySusu: e.target.checked })}
                        />
                        <span>Daily susu collection posted</span>
                      </label>
                    </>
                  ) : null}
                  {hasHomeSusu ? (
                    <label className="checkbox-row notifications-toggle-row">
                      <input
                        type="checkbox"
                        checked={smsSettings.notifyHomeSusu !== false}
                        disabled={!smsSettings.enabled}
                        onChange={(e) => updateSettings({ notifyHomeSusu: e.target.checked })}
                      />
                      <span>
                        Home Susu alerts
                        <small className="muted">Invites, cycle start, contributions, and payouts. Each group can still turn SMS off.</small>
                      </span>
                    </label>
                  ) : null}
                </div>
              </div>

              {homeSusuOnly ? null : (
              <div className="settings-sms-charges">
                <strong>Monthly SMS charges</strong>
                <p className="muted">
                  When enabled, every active customer who still receives SMS is debited this fee once each
                  calendar month (maximum GHS {formatAccountAmount(MAX_SMS_MONTHLY_CHARGE_GHS)}). An admin
                  can turn SMS off for one customer on their file. That stops their alerts and skips this
                  fee. It does not change the balance. Coordinators cannot change that switch.
                </p>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={Boolean(smsSettings.smsChargesEnabled)}
                    onChange={(e) =>
                      updateSettings({
                        smsChargesEnabled: e.target.checked,
                        smsChargeAmountGhs: e.target.checked
                          ? Math.max(Number(smsSettings.smsChargeAmountGhs) || 0, 0)
                          : Number(smsSettings.smsChargeAmountGhs) || 0
                      })
                    }
                  />
                  <span>Enable SMS charges</span>
                </label>
                <label className="field">
                  <span>Monthly charge (GHS)</span>
                  <input
                    type="number"
                    min={0}
                    max={MAX_SMS_MONTHLY_CHARGE_GHS}
                    step="0.01"
                    disabled={!smsSettings.smsChargesEnabled}
                    value={smsSettings.smsChargeAmountGhs ?? 0}
                    onChange={(e) => {
                      const raw = Number(e.target.value);
                      const next = Number.isFinite(raw) ? raw : 0;
                      updateSettings({
                        smsChargeAmountGhs: Math.min(
                          MAX_SMS_MONTHLY_CHARGE_GHS,
                          Math.max(0, next)
                        )
                      });
                    }}
                  />
                  <span className="muted notifications-field-hint">
                    Admin cannot set more than GHS {formatAccountAmount(MAX_SMS_MONTHLY_CHARGE_GHS)}. Customers with
                    insufficient balance are skipped until funds are available.
                  </span>
                </label>
              </div>
              )}

              <label className="field">
                <span>Name on the SMS (Sender ID)</span>
                <input
                  type="text"
                  maxLength={11}
                  placeholder="Evans Susu"
                  value={smsSettings.senderId ?? ""}
                  onChange={(e) => updateSettings({ senderId: e.target.value })}
                />
                <span className="muted notifications-field-hint">
                  Must match an Arkesel-approved sender ID (max 11 characters). New names are not deliverable until
                  Arkesel approves them — register the ID in your Arkesel dashboard before enabling live customer SMS.
                </span>
              </label>

              <div className="notifications-card-actions">
                <button
                  type="button"
                  className="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                >
                  {saving ? "Saving…" : "Save SMS settings"}
                </button>
              </div>

              <div className="notifications-test-box">
                <label className="field notifications-test-box__field">
                  <span>Send test SMS</span>
                  <input
                    type="tel"
                    placeholder="0244123456"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="button secondary"
                  disabled={testing || smsReady === false}
                  onClick={() => void handleTestSms()}
                >
                  {testing ? "Sending…" : "Send test"}
                </button>
              </div>
            </div>
          ) : null}
        </article>

        {homeSusuOnly ? null : (
        <article className="card notifications-channel-card notifications-channel-card--compact">
          <div className="notifications-channel-card__head">
            <div>
              <h3>Email Notifications</h3>
              <p className="muted">Customer email receipts and transaction notices.</p>
            </div>
            <span className={`status-pill status-pill--${hasEmail ? "active" : "inactive"}`}>
              {hasEmail ? "Active add-on" : "Not on subscription"}
            </span>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            {hasEmail
              ? "Email notifications are active on your subscription. Sent and undelivered emails appear in the Message log below."
              : "Contact platform support to add email notifications to your subscription."}
          </p>
        </article>
        )}
      </div>

      {hasSms && isAdmin ? <SettingsSmsBroadcastCard /> : null}

      {hasSms ? (
        <TenantSmsUsageSection
          usage={usageData?.usage ?? null}
          bundle={usageData?.bundle ?? null}
          plans={usageData?.plans ?? []}
          loading={usageLoading}
          error={usageError}
          storageReady={usageData?.storageReady !== false}
        />
      ) : null}

      {hasSms || hasEmail ? (
        <section className="card message-log message-log--modern">
          <div className="message-log__head">
            <div className="message-log__title-group">
              <h3>{homeSusuOnly ? "Sent messages" : "Message log"}</h3>
              <p className="muted">
                {homeSusuOnly
                  ? "What went out to members. Failed means the phone did not receive it — tap Resend."
                  : "Recent customer SMS and email. Delivery status is verified live against Arkesel v2 — messages rejected by the carrier are marked Failed with the reason, while queued messages stay Submitted until confirmed."}
              </p>
            </div>
            <div className="message-log__actions">
              {totalUnsentCount > 0 ? (
                <button
                  type="button"
                  className="button message-log__resend-all-btn"
                  disabled={bulkBusy || logLoading}
                  onClick={() => void handleResendAllUnsent()}
                  title="Resend all failed, waiting, and undelivered messages via Arkesel v2"
                >
                  {retryingAllUnsent
                    ? "Resending unsent…"
                    : `Resend all unsent (${totalUnsentCount})`}
                </button>
              ) : null}
              {failedCount > 0 && failedCount !== totalUnsentCount ? (
                <button
                  type="button"
                  className="button secondary"
                  disabled={bulkBusy || logLoading}
                  onClick={() => void handleRetryAllFailed()}
                >
                  {retryingAllFailed ? "Retrying failed…" : `Retry failed (${failedCount})`}
                </button>
              ) : null}
              <button
                type="button"
                className="button secondary"
                disabled={logLoading || bulkBusy}
                onClick={() => void refreshMessageLog()}
              >
                {logLoading ? "Refreshing…" : "Refresh"}
              </button>
            </div>
          </div>

          <div className="message-log__kpis" role="group" aria-label="Quick status filters">
            <button
              type="button"
              className={`message-log__kpi${logFilters.status === "unsent" ? " is-active" : ""}${totalUnsentCount > 0 ? " is-warn" : ""}`}
              onClick={() => applyQuickStatusFilter("unsent")}
            >
              <span className="message-log__kpi-label">All unsent</span>
              <strong className="message-log__kpi-value">{totalUnsentCount}</strong>
            </button>
            <button
              type="button"
              className={`message-log__kpi${logFilters.status === "failed" ? " is-active" : ""}${failedCount > 0 ? " is-danger" : ""}`}
              onClick={() => applyQuickStatusFilter("failed")}
            >
              <span className="message-log__kpi-label">Failed</span>
              <strong className="message-log__kpi-value">{failedCount}</strong>
            </button>
            {hasSms && unverifiedV1Count > 0 ? (
              <button
                type="button"
                className={`message-log__kpi${logFilters.status === "unverified_v1" ? " is-active" : ""}`}
                onClick={() => applyQuickStatusFilter("unverified_v1")}
                title="Historical SMS sent via Arkesel v1 (already sent to carrier; v1 does not expose live v2 delivery receipts)"
              >
                <span className="message-log__kpi-label">Sent (v1)</span>
                <strong className="message-log__kpi-value">{unverifiedV1Count}</strong>
              </button>
            ) : null}
            <button
              type="button"
              className={`message-log__kpi${logFilters.status === "pending" ? " is-active" : ""}`}
              onClick={() => applyQuickStatusFilter("pending")}
            >
              <span className="message-log__kpi-label">Waiting</span>
              <strong className="message-log__kpi-value">{pendingCount}</strong>
            </button>
          </div>

          <details className="message-log__filters-details" open>
            <summary>Search and filter</summary>
          <form
            className="message-log__toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              void refreshMessageLog();
            }}
          >
            <div className="message-log__search-wrap">
              <input
                type="search"
                className="message-log__control"
                placeholder="Search phone, customer, or message text…"
                value={logFilters.q}
                onChange={(e) => setMessageLogFilters({ q: e.target.value })}
              />
            </div>

            <div className="message-log__filter-group">
              <select
                aria-label="Filter by status"
                className="message-log__control"
                value={logFilters.status}
                onChange={(e) => {
                  setMessageLogFilters({
                    status: e.target.value as typeof logFilters.status
                  });
                  void refreshMessageLog();
                }}
              >
                <option value="all">All statuses</option>
                <option value="unsent">All unsent ({totalUnsentCount})</option>
                <option value="failed">Failed only ({failedCount})</option>
                {hasSms && unverifiedV1Count > 0 ? (
                  <option value="unverified_v1">Sent via v1 ({unverifiedV1Count})</option>
                ) : null}
                <option value="sent">Sent / Delivered</option>
                <option value="pending">Waiting ({pendingCount})</option>
                {hasEmail ? <option value="logged">Not delivered (email)</option> : null}
              </select>

              {hasSms && hasEmail ? (
                <select
                  aria-label="Filter by channel"
                  className="message-log__control"
                  value={logFilters.channel}
                  onChange={(e) => {
                    setMessageLogFilters({
                      channel: e.target.value as typeof logFilters.channel
                    });
                    void refreshMessageLog();
                  }}
                >
                  <option value="all">All channels</option>
                  <option value="sms">SMS only</option>
                  <option value="email">Email only</option>
                </select>
              ) : null}
            </div>

            <div className="message-log__date-group">
              <label className="message-log__date-field">
                <span>From</span>
                <input
                  type="date"
                  className="message-log__control"
                  value={logFilters.from}
                  onChange={(e) => setMessageLogFilters({ from: e.target.value })}
                />
              </label>
              <label className="message-log__date-field">
                <span>To</span>
                <input
                  type="date"
                  className="message-log__control"
                  value={logFilters.to}
                  onChange={(e) => setMessageLogFilters({ to: e.target.value })}
                />
              </label>
            </div>

            <div className="message-log__toolbar-btns">
              <button type="submit" className="button secondary" disabled={logLoading}>
                Filter
              </button>
              {hasActiveFilters ? (
                <button
                  type="button"
                  className="button secondary"
                  disabled={logLoading}
                  onClick={() => void resetMessageLogFilters()}
                >
                  Clear
                </button>
              ) : null}
            </div>
          </form>
          </details>

          {logLoading && logItems.length === 0 ? (
            <div className="message-log__empty">Loading message log…</div>
          ) : !logReady ? (
            <div className="message-log__empty">
              Message history is not ready yet. Apply the SMS and email outbox migrations in Supabase, then refresh.
            </div>
          ) : logItems.length === 0 ? (
            <div className="message-log__empty">
              {hasActiveFilters
                ? "No messages matched your current filters."
                : "No customer messages have been recorded yet."}
            </div>
          ) : (
            <>
              <ul className="message-log__cards">
                {logItems.map((item) => {
                  const canRetry =
                    item.status === "failed" ||
                    item.status === "pending" ||
                    (item.channel === "email" && item.status === "logged");
                  const isRetrying = bulkBusy || retryingMessageIds.includes(item.id);
                  return (
                    <li key={item.id} className="message-log__card">
                      <div className="message-log__card-top">
                        <span className={statusClass(item)}>{statusLabel(item)}</span>
                        <time className="message-log__when">{formatWhen(item.createdAt)}</time>
                      </div>
                      <p className="message-log__card-event">{eventLabel(item.eventType)}</p>
                      <p className="message-log__recipient">
                        {item.customerName ? `${item.customerName} · ` : ""}
                        {item.recipient}
                      </p>
                      <p className="message-log__preview">{item.preview || "—"}</p>
                      {item.errorMessage ? <p className="message-log__error">{item.errorMessage}</p> : null}
                      {canRetry ? (
                        <button
                          type="button"
                          className="button secondary message-log__retry-btn"
                          disabled={isRetrying}
                          onClick={() => void handleRetryItem(item)}
                        >
                          {isRetrying ? "Sending…" : "Resend"}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              <div className="admin-table-scroll message-log__table-wrap">
                <table className="admin-table message-log__table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Channel</th>
                      <th>Event</th>
                      <th>Customer</th>
                      <th>Sent to</th>
                      <th>Status</th>
                      <th>Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logItems.map((item) => {
                      const canRetry =
                        item.status === "failed" ||
                        item.status === "pending" ||
                        (item.channel === "email" && item.status === "logged");
                      const isRetrying = bulkBusy || retryingMessageIds.includes(item.id);
                      return (
                        <tr key={item.id}>
                          <td className="message-log__when" data-label="When">
                            {formatWhen(item.createdAt)}
                          </td>
                          <td data-label="Channel">
                            <span
                              className={`message-log__channel-pill message-log__channel-pill--${item.channel}`}
                            >
                              {item.channel === "sms" ? "SMS" : "Email"}
                            </span>
                          </td>
                          <td data-label="Event">{eventLabel(item.eventType)}</td>
                          <td data-label="Customer">
                            <strong>{item.customerName || "—"}</strong>
                          </td>
                          <td className="message-log__recipient" data-label="Sent to">
                            {item.recipient}
                          </td>
                          <td data-label="Status">
                            <div className="message-log__status-row">
                              <span className={statusClass(item)}>{statusLabel(item)}</span>
                              {canRetry ? (
                                <button
                                  type="button"
                                  className="button secondary message-log__retry-btn"
                                  disabled={isRetrying}
                                  onClick={() => void handleRetryItem(item)}
                                >
                                  {isRetrying ? "Sending…" : "Resend"}
                                </button>
                              ) : null}
                            </div>
                            {item.errorMessage ? (
                              <p className="message-log__error">{item.errorMessage}</p>
                            ) : null}
                          </td>
                          <td className="message-log__preview" data-label="Message">
                            {item.preview || "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="message-log__footer">
                <span className="muted">
                  Showing {logItems.length} message{logItems.length === 1 ? "" : "s"}
                  {logHasMore ? " — older messages available" : ""}
                </span>
                {logHasMore ? (
                  <button
                    type="button"
                    className="button secondary"
                    disabled={logLoadingMore || logLoading}
                    onClick={() => void loadMoreMessageLog()}
                  >
                    {logLoadingMore ? "Loading older…" : "Load older messages"}
                  </button>
                ) : null}
              </div>
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
