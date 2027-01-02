import { useEffect, useState, type ReactNode } from "react";
import {
  ASSIGNMENT_CHANGE_SOURCE_LABELS,
  CUSTOMER_ID_CARD_TYPE_OPTIONS,
  MEBA_CONTRIBUTION_CADENCE_LABELS,
  MEBA_CONTROLLER_NOTICE,
  MEBA_DAAKYE_ADULT_AGE,
  SAVINGS_INITIAL_DEPOSIT_GHS,
  SUSU_COMMISSION_DEBIT_TAG,
  SUSU_COMMISSION_REFUND_TAG,
  ageInFullYears,
  formatAccountAmount,
  formatGhanaCardInput,
  formatIdCardTypeLabel,
  isMebaDaakyeAccount,
  isOpeningChargeInitialDepositNote,
  ledgerDisplayReason,
  mebaContributionPeriodLabel,
  mebaWithdrawalUnlocked,
  resolveMebaWithdrawalHold,
  hasAnyPermission,
  type CustomerAssignmentHistory
} from "@bms/shared";
import type { AccountType, Customer } from "../app/api";
import {
  listCustomerAssignmentHistory,
  postMebaEmergencyWithdrawal,
  scheduleCustomerNextCardDailySusu,
  resetCustomerAccountPin,
  setCustomerSmsAlerts,
  transitionMebaDaakyeToAdult,
  upgradeCustomerKyc
} from "../app/api";
import { SusuReversalDialog } from "../app/SusuReversalDialog";
import { printCustomerAccountStatement } from "../app/customerAccountStatement";
import {
  selectCustomerDetail,
  selectLedgerForCustomer,
  useCustomerLedgerStore
} from "../app/stores/customerLedgerStore";
import { useCustomersStore } from "../app/stores/customersStore";
import { ConfirmDialog } from "./ConfirmDialog";
import { useConfirmDialog } from "../hooks/useConfirmDialog";
import { CustomerFormScansPanel } from "../app/CustomerFormScansPanel";
import { useCustomerFormScansLiveSync } from "../app/hooks/useCustomerFormScansLiveSync";
import { useRoutesStore } from "../app/stores/routesStore";
import { useSusuCycleCommissionStore } from "../app/stores/susuCycleCommissionStore";
import { downloadCustomerLedgerCsv } from "../lib/customerLedgerCsv";
import { formatFieldAgent } from "../lib/formatFieldAgent";
import { useAuth } from "../auth/AuthContext";
import { LedgerPassbookCard } from "./LedgerPassbookCard";
import { SusuPassbookCard } from "./SusuPassbookCard";
import { useToast } from "./Toast";

const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  susu: "Susu",
  savings: "Savings",
  group: "Group",
  meba_daakye: "Meba Daakye"
};

const STATUS_LABELS: Record<Customer["status"], string> = {
  pending_activation: "Pending approval",
  active: "Active",
  rejected: "Rejected",
  suspended: "Suspended",
  inactive: "Inactive",
  dormant: "Dormant",
  closed: "Closed"
};

const STATUS_PILL: Record<Customer["status"], string> = {
  pending_activation: "pending",
  active: "active",
  rejected: "inactive",
  suspended: "inactive",
  inactive: "inactive",
  dormant: "dormant",
  closed: "failed"
};

function InfoRow({ label, value, fullWidth }: { label: string; value: ReactNode; fullWidth?: boolean }) {
  return (
    <div className={`cif-row${fullWidth ? " cif-row--full" : ""}`}>
      <span className="cif-row__label">{label}</span>
      <span className="cif-row__value">{value ?? "—"}</span>
    </div>
  );
}

function Section({
  icon,
  title,
  children
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="cif-block">
      <header className="cif-block__head">
        <span className="cif-block__icon" aria-hidden>
          {icon}
        </span>
        <h3 className="cif-block__title">{title}</h3>
      </header>
      <div className="cif-block__body">{children}</div>
    </section>
  );
}

type Props = {
  customer: Customer;
  branchLabel?: string;
  agentLabel?: string;
  statusLabel?: string;
  /** Load balance and ledger in the main column (not footer actions). Default: active customers only. */
  showFinancials?: boolean;
};

const LEDGER_PAGE_SIZE = 7;

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function daysAgoIsoDate(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatLedgerDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });
  } catch {
    return iso;
  }
}

export function CustomerDetailsView({
  customer: customerProp,
  branchLabel,
  agentLabel,
  statusLabel,
  showFinancials = customerProp.status === "active"
}: Props) {
  const { showToast } = useToast();
  const { user } = useAuth();
  const { confirm, dialogProps } = useConfirmDialog();
  const canResetAccountPin = hasAnyPermission(user?.permissions, ["customers.account_pin.reset"]);
  const [idLightbox, setIdLightbox] = useState(false);
  const [statementFromDate, setStatementFromDate] = useState(() => daysAgoIsoDate(30));
  const [statementToDate, setStatementToDate] = useState(() => todayIsoDate());
  const [susuTransactionId, setSusuTransactionId] = useState<string | null>(null);
  const [ledgerVisibleCount, setLedgerVisibleCount] = useState(LEDGER_PAGE_SIZE);
  const [editingNextDaily, setEditingNextDaily] = useState(false);
  const [nextDailyInput, setNextDailyInput] = useState("");
  const [savingNextDaily, setSavingNextDaily] = useState(false);
  const [upgradingKyc, setUpgradingKyc] = useState(false);
  const [upgradeIdType, setUpgradeIdType] = useState<
    | "ghana_card"
    | "non_citizen_ghana_card"
    | "ecowas_id"
    | "voters_id"
    | "nhis"
    | "drivers_licence"
    | "passport"
  >("non_citizen_ghana_card");
  const [upgradeIdNumber, setUpgradeIdNumber] = useState("");
  const [savingKycUpgrade, setSavingKycUpgrade] = useState(false);
  const [assignmentHistory, setAssignmentHistory] = useState<CustomerAssignmentHistory[]>([]);
  const [emergencyAmount, setEmergencyAmount] = useState("");
  const [emergencyReason, setEmergencyReason] = useState("");
  const [savingEmergency, setSavingEmergency] = useState(false);
  const [savingTransition, setSavingTransition] = useState(false);
  const [smsDraftOn, setSmsDraftOn] = useState(true);
  const [smsReason, setSmsReason] = useState("");
  const [savingSms, setSavingSms] = useState(false);
  const [resettingAccountPin, setResettingAccountPin] = useState(false);

  const liveCustomer = useCustomersStore((s) =>
    s.customers.find((c) => c.id === customerProp.id)
  );
  const routes = useRoutesStore((s) => s.routes);
  const detail = useCustomerLedgerStore((s) => selectCustomerDetail(s, customerProp.id));
  // Prefer store customer so Branch & servicing updates after agent/route transfers.
  const customer = {
    ...customerProp,
    ...(liveCustomer ?? {}),
    ...(detail ?? {})
  };
  const routeLabel = customer.routeId
    ? (routes.find((r) => r.id === customer.routeId)?.name ?? "Assigned route")
    : "—";
  const liveAgentLabel =
    agentLabel ??
    customer.assignedFieldAgentName ??
    formatFieldAgent(customer);
  const ledger = useCustomerLedgerStore((s) => selectLedgerForCustomer(s, customerProp.id));
  const ledgerLoading = useCustomerLedgerStore((s) => Boolean(s.loadingByCustomer[customerProp.id]));
  const ledgerError = useCustomerLedgerStore((s) => s.errorByCustomer[customerProp.id] ?? null);
  const passbookSummary = useSusuCycleCommissionStore(
    (s) => s.summaryByCustomer[customerProp.id]
  );
  const pinStatus = useCustomerLedgerStore((s) => s.pinStatusByCustomer[customerProp.id]);
  const pinStatusFetchedAt = useCustomerLedgerStore((s) => s.pinStatusFetchedAt[customerProp.id]);

  useEffect(() => {
    if (customerProp.routeId || liveCustomer?.routeId) {
      useRoutesStore.getState().hydrate();
    }
  }, [customerProp.routeId, liveCustomer?.routeId]);

  useEffect(() => {
    void useCustomerLedgerStore.getState().ensureDetail(customerProp.id, { force: true });
    let cancelled = false;
    void listCustomerAssignmentHistory(customerProp.id)
      .then((rows) => {
        if (!cancelled) {
          setAssignmentHistory(rows);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAssignmentHistory([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [customerProp.id, liveCustomer?.routeId, liveCustomer?.assignedFieldAgentId]);

  useEffect(() => {
    if (!showFinancials && !canResetAccountPin) {
      return;
    }
    const store = useCustomerLedgerStore.getState();
    if (showFinancials) {
      void store.ensureLedger(customerProp.id, { force: true });
      if ((customerProp.accountType ?? "susu") === "susu") {
        void useSusuCycleCommissionStore
          .getState()
          .ensureCustomerPassbook(customerProp.id, { force: true });
      }
    }
    if (canResetAccountPin) {
      void store.ensurePinStatus(customerProp.id, { force: true });
    }
    store.startLiveSync();
    return () => useCustomerLedgerStore.getState().stopLiveSync();
  }, [customerProp.id, customerProp.accountType, showFinancials, canResetAccountPin]);

  useEffect(() => {
    if (showFinancials) {
      return;
    }
    if ((customerProp.accountType ?? "susu") !== "susu") {
      return;
    }
    if (customerProp.status !== "pending_activation") {
      return;
    }
    void useSusuCycleCommissionStore
      .getState()
      .ensureCustomerPassbook(customerProp.id, { force: true });
  }, [customerProp.id, customerProp.accountType, customerProp.status, showFinancials]);

  const accountLabel = customer.accountType
    ? (ACCOUNT_TYPE_LABELS[customer.accountType] ?? customer.accountType)
    : "—";
  const status = statusLabel ?? STATUS_LABELS[customer.status] ?? customer.status;
  const address = [customer.location, customer.houseNumber].filter(Boolean).join(", ") || "—";
  const isSavings = customer.accountType === "savings";
  const isMeba = isMebaDaakyeAccount(customer.accountType);
  const isSimplifiedKyc = customer.kycTier === "simplified";
  const hasKyc = isSimplifiedKyc
    ? Boolean(customer.photoUrl && customer.kycIntroducer?.ghanaCardNumber)
    : Boolean(customer.photoUrl && customer.idCardPhotoUrl);
  const canUpgradeKyc =
    isSimplifiedKyc &&
    (user?.role === "admin" ||
      user?.role === "super_admin" ||
      user?.role === "coordinator" ||
      user?.role === "branch_manager" ||
      user?.role === "manager");

  async function handleUpgradeKyc() {
    const trimmed = upgradeIdNumber.trim();
    if (trimmed.length < 3) {
      showToast("Enter a valid ID number (at least 3 characters)", "error");
      return;
    }
    setSavingKycUpgrade(true);
    try {
      await upgradeCustomerKyc(customer.id, {
        idCardType: upgradeIdType,
        idCardNumber: trimmed
      });
      await Promise.all([
        useCustomersStore.getState().refreshSilent(),
        useCustomerLedgerStore.getState().ensureDetail(customer.id, { force: true })
      ]);
      setUpgradingKyc(false);
      setUpgradeIdNumber("");
      showToast("Customer upgraded to Full KYC", "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not upgrade KYC", "error");
    } finally {
      setSavingKycUpgrade(false);
    }
  }

  async function handleMebaTransition() {
    setSavingTransition(true);
    try {
      await transitionMebaDaakyeToAdult(customer.id);
      await Promise.all([
        useCustomersStore.getState().refreshSilent(),
        useCustomerLedgerStore.getState().ensureDetail(customer.id, { force: true })
      ]);
      showToast("Meba Daakye unlocked for adult withdrawals", "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not unlock this account", "error");
    } finally {
      setSavingTransition(false);
    }
  }

  async function handleMebaEmergency() {
    const amount = Number(emergencyAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast("Enter an emergency payout amount", "error");
      return;
    }
    if (emergencyReason.trim().length < 8) {
      showToast("Enter a clear emergency reason", "error");
      return;
    }
    setSavingEmergency(true);
    try {
      await postMebaEmergencyWithdrawal(customer.id, {
        amount,
        reason: emergencyReason.trim(),
        transactionBranchId: customer.homeBranchId
      });
      await Promise.all([
        useCustomersStore.getState().refreshSilent(),
        useCustomerLedgerStore.getState().ensureDetail(customer.id, { force: true })
      ]);
      setEmergencyAmount("");
      setEmergencyReason("");
      showToast("Emergency withdrawal posted on the child ledger", "success");
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : "Could not post emergency withdrawal",
        "error"
      );
    } finally {
      setSavingEmergency(false);
    }
  }

  const initials = customer.fullName
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p.charAt(0))
    .join("")
    .toUpperCase();

  useEffect(() => {
    if (!idLightbox) {
      return;
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setIdLightbox(false);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [idLightbox]);

  useEffect(() => {
    setLedgerVisibleCount(LEDGER_PAGE_SIZE);
    setEditingNextDaily(false);
    setNextDailyInput("");
    setUpgradingKyc(false);
    setUpgradeIdType("ghana_card");
    setUpgradeIdNumber("");
    setSmsReason("");
  }, [customerProp.id]);

  const officeCanEditDailySusu =
    user?.role === "admin" ||
    user?.role === "super_admin" ||
    user?.role === "coordinator" ||
    user?.role === "teller" ||
    user?.role === "customer_service";
  const canMebaTransition =
    user?.role === "admin" ||
    user?.role === "super_admin" ||
    user?.role === "coordinator" ||
    user?.role === "customer_service";
  const canMebaEmergency = officeCanEditDailySusu;
  const canManageCustomerSms = user?.role === "admin" || user?.role === "super_admin";
  const canManageFormScans =
    user?.role === "admin" || user?.role === "super_admin" || user?.role === "coordinator";
  useCustomerFormScansLiveSync(canManageFormScans);
  const smsAlertsOn = customer.smsAlertsEnabled !== false;

  useEffect(() => {
    setSmsDraftOn(smsAlertsOn);
  }, [customer.id, smsAlertsOn]);

  async function handleSaveSmsAlerts() {
    if (smsReason.trim().length < 8) {
      showToast("Enter a reason of at least 8 characters", "error");
      return;
    }
    setSavingSms(true);
    try {
      await setCustomerSmsAlerts(customer.id, smsDraftOn, smsReason.trim());
      await Promise.all([
        useCustomersStore.getState().refreshSilent(),
        useCustomerLedgerStore.getState().ensureDetail(customer.id, { force: true })
      ]);
      setSmsReason("");
      showToast(smsDraftOn ? "Customer SMS alerts turned on" : "Customer SMS alerts turned off", "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not update SMS alerts", "error");
    } finally {
      setSavingSms(false);
    }
  }
  const canScheduleDailySusu =
    customer.accountType === "susu" &&
    (customer.status === "active" || customer.status === "pending_activation") &&
    officeCanEditDailySusu;

  const passbook = passbookSummary?.passbook;
  const openPassbookCard =
    passbook?.cards.find((c) => c.cycleNumber === passbook.activeCardNumber) ??
    passbook?.cards.find((c) => c.status === "open") ??
    passbook?.cards[passbook.cards.length - 1];
  const openCardHasCollections = Boolean(
    openPassbookCard &&
      ((openPassbookCard.checkedBoxes ?? 0) > 0 ||
        (openPassbookCard.partialBoxAmount ?? 0) > 0.005 ||
        (openPassbookCard.grossContributions ?? 0) > 0.005)
  );
  const emptyBook =
    customer.status === "pending_activation" ||
    (passbook?.totalGrossCollected ?? 0) <= 0.005 ||
    !openCardHasCollections;

  async function handleSaveNextCardDailySusu(amountOverride?: number | null) {
    const nextValue =
      amountOverride !== undefined ? amountOverride : Number(nextDailyInput.trim());
    if (
      nextValue !== null &&
      (!Number.isFinite(nextValue) || nextValue <= 0)
    ) {
      showToast("Enter a valid daily Susu amount greater than 0", "error");
      return;
    }
    setSavingNextDaily(true);
    try {
      const result = await scheduleCustomerNextCardDailySusu(customer.id, nextValue);
      useCustomersStore.getState().upsertCustomer(result.customer);
      useCustomerLedgerStore.getState().invalidate(customer.id);
      void useCustomerLedgerStore.getState().ensureDetail(customer.id, { force: true });
      useSusuCycleCommissionStore.getState().invalidateCustomerPassbook(customer.id);
      void useSusuCycleCommissionStore.getState().ensureCustomerPassbook(customer.id, { force: true });
      setEditingNextDaily(false);
      setNextDailyInput("");
      if (result.cancelled) {
        showToast("Scheduled next-card daily Susu change cleared", "info");
      } else if (result.appliedImmediately) {
        showToast(
          `Daily Susu updated to GHS ${formatAccountAmount(result.customer.dailyContributionAmount)} for Page #${result.effectiveCardNumber}`,
          "success"
        );
      } else {
        showToast(
          `Scheduled GHS ${formatAccountAmount(result.customer.pendingDailyContributionAmount ?? nextValue ?? 0)} / day — starts automatically on Page #${result.effectiveCardNumber}`,
          "success"
        );
      }
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : "Could not update daily Susu amount",
        "error"
      );
    } finally {
      setSavingNextDaily(false);
    }
  }

  const accountBalance =
    ledger.length > 0 ? ledger[ledger.length - 1]!.balanceAfter : 0;
  const usesOpeningCharge = isSavings || isMeba;
  const hasExplicitOpeningLock =
    customer.lockedBalance != null ||
    customer.savingsLockTiming != null ||
    customer.initialDepositCreditedAt != null ||
    (customer.savingsLockTargetAmount ?? 0) > 0;
  const currentLockedAmount =
    isSavings && !hasExplicitOpeningLock
      ? SAVINGS_INITIAL_DEPOSIT_GHS
      : usesOpeningCharge && hasExplicitOpeningLock
        ? Math.max(0, customer.lockedBalance ?? 0)
        : 0;
  const effectiveLockedAmount = usesOpeningCharge
    ? customer.savingsLockTiming === "withdrawal"
      ? Math.max(currentLockedAmount, customer.savingsLockTargetAmount ?? 0)
      : currentLockedAmount
    : 0;
  const deferredLockOnWithdrawal =
    usesOpeningCharge &&
    customer.savingsLockTiming === "withdrawal" &&
    currentLockedAmount < effectiveLockedAmount;
  const showOpeningCharge =
    isSavings || (isMeba && (hasExplicitOpeningLock || (customer.initialDepositAmount ?? 0) > 0));
  const loanCollateralLocked = Math.max(0, customer.loanCollateralLocked ?? 0);
  const loanReserveAmount = Math.max(0, customer.loanReserveAmount ?? 0);
  const mebaHold = resolveMebaWithdrawalHold(customer, accountBalance);
  const withdrawableBalance = Math.max(
    0,
    accountBalance - effectiveLockedAmount - loanCollateralLocked - loanReserveAmount - mebaHold
  );
  const hasLoanReserve = loanReserveAmount > 0;
  const hasLoanCollateral = loanCollateralLocked > 0;
  const loanBadge = customer.loanQualificationBadge?.trim();
  const ledgerNewestFirst = [...ledger].reverse();
  const displayedLedger = ledgerNewestFirst.slice(0, ledgerVisibleCount);
  const olderEntriesCount = Math.max(0, ledgerNewestFirst.length - ledgerVisibleCount);

  function handleDownloadLedger() {
    if (ledger.length === 0) {
      return;
    }
    try {
      downloadCustomerLedgerCsv(customer, ledger);
      showToast("Ledger CSV downloaded", "success");
    } catch {
      showToast("Failed to download ledger CSV", "error");
    }
  }

  async function handlePrintStatement() {
    if (ledger.length === 0) {
      return;
    }
    try {
      showToast("Preparing statement PDF…", "info");
      await printCustomerAccountStatement({
        customer,
        ledger,
        companyName: user?.tenantName,
        fromDate: statementFromDate,
        toDate: statementToDate
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not print statement", "error");
    }
  }

  function handleShowOlderLedger() {
    setLedgerVisibleCount((count) =>
      Math.min(count + LEDGER_PAGE_SIZE, ledgerNewestFirst.length)
    );
  }

  return (
    <>
      <div className="cif">
        <main className="cif-main">
          <article className="cif-account-card">
            <div className="cif-account-card__chip" aria-hidden />
            <div className="cif-account-card__content">
              <p className="cif-account-card__eyebrow">
                {user?.tenantName?.trim() || "aabanker"} · Customer account
              </p>
              <p className="cif-account-card__number">
                {customer.accountNumber ?? "Pending assignment"}
              </p>
              <p className="cif-account-card__meta">
                <span>{accountLabel}</span>
                <span className="cif-account-card__dot" aria-hidden>
                  ·
                </span>
                <span>{branchLabel ?? "—"}</span>
              </p>
            </div>
            <div className="cif-account-card__pills">
              <span className={`status-pill status-pill--${STATUS_PILL[customer.status]} cif-account-card__status`}>
                {status}
              </span>
              {canResetAccountPin && pinStatus?.pinLocked ? (
                <span className="status-pill status-pill--failed cif-account-card__status" role="status">
                  PIN locked
                </span>
              ) : null}
            </div>
          </article>

          {loanBadge ? (
            <p className="cif-loan-badge" role="status">
              <span className="status-pill status-pill--active">{loanBadge}</span>
              <span className="muted">
                Qualifies for a Susu-secured loan based on account consistency.
              </span>
            </p>
          ) : null}

          {showFinancials ? (
            <Section
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="12" y1="1" x2="12" y2="23" />
                  <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
                </svg>
              }
              title="Account balance & ledger"
            >
              <div className="cif-financial">
                <div className="cif-financial__balances">
                  <div className="cif-financial__balance cif-financial__balance--primary">
                    <span className="cif-financial__balance-label">Account balance</span>
                    <strong className="cif-financial__balance-value">
                      {ledgerLoading ? "…" : `GHS ${formatAccountAmount(accountBalance)}`}
                    </strong>
                  </div>
                  {(isSavings || isMeba || hasLoanReserve || hasLoanCollateral) ? (
                    <div className="cif-financial__balance">
                      <span className="cif-financial__balance-label">Withdrawable</span>
                      <strong className="cif-financial__balance-value">
                        {ledgerLoading ? "…" : `GHS ${formatAccountAmount(withdrawableBalance)}`}
                      </strong>
                    </div>
                  ) : null}
                  {isMeba && mebaHold > 0 ? (
                    <div className="cif-financial__balance">
                      <span className="cif-financial__balance-label">Child savings hold</span>
                      <strong className="cif-financial__balance-value">
                        GHS {formatAccountAmount(mebaHold)}
                      </strong>
                    </div>
                  ) : null}
                  {showOpeningCharge ? (
                    <div className="cif-financial__balance">
                      <span className="cif-financial__balance-label">
                        {deferredLockOnWithdrawal
                          ? "Locked (on withdrawal)"
                          : isMeba
                            ? "Locked (opening charge)"
                            : "Locked (savings min)"}
                      </span>
                      <strong className="cif-financial__balance-value">
                        {deferredLockOnWithdrawal
                          ? `GHS ${formatAccountAmount(currentLockedAmount)} (min GHS ${formatAccountAmount(effectiveLockedAmount)})`
                          : `GHS ${formatAccountAmount(currentLockedAmount)}`}
                      </strong>
                    </div>
                  ) : null}
                  {hasLoanCollateral ? (
                    <div className="cif-financial__balance">
                      <span className="cif-financial__balance-label">Passbook collateral</span>
                      <strong className="cif-financial__balance-value">
                        GHS {formatAccountAmount(loanCollateralLocked)}
                      </strong>
                    </div>
                  ) : null}
                  {hasLoanReserve ? (
                    <div className="cif-financial__balance">
                      <span className="cif-financial__balance-label">Loan repayment reserve</span>
                      <strong className="cif-financial__balance-value">
                        GHS {formatAccountAmount(loanReserveAmount)}
                      </strong>
                    </div>
                  ) : null}
                </div>
                {hasLoanCollateral ? (
                  <p className="muted" role="status">
                    GHS {formatAccountAmount(loanCollateralLocked)} is locked as passbook collateral for
                    the open loan term and cannot be withdrawn until the loan is closed.
                  </p>
                ) : null}
                {hasLoanReserve ? (
                  <p className="muted" role="status">
                    GHS {formatAccountAmount(loanReserveAmount)} is held for the next loan installment and
                    cannot be withdrawn while the loan is open (Susu↔Loans bridge).
                  </p>
                ) : null}
                {isMeba ? (
                  <p className="muted" role="status">
                    {MEBA_CONTROLLER_NOTICE} Ordinary withdrawals follow the company Meba policy
                    snapshotted on this account. Deposits and withdrawals show on the passbook below.
                  </p>
                ) : null}

                {customer.accountType === "susu" ? (
                  <SusuPassbookCard customerId={customer.id} customerName={customer.fullName} />
                ) : null}
                {isSavings || isMeba ? (
                  <LedgerPassbookCard
                    customerId={customer.id}
                    accountType={isMeba ? "meba_daakye" : "savings"}
                    customerName={customer.fullName}
                    accountNumber={customer.accountNumber}
                    controllerName={customer.mebaDaakye?.guardian.fullName}
                  />
                ) : null}

                {ledgerError ? (
                  <p className="cif-empty muted" role="status">
                    {ledgerError}
                  </p>
                ) : ledgerLoading ? (
                  <p className="cif-empty muted">Loading ledger…</p>
                ) : (
                  <>
                    <div className="cif-ledger-toolbar">
                      <span className="muted cif-ledger-toolbar__hint">
                        {ledgerNewestFirst.length === 0
                          ? "No ledger entries yet"
                          : `Showing ${displayedLedger.length} of ${ledgerNewestFirst.length} entries (newest first)`}
                      </span>
                      <div className="cif-ledger-toolbar__actions">
                        <label className="field cif-ledger-toolbar__date">
                          <span>From</span>
                          <input
                            type="date"
                            value={statementFromDate}
                            max={statementToDate || undefined}
                            onChange={(e) => setStatementFromDate(e.target.value)}
                          />
                        </label>
                        <label className="field cif-ledger-toolbar__date">
                          <span>To</span>
                          <input
                            type="date"
                            value={statementToDate}
                            min={statementFromDate || undefined}
                            onChange={(e) => setStatementToDate(e.target.value)}
                          />
                        </label>
                        <button
                          type="button"
                          className="button secondary cif-ledger-toolbar__download"
                          disabled={ledgerLoading || ledger.length === 0}
                          onClick={() => void handlePrintStatement()}
                        >
                          Print statement
                        </button>
                        <button
                          type="button"
                          className="button secondary cif-ledger-toolbar__download"
                          disabled={ledgerLoading || ledger.length === 0}
                          onClick={handleDownloadLedger}
                        >
                          Download CSV
                        </button>
                      </div>
                    </div>
                    {ledgerNewestFirst.length === 0 ? null : (
                      <>
                    <div className="cif-ledger" role="table" aria-label="Recent ledger entries">
                      <div className="cif-ledger__head cif-ledger__head--bold" role="row">
                        <span role="columnheader">
                          <strong>Date</strong>
                        </span>
                        <span role="columnheader">
                          <strong>Type</strong>
                        </span>
                        <span role="columnheader">
                          <strong>Amount</strong>
                        </span>
                        <span role="columnheader">
                          <strong>Recorded by</strong>
                        </span>
                        <span role="columnheader">
                          <strong>Balance after</strong>
                        </span>
                      </div>
                      {displayedLedger.map((entry) => {
                        const isSavingsInitialDeposit =
                          entry.transactionType === "deposit" &&
                          isOpeningChargeInitialDepositNote(entry.notes);
                        const susuDetail =
                          entry.transactionType === "daily_susu" ||
                          entry.transactionType === "susu_reversal" ||
                          isSavingsInitialDeposit;
                        const settledShortage = Boolean(
                          entry.notes?.toLowerCase().includes("settled shortage")
                        );
                        const isSusuCommissionDebit = Boolean(
                          entry.notes?.toLowerCase().includes(SUSU_COMMISSION_DEBIT_TAG)
                        );
                        const isSusuCommissionRefund = Boolean(
                          entry.notes?.toLowerCase().includes(SUSU_COMMISSION_REFUND_TAG)
                        );
                        const typeLabel =
                          entry.transactionType === "susu_reversal"
                            ? "Reversal"
                            : isSusuCommissionDebit
                              ? "Debit (commission)"
                              : isSusuCommissionRefund
                                ? "Commission refund"
                                : settledShortage
                                  ? "Settled shortage"
                                  : entry.entryType === "credit"
                                    ? "Credit"
                                    : "Debit";
                        const cleanTitle = ledgerDisplayReason(entry.notes);
                        const cells = (
                          <>
                            <span>{formatLedgerDate(entry.createdAt)}</span>
                            <span
                              className={`cif-ledger__type--${entry.entryType}`}
                              title={cleanTitle ?? undefined}
                            >
                              {typeLabel}
                              {entry.reversalStatus === "reversed" ? " · Reversed" : ""}
                            </span>
                            <span>GHS {formatAccountAmount(entry.amount)}</span>
                            <span
                              className="cif-ledger__by"
                              title={
                                isSusuCommissionDebit || isSusuCommissionRefund
                                  ? "System · Susu commission"
                                  : (entry.performedByName ?? entry.recordedByName ?? undefined)
                              }
                            >
                              {isSusuCommissionDebit || isSusuCommissionRefund
                                ? "System"
                                : (entry.performedByName ?? entry.recordedByName ?? "—")}
                            </span>
                            <span>GHS {formatAccountAmount(entry.balanceAfter)}</span>
                          </>
                        );
                        return susuDetail ? (
                          <button
                            type="button"
                            className="cif-ledger__row"
                            key={entry.id}
                            aria-label={`Reverse collection, ${typeLabel} GHS ${formatAccountAmount(entry.amount)}`}
                            onClick={() => setSusuTransactionId(entry.transactionId)}
                          >
                            {cells}
                          </button>
                        ) : (
                          <div className="cif-ledger__row" role="row" key={entry.id}>
                            {cells}
                          </div>
                        );
                      })}
                    </div>
                    {olderEntriesCount > 0 ? (
                      <button
                        type="button"
                        className="button secondary cif-ledger__more"
                        onClick={handleShowOlderLedger}
                      >
                        Show older entries ({olderEntriesCount} more)
                      </button>
                    ) : null}
                      </>
                    )}
                  </>
                )}
                <p className="cif-footnote muted">
                  Post deposits or withdrawals from Susu → Branch counter.
                </p>
              </div>
            </Section>
          ) : null}

          <div className="cif-metrics" role="list">
            <div className="cif-metric" role="listitem">
              <span className="cif-metric__label">
                {isMeba ? "Contribution plan" : "Daily plan"}
              </span>
              <strong className="cif-metric__value">
                {customer.dailyContributionAmount > 0
                  ? `GHS ${formatAccountAmount(customer.dailyContributionAmount)}${
                      isMeba
                        ? mebaContributionPeriodLabel(customer.mebaDaakye?.contributionCadence)
                        : ""
                    }`
                  : isMeba
                    ? MEBA_CONTRIBUTION_CADENCE_LABELS[
                        customer.mebaDaakye?.contributionCadence ?? "flexible"
                      ]
                    : "—"}
              </strong>
            </div>
            <div className="cif-metric" role="listitem">
              <span className="cif-metric__label">KYC</span>
              <strong
                className={`cif-metric__value${
                  isSimplifiedKyc
                    ? " cif-metric__value--warn"
                    : hasKyc
                      ? " cif-metric__value--ok"
                      : ""
                }`}
              >
                {isSimplifiedKyc ? "Tier 1 · Simplified" : hasKyc ? "Full KYC" : "Incomplete"}
              </strong>
            </div>
            <div className="cif-metric" role="listitem">
              <span className="cif-metric__label">Field agent</span>
              <strong className="cif-metric__value cif-metric__value--truncate">
                {liveAgentLabel}
              </strong>
            </div>
          </div>

          {customer.status === "pending_activation" ? (
            <div className="cif-alert cif-alert--info" role="status">
              Awaiting coordinator approval — confirm portrait and ID on the right before you approve.
            </div>
          ) : null}

          {customer.rejectionReason ? (
            <div className="cif-alert cif-alert--danger" role="status">
              <strong>Rejected</strong> — {customer.rejectionReason}
            </div>
          ) : null}

          {isSimplifiedKyc ? (
            <div className="cif-kyc-upgrade-box" role="status">
              <div className="cif-kyc-upgrade-box__head">
                <div>
                  <span className="kyc-tier-badge kyc-tier-badge--simplified">
                    Tier 1 · Simplified KYC
                  </span>
                  <p className="muted" style={{ margin: "0.35rem 0 0" }}>
                    BoG low-value Susu account backed by a verified Ghana Card local introducer.
                    Loans and investments remain locked until upgraded with a valid national or
                    foreign ID.
                  </p>
                </div>
                {canUpgradeKyc && !upgradingKyc ? (
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => setUpgradingKyc(true)}
                  >
                    Upgrade to Full KYC
                  </button>
                ) : null}
              </div>

              {upgradingKyc ? (
                <div className="cif-kyc-upgrade-box__form">
                  <label className="field">
                    <span>ID card type</span>
                    <select
                      value={upgradeIdType}
                      onChange={(e) => {
                        const nextType = e.target.value as typeof upgradeIdType;
                        setUpgradeIdType(nextType);
                        if (nextType === "ghana_card" && upgradeIdNumber) {
                          setUpgradeIdNumber(formatGhanaCardInput(upgradeIdNumber));
                        }
                      }}
                    >
                      {CUSTOMER_ID_CARD_TYPE_OPTIONS.filter((o) => !o.isSimplifiedKyc).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>ID number</span>
                    <input
                      value={upgradeIdNumber}
                      inputMode={upgradeIdType === "ghana_card" ? "numeric" : undefined}
                      onChange={(e) =>
                        setUpgradeIdNumber(
                          upgradeIdType === "ghana_card"
                            ? formatGhanaCardInput(e.target.value)
                            : e.target.value
                        )
                      }
                      placeholder={
                        CUSTOMER_ID_CARD_TYPE_OPTIONS.find((o) => o.value === upgradeIdType)
                          ?.placeholder ?? "Enter ID number"
                      }
                    />
                  </label>
                  <div className="cif-kyc-upgrade-box__actions">
                    <button
                      type="button"
                      className="button"
                      disabled={savingKycUpgrade}
                      onClick={() => void handleUpgradeKyc()}
                    >
                      {savingKycUpgrade ? "Upgrading…" : "Confirm Full KYC upgrade"}
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={savingKycUpgrade}
                      onClick={() => setUpgradingKyc(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="cif-blocks">
            <Section
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
              }
              title="Personal details"
            >
              <div className="cif-grid">
                <InfoRow label="Full legal name" value={customer.fullName} fullWidth />
                <InfoRow label="Mobile" value={customer.phone} />
                <InfoRow label="Email" value={customer.email || "—"} />
                <InfoRow
                  label="Date of birth"
                  value={
                    customer.dateOfBirth
                      ? new Date(`${customer.dateOfBirth}T00:00:00`).toLocaleDateString("en-GB", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric"
                        })
                      : "Not provided"
                  }
                />
                <InfoRow
                  label="Occupation"
                  value={customer.occupation?.trim() ? customer.occupation : "Not provided"}
                />
                <InfoRow
                  label={formatIdCardTypeLabel(customer.idCardType)}
                  value={
                    isSimplifiedKyc
                      ? "No national ID (Tier 1 · Simplified KYC)"
                      : customer.idCardNumber
                  }
                />
                {customer.nationality ? (
                  <InfoRow label="Nationality" value={customer.nationality} />
                ) : null}
                {customer.kycIntroducer ? (
                  <InfoRow
                    label="Local introducer (Ghana Card)"
                    value={`${customer.kycIntroducer.fullName} (${customer.kycIntroducer.relationship}) · ${customer.kycIntroducer.phone} · ${customer.kycIntroducer.ghanaCardNumber}`}
                    fullWidth
                  />
                ) : null}
                <InfoRow label="Address" value={address} fullWidth />
              </div>
            </Section>

            {canResetAccountPin ? (
              <Section
                icon={
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="5" y="11" width="14" height="10" rx="2" />
                    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                  </svg>
                }
                title="Customer app PIN"
              >
                <div className="cif-pin-status" role="status">
                  {pinStatus?.pinLocked ? (
                    <span className="status-pill status-pill--failed">PIN locked</span>
                  ) : pinStatus?.pinSet ? (
                    <span className="status-pill status-pill--active">PIN not locked</span>
                  ) : pinStatus ? (
                    <span className="status-pill status-pill--pending">No PIN set</span>
                  ) : pinStatusFetchedAt ? (
                    <span className="muted">PIN status unavailable</span>
                  ) : (
                    <span className="muted">Checking PIN status…</span>
                  )}
                  {pinStatus?.securityLocked ? (
                    <span className="status-pill status-pill--failed">Security question locked</span>
                  ) : null}
                </div>
                <p className="muted" style={{ margin: "0.65rem 0 0" }}>
                  {pinStatus?.pinLocked
                    ? "This phone’s app PIN is locked after 3 wrong tries. Reset it after checking the customer’s ID in the office. The customer then signs in with an SMS code and sets a new PIN for every account on this number."
                    : "This PIN opens every account on this phone. Reset it after checking the customer’s ID in the office. The customer then signs in with an SMS code and sets a new PIN."}
                </p>
                <button
                  type="button"
                  className="button secondary"
                  style={{ marginTop: "0.75rem" }}
                  disabled={resettingAccountPin}
                  onClick={() => {
                    void (async () => {
                      const ok = await confirm({
                        title: "Reset customer PIN",
                        message:
                          "Reset this phone’s app PIN? Susu, Savings, and Meba Daakye on this number will use the new PIN after SMS sign-in.",
                        confirmLabel: "Reset customer PIN",
                        danger: true
                      });
                      if (!ok) {
                        return;
                      }
                      setResettingAccountPin(true);
                      try {
                        await resetCustomerAccountPin(customer.id);
                        await useCustomerLedgerStore.getState().ensurePinStatus(customer.id, { force: true });
                        showToast("Customer app PIN reset", "success");
                      } catch (error) {
                        showToast(error instanceof Error ? error.message : "Could not reset PIN", "error");
                      } finally {
                        setResettingAccountPin(false);
                      }
                    })();
                  }}
                >
                  {resettingAccountPin ? "Resetting…" : "Reset customer PIN"}
                </button>
              </Section>
            ) : null}

            <Section
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              }
              title="SMS alerts"
            >
              <div className="cif-grid">
                <InfoRow label="Alerts" value={smsAlertsOn ? "On" : "Off"} />
                <InfoRow
                  label="Monthly SMS fee"
                  value={smsAlertsOn ? "Charged when the company fee is on" : "Skipped"}
                />
              </div>
              {canManageCustomerSms ? (
                <div className="stack-form" style={{ marginTop: "0.75rem" }}>
                  <p className="muted" style={{ margin: 0 }}>
                    Turning this off stops every SMS to this customer and skips the monthly SMS
                    fee. It does not change the account balance. The reason is stored in the audit
                    log.
                  </p>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={smsDraftOn}
                      disabled={savingSms}
                      onChange={(e) => setSmsDraftOn(e.target.checked)}
                    />
                    <span>Send SMS alerts to this customer</span>
                  </label>
                  <label className="field">
                    <span>Reason</span>
                    <input
                      type="text"
                      value={smsReason}
                      maxLength={500}
                      placeholder="Why this customer should or should not receive SMS"
                      onChange={(e) => setSmsReason(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={savingSms || smsDraftOn === smsAlertsOn}
                    onClick={() => void handleSaveSmsAlerts()}
                  >
                    {savingSms ? "Saving…" : "Save SMS preference"}
                  </button>
                </div>
              ) : (
                <p className="muted" style={{ margin: "0.75rem 0 0" }}>
                  Only an admin can change this. Coordinators can see the setting and cannot turn
                  alerts off.
                </p>
              )}
            </Section>

            <Section
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="2" y="5" width="20" height="14" rx="2" />
                  <path d="M2 10h20" />
                </svg>
              }
              title="Account & product"
            >
              <div className="cif-grid">
                <InfoRow label="Product type" value={accountLabel} />
                <InfoRow
                  label="Contribution"
                  value={
                    customer.dailyContributionAmount > 0
                      ? `GHS ${formatAccountAmount(customer.dailyContributionAmount)}${
                          isMeba
                            ? mebaContributionPeriodLabel(customer.mebaDaakye?.contributionCadence)
                            : " / day"
                        }`
                      : isMeba
                        ? MEBA_CONTRIBUTION_CADENCE_LABELS[
                            customer.mebaDaakye?.contributionCadence ?? "flexible"
                          ]
                        : "Not configured"
                  }
                />
                {isMeba && customer.mebaDaakye?.targetAmount ? (
                  <InfoRow
                    label="Target"
                    value={`GHS ${formatAccountAmount(customer.mebaDaakye.targetAmount)}`}
                  />
                ) : null}
                {isMeba && customer.mebaDaakye?.maturityDate ? (
                  <InfoRow label="Maturity" value={customer.mebaDaakye.maturityDate} />
                ) : null}
                {canScheduleDailySusu && emptyBook ? (
                  <InfoRow
                    label="Rate change"
                    fullWidth
                    value="No collections yet — a correction applies to this card immediately, not the next book."
                  />
                ) : null}
                {customer.accountType === "susu" && customer.pendingDailyContributionAmount ? (
                  <InfoRow
                    label="Next card rate"
                    fullWidth
                    value={
                      <span className="cif-next-daily-pill">
                        <strong>
                          GHS {formatAccountAmount(customer.pendingDailyContributionAmount)} / day
                        </strong>{" "}
                        <span className="muted">(starts automatically on the next new card)</span>
                      </span>
                    }
                  />
                ) : null}
                {canScheduleDailySusu ? (
                  <div className="cif-row cif-row--full cif-next-daily-box">
                    {!editingNextDaily ? (
                      <div className="cif-next-daily-actions">
                        <button
                          type="button"
                          className="button secondary"
                          disabled={savingNextDaily}
                          onClick={() => {
                            setNextDailyInput(
                              String(
                                customer.pendingDailyContributionAmount ??
                                  (customer.dailyContributionAmount > 0
                                    ? customer.dailyContributionAmount
                                    : "")
                              )
                            );
                            setEditingNextDaily(true);
                          }}
                        >
                          {emptyBook
                            ? "Correct daily Susu"
                            : customer.pendingDailyContributionAmount
                              ? "Edit next card daily Susu"
                              : "Change daily Susu (next card)"}
                        </button>
                        {!emptyBook && customer.pendingDailyContributionAmount ? (
                          <button
                            type="button"
                            className="button secondary"
                            disabled={savingNextDaily}
                            onClick={() => void handleSaveNextCardDailySusu(null)}
                          >
                            Cancel scheduled change
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <div className="cif-next-daily-editor">
                        <p className="muted cif-next-daily-hint">
                          {emptyBook ? (
                            <>
                              No collections on this card yet. The new amount applies immediately so
                              the first page uses the correct daily figure (for example if the
                              mobilizer entered the wrong rate).
                            </>
                          ) : (
                            <>
                              Current card stays at{" "}
                              <strong>
                                GHS {formatAccountAmount(customer.dailyContributionAmount)} / box
                              </strong>{" "}
                              to avoid conflicts. The new amount starts automatically when the next
                              card opens.
                            </>
                          )}
                        </p>
                        <div className="cif-next-daily-controls">
                          <label className="field">
                            <span>New daily Susu (GHS)</span>
                            <input
                              type="number"
                              min="0.01"
                              step="0.01"
                              inputMode="decimal"
                              value={nextDailyInput}
                              onChange={(e) => setNextDailyInput(e.target.value)}
                              placeholder="e.g. 10.00"
                              autoFocus
                            />
                          </label>
                          <button
                            type="button"
                            className="button"
                            disabled={savingNextDaily}
                            onClick={() => void handleSaveNextCardDailySusu()}
                          >
                            {savingNextDaily
                              ? "Saving…"
                              : emptyBook
                                ? "Save daily Susu"
                                : "Save for next card"}
                          </button>
                          <button
                            type="button"
                            className="button secondary"
                            disabled={savingNextDaily}
                            onClick={() => {
                              setEditingNextDaily(false);
                              setNextDailyInput("");
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}
                {showOpeningCharge ? (
                  <>
                    {customer.initialDepositAmount != null && customer.initialDepositAmount > 0 ? (
                      <InfoRow
                        label="Initial deposit"
                        value={`GHS ${formatAccountAmount(customer.initialDepositAmount)}${
                          customer.status === "pending_activation"
                            ? " (credits on approval)"
                            : customer.initialDepositCreditedAt
                              ? " (credited)"
                              : ""
                        }`}
                      />
                    ) : null}
                    <InfoRow
                      label="Locked balance"
                      value={
                        deferredLockOnWithdrawal
                          ? `GHS ${formatAccountAmount(currentLockedAmount)} (GHS ${formatAccountAmount(effectiveLockedAmount)} locks on withdrawal)`
                          : `GHS ${formatAccountAmount(currentLockedAmount)}`
                      }
                    />
                    <InfoRow
                      label="Lock timing"
                      value={
                        customer.savingsLockTiming === "withdrawal"
                          ? "On customer withdrawal"
                          : customer.savingsLockTiming === "first_collection" ||
                              customer.savingsLockTiming === "cycle_maturity"
                            ? "Locked on approval"
                            : customer.savingsOpeningFeeCollected === true
                              ? "Cash collected"
                              : customer.savingsOpeningFeeCollected === false
                                ? "Deduct from deposits"
                                : "—"
                      }
                    />
                    <p className="cif-footnote muted">
                      {deferredLockOnWithdrawal
                        ? "Minimum locked balance will be held on the customer's first withdrawal."
                        : "Locked amount cannot be withdrawn by the customer."}
                    </p>
                  </>
                ) : null}
              </div>
            </Section>

            <Section
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
                </svg>
              }
              title={isMeba ? "Controller (not the owner)" : "Next of kin"}
            >
              {isMeba && customer.mebaDaakye ? (
                <div className="cif-grid">
                  <InfoRow label="Name" value={customer.mebaDaakye.guardian.fullName} fullWidth />
                  <InfoRow label="Relationship" value={customer.mebaDaakye.guardian.relationship} />
                  <InfoRow label="Phone" value={customer.mebaDaakye.guardian.phone} />
                  <InfoRow
                    label="Ghana Card"
                    value={customer.mebaDaakye.guardian.ghanaCardNumber}
                  />
                  <InfoRow
                    label="Linked account"
                    value={
                      customer.mebaDaakye.guardian.controllerCustomerId
                        ? "Yes — existing AABanker customer"
                        : "Not linked"
                    }
                    fullWidth
                  />
                  <p className="muted cif-footnote" style={{ gridColumn: "1 / -1" }}>
                    {MEBA_CONTROLLER_NOTICE}
                  </p>
                  {canMebaTransition &&
                  !customer.mebaDaakye.transitionedAt &&
                  (ageInFullYears(customer.dateOfBirth) ?? 0) >= MEBA_DAAKYE_ADULT_AGE ? (
                    <div style={{ gridColumn: "1 / -1" }}>
                      <button
                        type="button"
                        className="button"
                        disabled={savingTransition}
                        onClick={() => void handleMebaTransition()}
                      >
                        {savingTransition ? "Unlocking…" : "Unlock withdrawals (age 18)"}
                      </button>
                    </div>
                  ) : null}
                  {canMebaEmergency &&
                  customer.status === "active" &&
                  customer.mebaDaakye.emergencyWithdrawalsEnabled !== false &&
                  !mebaWithdrawalUnlocked(customer.mebaDaakye, customer.dateOfBirth) ? (
                    <div className="cif-grid" style={{ gridColumn: "1 / -1" }}>
                      <p className="muted">Emergency withdrawal (skips the child-savings hold)</p>
                      <label className="field">
                        <span>Amount (GHS)</span>
                        <input
                          inputMode="decimal"
                          value={emergencyAmount}
                          onChange={(e) => setEmergencyAmount(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span>Reason</span>
                        <input
                          value={emergencyReason}
                          onChange={(e) => setEmergencyReason(e.target.value)}
                          placeholder="Why this payout is needed"
                        />
                      </label>
                      <button
                        type="button"
                        className="button"
                        disabled={savingEmergency}
                        onClick={() => void handleMebaEmergency()}
                      >
                        {savingEmergency ? "Posting…" : "Post emergency withdrawal"}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : customer.nextOfKin ? (
                <div className="cif-grid">
                  <InfoRow label="Name" value={customer.nextOfKin.fullName} fullWidth />
                  <InfoRow label="Phone" value={customer.nextOfKin.phone} />
                  <InfoRow
                    label="Address"
                    value={
                      [customer.nextOfKin.location, customer.nextOfKin.houseNumber]
                        .filter(Boolean)
                        .join(", ") || "—"
                    }
                    fullWidth
                  />
                </div>
              ) : (
                <p className="cif-empty muted">No next of kin recorded.</p>
              )}
            </Section>

            <Section
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                  <polyline points="9 22 9 12 15 12 15 22" />
                </svg>
              }
              title="Branch & servicing"
            >
              <div className="cif-grid">
                <InfoRow label="Home branch" value={branchLabel ?? "—"} fullWidth />
                <InfoRow label="Assigned mobilizer" value={liveAgentLabel} fullWidth />
                <InfoRow label="Collection route" value={routeLabel} fullWidth />
                {customer.createdByFieldAgentName || customer.createdByFieldAgentId ? (
                  <InfoRow
                    label="Original creator"
                    value={customer.createdByFieldAgentName ?? customer.createdByFieldAgentId ?? "—"}
                    fullWidth
                  />
                ) : null}
              </div>
              {assignmentHistory.length > 0 ? (
                <div className="cif-history">
                  <h4 className="cif-history__title">Assignment history</h4>
                  <ul className="cif-history__list">
                    {assignmentHistory.slice(0, 8).map((item) => (
                      <li key={item.id} className="cif-history__item">
                        <div className="cif-history__row">
                          <strong>
                            {ASSIGNMENT_CHANGE_SOURCE_LABELS[item.changeSource] ?? item.changeSource}
                          </strong>
                          <span className="muted">
                            {new Date(item.createdAt).toLocaleDateString("en-GB", {
                              day: "numeric",
                              month: "short",
                              year: "numeric"
                            })}
                          </span>
                        </div>
                        <div className="cif-history__detail">
                          Route: <span className="muted">{item.previousRouteName ?? "Unassigned"}</span>
                          {" → "}
                          <strong>{item.newRouteName ?? "Unassigned"}</strong>
                        </div>
                        <div className="cif-history__detail">
                          Mobilizer:{" "}
                          <span className="muted">
                            {item.previousFieldAgentName ?? item.previousFieldAgentId ?? "Unassigned"}
                          </span>
                          {" → "}
                          <strong>
                            {item.newFieldAgentName ?? item.newFieldAgentId ?? "Unassigned"}
                          </strong>
                        </div>
                        {item.reason ? (
                          <div className="muted cif-history__reason">
                            {item.reason} · by {item.changedByName ?? item.changedByUserId}
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </Section>
            {canManageFormScans ? (
              <Section icon="▣" title="Filled form">
                <CustomerFormScansPanel customer={customer} compact />
              </Section>
            ) : null}
          </div>
        </main>

        <aside className="cif-rail" aria-label="Identity verification">
          <div className="cif-portrait">
            <div className="cif-portrait__frame">
              {customer.photoUrl ? (
                <img src={customer.photoUrl} alt="" className="cif-portrait__img" />
              ) : (
                <div className="cif-portrait__fallback" aria-hidden>
                  {initials}
                </div>
              )}
              {customer.status === "active" ? (
                <span className="cif-portrait__badge" title="Active account">
                  ✓
                </span>
              ) : null}
            </div>
            <p className="cif-portrait__name">{customer.fullName}</p>
            <p className="cif-portrait__role muted">{accountLabel} customer</p>
          </div>

          <div className="cif-kyc">
            <div className="cif-kyc__head">
              <span className="cif-kyc__title">ID verification</span>
              {customer.idCardPhotoUrl ? (
                <button type="button" className="cif-kyc__view" onClick={() => setIdLightbox(true)}>
                  View full
                </button>
              ) : null}
            </div>
            {customer.idCardPhotoUrl ? (
              <button
                type="button"
                className="cif-kyc__preview"
                onClick={() => setIdLightbox(true)}
                aria-label="Open ID document full size"
              >
                <img src={customer.idCardPhotoUrl} alt="" />
              </button>
            ) : (
              <div className="cif-kyc__missing">
                <span aria-hidden>🪪</span>
                <p className="muted">No ID scan on file</p>
              </div>
            )}
          </div>
        </aside>
      </div>

      {idLightbox && customer.idCardPhotoUrl ? (
        <div
          className="cif-lightbox"
          role="dialog"
          aria-label="ID document"
          onClick={() => setIdLightbox(false)}
        >
          <div className="cif-lightbox__panel" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="cif-lightbox__close"
              onClick={() => setIdLightbox(false)}
              aria-label="Close"
            >
              ✕
            </button>
            <img src={customer.idCardPhotoUrl} alt={`ID document for ${customer.fullName}`} />
            <p className="cif-lightbox__caption muted">
              {customer.idCardNumber} · {customer.fullName}
            </p>
          </div>
        </div>
      ) : null}
      <SusuReversalDialog
        open={susuTransactionId != null}
        transactionId={susuTransactionId}
        onClose={() => setSusuTransactionId(null)}
        onCompleted={() => {
          const store = useCustomerLedgerStore.getState();
          store.invalidate(customerProp.id);
          void store.ensureLedger(customerProp.id, { force: true });
          const passbookStore = useSusuCycleCommissionStore.getState();
          passbookStore.invalidateCustomerPassbook(customerProp.id);
          void passbookStore.ensureCustomerPassbook(customerProp.id, { force: true });
        }}
      />
      <ConfirmDialog {...dialogProps} />
    </>
  );
}
