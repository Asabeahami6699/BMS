import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import {
  SUSU_COMMISSION_DEBIT_TAG,
  SUSU_COMMISSION_REFUND_TAG,
  accountTypeRequiresSusuBankProduct,
  bankProductDisplayLabel,
  bankProductsForBranchCounter,
  bankProductsForSubscription,
  evaluateWalkInWithdrawalVerification,
  withdrawalVerificationRequirementMessage,
  type Permission,
  type TenantProductModule,
  formatAccountAmount,
  MEBA_CONTROLLER_NOTICE,
  isMebaDaakyeAccount,
  isOpeningChargeInitialDepositNote
} from "@bms/shared";
import type { AppRole } from "./api";
import { BranchCounterFloatPanel } from "./BranchCounterFloatPanel";
import { BranchCounterPayoutQueue } from "./BranchCounterPayoutQueue";
import { BranchCounterCashCalculator } from "./BranchCounterCashCalculator";
import { BranchCounterStatementPanel } from "./BranchCounterStatement";
import { CustomerVerifyModal } from "./CustomerVerifyModal";
import { SusuReversalDialog } from "./SusuReversalDialog";
import { filterRowsBySearch } from "../components/AdminDataTable";
import { useToast } from "../components/Toast";
import { useTransactionPin } from "../auth/TransactionPinProvider";
import { ensureTransactionStepUpForRole } from "../lib/ensureTransactionStepUp";
import { balancesFromLedger } from "../lib/customerBalance";
import {
  checkTillFloatForTransaction,
  projectedFloatBalance,
  roleRequiresBranchFloat
} from "../lib/branchFloatBalance";
import { downloadCustomerLedgerCsv } from "../lib/customerLedgerCsv";
import {
  selectCustomerDetail,
  useCustomerLedgerStore
} from "./stores/customerLedgerStore";
import { printCustomerAccountStatement } from "./customerAccountStatement";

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
import { toUserFacingError } from "../lib/networkError";
import { useAuth } from "../auth/AuthContext";
import {
  selectActiveCustomers,
  selectLedgerForCustomer,
  useBranchCounterStore
} from "./stores/branchCounterStore";

type TxType = "daily_susu" | "deposit" | "withdrawal";

const TX_LABELS: Record<TxType, string> = {
  deposit: "Deposit",
  withdrawal: "Withdrawal",
  daily_susu: "Daily Susu"
};

function formatAccountTypeLabel(accountType?: string | null): string {
  if (!accountType) {
    return "";
  }
  const normalized = accountType.toLowerCase();
  if (normalized === "susu") return "Susu";
  if (normalized === "savings") return "Savings";
  if (normalized === "current") return "Current";
  if (normalized === "group") return "Group";
  if (normalized === "meba_daakye") return "Meba Daakye";
  return accountType.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

const QUICK_AMOUNTS = [20, 50, 100, 200, 500];

function allowedTransactionTypes(role: AppRole, _permissions: Permission[] | undefined): TxType[] {
  if (role === "teller" || role === "coordinator" || role === "admin" || role === "field_agent") {
    // Branch counter posts walk-in deposit/withdrawal only. Daily Susu is via agents/callover.
    return ["deposit", "withdrawal"];
  }
  return [];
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

type Props = {
  role: AppRole;
  permissions?: Permission[];
  modules?: TenantProductModule[];
  /** When true, renders inside the unified Teller Counter page without a duplicate page title. */
  embedded?: boolean;
};

export function BranchCounterCard({ role, permissions, modules, embedded = false }: Props) {
  const { showToast } = useToast();
  const { user } = useAuth();
  const { requestStepUp } = useTransactionPin();
  const [searchParams, setSearchParams] = useSearchParams();
  const txTypes = allowedTransactionTypes(role, permissions);
  const isHeadOfficeRole = role === "admin" || role === "auditor" || role === "accountant";

  const [search, setSearch] = useState("");
  const [type, setType] = useState<TxType>(txTypes[0] ?? "deposit");
  const [statementFromDate, setStatementFromDate] = useState(() => daysAgoIsoDate(30));
  const [statementToDate, setStatementToDate] = useState(() => todayIsoDate());
  const postLock = useRef(false);
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [bankProductId, setBankProductId] = useState("");
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [verifiedCustomerId, setVerifiedCustomerId] = useState<string | null>(null);
  const [heroPhotoFailed, setHeroPhotoFailed] = useState(false);
  const [susuTransactionId, setSusuTransactionId] = useState<string | null>(null);

  const {
    customers,
    branches,
    statement,
    statementBranchId,
    statementDate,
    transactionBranchId,
    selectedCustomerId,
    loading,
    refreshing,
    statementLoading,
    ledgerLoading,
    posting,
    error,
    sessionExpired,
    lastFetchedAt,
    liveSyncActive,
    hydrate,
    startLiveSync,
    stopLiveSync,
    initBranchScope,
    setStatementBranchId,
    setStatementDate,
    setTransactionBranchId,
    selectCustomer,
    postTransaction,
    floatSession,
    floatSummary,
    pendingFloatRequests,
    allowCrossBranchWithdrawals,
    withdrawalVerificationMode,
    bankProducts,
    refresh
  } = useBranchCounterStore(
    useShallow((s) => ({
      customers: s.customers,
      branches: s.branches,
      statement: s.statement,
      statementBranchId: s.statementBranchId,
      statementDate: s.statementDate,
      transactionBranchId: s.transactionBranchId,
      selectedCustomerId: s.selectedCustomerId,
      loading: s.loading,
      refreshing: s.refreshing,
      statementLoading: s.statementLoading,
      ledgerLoading: s.ledgerLoading,
      posting: s.posting,
      error: s.error,
      sessionExpired: s.sessionExpired,
      lastFetchedAt: s.lastFetchedAt,
      liveSyncActive: s.liveSyncActive,
      hydrate: s.hydrate,
      startLiveSync: s.startLiveSync,
      stopLiveSync: s.stopLiveSync,
      initBranchScope: s.initBranchScope,
      setStatementBranchId: s.setStatementBranchId,
      setStatementDate: s.setStatementDate,
      setTransactionBranchId: s.setTransactionBranchId,
      selectCustomer: s.selectCustomer,
      postTransaction: s.postTransaction,
      floatSession: s.floatSession,
      floatSummary: s.floatSummary,
      pendingFloatRequests: s.pendingFloatRequests,
      allowCrossBranchWithdrawals: s.allowCrossBranchWithdrawals,
      withdrawalVerificationMode: s.withdrawalVerificationMode,
      bankProducts: s.bankProducts,
      refresh: s.refresh
    }))
  );

  const tillBlocksPosting =
    roleRequiresBranchFloat(role) &&
    floatSummary != null &&
    !floatSummary.canTransact;

  const parsedAmount = Number(amount);
  const amountValid = Number.isFinite(parsedAmount) && parsedAmount > 0;
  const floatCheck =
    amountValid && floatSummary
      ? checkTillFloatForTransaction({ role, type, amount: parsedAmount, floatSummary })
      : null;
  const floatInsufficient = floatCheck != null && !floatCheck.ok;
  const projectedTillBalance =
    amountValid && floatSummary
      ? projectedFloatBalance(floatSummary, type, parsedAmount)
      : null;
  const showFloatBalance = roleRequiresBranchFloat(role) && floatSummary?.canTransact;

  const ledger = useBranchCounterStore(
    useShallow((s) => selectLedgerForCustomer(s, selectedCustomerId))
  );
  const customerDetail = useCustomerLedgerStore((s) =>
    selectCustomerDetail(s, selectedCustomerId)
  );

  useEffect(() => {
    initBranchScope(isHeadOfficeRole);
    hydrate();
    startLiveSync();
    return () => stopLiveSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount lifecycle
  }, []);

  useEffect(() => {
    if (!selectedCustomerId) {
      return;
    }
    void useCustomerLedgerStore.getState().ensureDetail(selectedCustomerId, { force: true });
  }, [selectedCustomerId]);

  useEffect(() => {
    const paramId = searchParams.get("customerId");
    if (paramId) {
      selectCustomer(paramId);
    }
  }, [searchParams, selectCustomer]);

  useEffect(() => {
    if (!txTypes.includes(type)) {
      setType(txTypes[0] ?? "deposit");
    }
  }, [txTypes, type]);

  const activeCustomers = useMemo(() => selectActiveCustomers(customers), [customers]);

  const filteredCustomers = useMemo(
    () =>
      filterRowsBySearch(activeCustomers, search, [
        "fullName",
        "phone",
        "accountNumber",
        "idCardNumber"
      ] as (keyof (typeof activeCustomers)[0])[]).slice(0, 10),
    [activeCustomers, search]
  );

  const selectedCustomer = useMemo(() => {
    const fromList = activeCustomers.find((c) => c.id === selectedCustomerId) ?? null;
    if (!fromList) {
      return null;
    }
    if (!customerDetail || customerDetail.id !== fromList.id) {
      return fromList;
    }
    return {
      ...fromList,
      ...customerDetail,
      loanReserveAmount: customerDetail.loanReserveAmount ?? fromList.loanReserveAmount,
      lockedBalance: customerDetail.lockedBalance ?? fromList.lockedBalance,
      withdrawableBalance: customerDetail.withdrawableBalance ?? fromList.withdrawableBalance,
      accountBalance: customerDetail.accountBalance ?? fromList.accountBalance
    };
  }, [activeCustomers, selectedCustomerId, customerDetail]);

  const subscriptionProductsForType = useMemo(() => {
    if (type === "daily_susu") {
      return [];
    }
    return bankProductsForSubscription(bankProducts, modules, type);
  }, [bankProducts, modules, type]);

  const requiresSusuBankProduct = accountTypeRequiresSusuBankProduct(selectedCustomer?.accountType);

  const productsForType = useMemo(() => {
    if (type === "daily_susu") {
      return [];
    }
    return bankProductsForBranchCounter(
      bankProducts,
      modules,
      type,
      selectedCustomer?.accountType
    );
  }, [bankProducts, modules, type, selectedCustomer?.accountType]);

  const missingSusuProduct =
    requiresSusuBankProduct &&
    subscriptionProductsForType.length > 0 &&
    productsForType.length === 0;

  useEffect(() => {
    if (branches.length === 1 && transactionBranchId !== branches[0].id) {
      setTransactionBranchId(branches[0].id);
    }
  }, [branches, transactionBranchId, setTransactionBranchId]);

  useEffect(() => {
    if (productsForType.length === 0) {
      if (bankProductId) {
        setBankProductId("");
      }
      return;
    }
    if (!bankProductId || !productsForType.some((p) => p.id === bankProductId)) {
      setBankProductId(productsForType[0]?.id ?? "");
    }
  }, [productsForType, bankProductId]);

  const isSelectedCustomerVerified = Boolean(
    selectedCustomer && verifiedCustomerId === selectedCustomer.id
  );

  useEffect(() => {
    setHeroPhotoFailed(false);
  }, [selectedCustomerId]);

  const balances = useMemo(
    () =>
      selectedCustomer
        ? balancesFromLedger(selectedCustomer, ledger)
        : {
            accountBalance: 0,
            withdrawableBalance: 0,
            lockedAmount: 0,
            currentLockedAmount: 0,
            deferredLockOnWithdrawal: false,
            loanReserveAmount: 0,
            isSavings: false,
            usesOpeningCharge: false,
            hasLoanReserve: false
          },
    [selectedCustomer, ledger]
  );

  function handleSelectCustomer(id: string) {
    selectCustomer(id);
    setConfirmWithdraw(false);
    if (id !== verifiedCustomerId) {
      setVerifiedCustomerId(null);
    }
    const nextParams = new URLSearchParams(searchParams);
    if (id) {
      nextParams.set("customerId", id);
    } else {
      nextParams.delete("customerId");
    }
    setSearchParams(nextParams, { replace: true });
  }

  function applyQuickAmount(value: number) {
    setAmount(String(value));
    setConfirmWithdraw(false);
  }

  function applyCalculatorAmount(value: number) {
    setAmount(value.toFixed(2));
    setConfirmWithdraw(false);
    setCalculatorOpen(false);
    showToast(`Amount set to GHS ${formatAccountAmount(value)}`, "success");
  }

  async function handlePost() {
    if (postLock.current || posting) {
      return;
    }
    if (sessionExpired) {
      showToast("Sign in again to post transactions", "error");
      return;
    }
    postLock.current = true;
    try {
    if (!selectedCustomer) {
      showToast("Select an active customer first", "error");
      return;
    }
    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showToast("Enter a valid amount greater than zero", "error");
      return;
    }
    if (!transactionBranchId) {
      showToast("Select the branch where this transaction is handled", "error");
      return;
    }
    if (crossBranchWithdrawalBlocked) {
      showToast(
        `Cross-branch withdrawals are disabled. This customer belongs to ${homeBranchLabel} and must withdraw there.`,
        "error"
      );
      return;
    }
    const floatGate = checkTillFloatForTransaction({
      role,
      type,
      amount: parsedAmount,
      floatSummary
    });
    if (!floatGate.ok) {
      showToast(floatGate.message, "error");
      return;
    }
    if (type === "withdrawal" && parsedAmount > balances.withdrawableBalance) {
      showToast(
        `Insufficient withdrawable balance (GHS ${formatAccountAmount(balances.withdrawableBalance)} available)`,
        "error"
      );
      return;
    }
    if (type === "withdrawal" && withdrawalVerification.required && !isSelectedCustomerVerified) {
      setVerifyOpen(true);
      showToast(
        withdrawalVerificationRequirementMessage(withdrawalVerification.reason),
        "info"
      );
      return;
    }
    if (type === "withdrawal" && !confirmWithdraw) {
      setConfirmWithdraw(true);
      return;
    }
    if (missingSusuProduct) {
      showToast(
        `No active Susu ${TX_LABELS[type].toLowerCase()} bank product is configured for ${formatAccountTypeLabel(selectedCustomer.accountType)} accounts`,
        "error"
      );
      return;
    }
    if (productsForType.length > 0 && !bankProductId) {
      showToast(`Select a ${TX_LABELS[type].toLowerCase()} bank product`, "error");
      return;
    }

    try {
      await ensureTransactionStepUpForRole(role, requestStepUp);
      await postTransaction({
        customerId: selectedCustomer.id,
        type,
        amount: parsedAmount,
        transactionBranchId,
        notes: notes.trim() || undefined,
        bankProductId: bankProductId || undefined,
        customerIdentityVerified:
          type === "withdrawal" && isSelectedCustomerVerified ? true : undefined
      });
      showToast(
        `${TX_LABELS[type]} of GHS ${formatAccountAmount(parsedAmount)} posted for ${selectedCustomer.fullName}`,
        "success"
      );
      setAmount("");
      setNotes("");
      setConfirmWithdraw(false);
      if (type === "withdrawal") {
        setVerifiedCustomerId(null);
      }
    } catch (err) {
      showToast(toUserFacingError(err, "Failed to post transaction"), "error");
    }
    } finally {
      postLock.current = false;
    }
  }

  const customerHomeBranch = useMemo(
    () =>
      selectedCustomer?.homeBranchId
        ? (branches.find((b) => b.id === selectedCustomer.homeBranchId) ?? null)
        : null,
    [branches, selectedCustomer?.homeBranchId]
  );

  const counterBranch = useMemo(
    () =>
      transactionBranchId
        ? (branches.find((b) => b.id === transactionBranchId) ?? null)
        : null,
    [branches, transactionBranchId]
  );

  const isCrossBranchCustomer = Boolean(
    selectedCustomer?.homeBranchId &&
      transactionBranchId &&
      selectedCustomer.homeBranchId !== transactionBranchId
  );

  const crossBranchWithdrawalBlocked =
    isCrossBranchCustomer && type === "withdrawal" && !allowCrossBranchWithdrawals;

  const withdrawalVerification = useMemo(
    () =>
      evaluateWalkInWithdrawalVerification({
        type,
        mode: withdrawalVerificationMode,
        isCrossBranch: isCrossBranchCustomer,
        kycTier: selectedCustomer?.kycTier
      }),
    [type, withdrawalVerificationMode, isCrossBranchCustomer, selectedCustomer?.kycTier]
  );

  const verificationMissing =
    withdrawalVerification.required && !isSelectedCustomerVerified;

  const homeBranchLabel = customerHomeBranch
    ? `${customerHomeBranch.name} (${customerHomeBranch.code})`
    : "their registered home branch";
  const counterBranchLabel = counterBranch
    ? `${counterBranch.name} (${counterBranch.code})`
    : "this branch";

  const recentLedger = [...ledger].reverse().slice(0, 15);
  const canDownloadLedger = Boolean(selectedCustomer && ledger.length > 0);

  function handleDownloadLedger() {
    if (!selectedCustomer || ledger.length === 0) {
      return;
    }
    try {
      downloadCustomerLedgerCsv(selectedCustomer, ledger);
      showToast("Ledger CSV downloaded", "success");
    } catch {
      showToast("Failed to download ledger CSV", "error");
    }
  }

  async function handlePrintStatement() {
    if (!selectedCustomer || ledger.length === 0) {
      return;
    }
    try {
      showToast("Preparing statement PDF…", "info");
      await printCustomerAccountStatement({
        customer: selectedCustomer,
        ledger,
        companyName: user?.tenantName,
        fromDate: statementFromDate,
        toDate: statementToDate
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not print statement", "error");
    }
  }

  const showCatalogLoader = loading && customers.length === 0;
  const updatedLabel = lastFetchedAt
    ? `Updated ${new Date(lastFetchedAt).toLocaleTimeString()}${refreshing ? " · syncing" : ""}${liveSyncActive ? "" : ""}`
    : "Loading…";

  return (
    <div className={`branch-counter${embedded ? " branch-counter--embedded" : ""}`}>
      <header className={`branch-counter__toolbar${embedded ? " teller-counter__embedded-bar" : ""}`}>
        <div>
          {embedded ? null : <h2>Branch counter</h2>}
          <p className="muted branch-counter__subtitle">
            Susu &amp; Savings walk-in deposits &amp; withdrawals · {updatedLabel}
          </p>
        </div>
        <div className="branch-counter__toolbar-actions">
          <button
            type="button"
            className="button secondary branch-counter__calc-btn"
            disabled={sessionExpired}
            onClick={() => setCalculatorOpen(true)}
            aria-label="Open cash calculator"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="4" y="2" width="16" height="20" rx="2" />
              <path d="M8 6h8M8 10h2M12 10h2M16 10h0M8 14h2M12 14h2M16 14h0M8 18h2M12 18h4" />
            </svg>
            Calculator
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={showCatalogLoader || refreshing || sessionExpired}
            onClick={() => {
              void useBranchCounterStore.getState().refreshSilent().then(() => {
                showToast("Refreshed", "success");
              });
            }}
          >
            {refreshing ? "Syncing…" : "Refresh"}
          </button>
        </div>
      </header>

      <BranchCounterCashCalculator
        open={calculatorOpen}
        onClose={() => setCalculatorOpen(false)}
        onApply={applyCalculatorAmount}
      />

      {sessionExpired || error ? (
        <div className="branch-counter__alert" role="alert">
          <p>{error ?? "Something went wrong loading data."}</p>
          {sessionExpired ? (
            <Link to="/login" className="button">
              Sign in again
            </Link>
          ) : (
            <button
              type="button"
              className="button secondary"
              onClick={() => void useBranchCounterStore.getState().refresh()}
            >
              Retry
            </button>
          )}
        </div>
      ) : null}

      {!sessionExpired ? (
        <BranchCounterFloatPanel
          role={role}
          branches={branches}
          transactionBranchId={transactionBranchId}
          floatSession={floatSession}
          floatSummary={floatSummary}
          pendingFloatRequests={pendingFloatRequests}
          onUpdated={() => void refresh()}
        />
      ) : null}

      {!sessionExpired ? <BranchCounterPayoutQueue permissions={permissions} /> : null}

      <div className="branch-counter__workspace">
        <section className="branch-counter__find card">
          <div className="branch-counter__section-head">
            <span className="branch-counter__step">1</span>
            <h3>Find customer</h3>
          </div>

          <label className="field branch-counter__search">
            <span className="sr-only">Search</span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name, phone, or account number…"
              autoComplete="off"
              disabled={sessionExpired}
            />
          </label>

          <div className="branch-counter__results" aria-busy={showCatalogLoader}>
            {showCatalogLoader ? (
              <div className="branch-counter__skeleton-list">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="branch-counter__skeleton-row" />
                ))}
              </div>
            ) : filteredCustomers.length === 0 ? (
              <p className="muted branch-counter__empty">No active customers match your search.</p>
            ) : (
              <ul className="branch-counter__pick-list" role="listbox" aria-label="Customers">
                {filteredCustomers.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={c.id === selectedCustomerId}
                      className={`branch-counter__pick${c.id === selectedCustomerId ? " branch-counter__pick--active" : ""}`}
                      onClick={() => handleSelectCustomer(c.id)}
                    >
                      <span className="branch-counter__pick-main">
                        <strong>{c.fullName}</strong>
                        <span className="branch-counter__pick-acct">
                          <span>{c.accountNumber ?? "Pending acct"}</span>
                          {c.accountType ? (
                            <span
                              className={`branch-counter__pick-type branch-counter__pick-type--${c.accountType}`}
                            >
                              {formatAccountTypeLabel(c.accountType)}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <span className="muted branch-counter__pick-phone">{c.phone}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="branch-counter__main">
          {selectedCustomer ? (
            <div className="branch-counter__hero card">
              <div className="branch-counter__hero-top">
                <div className="branch-counter__hero-identity">
                  <button
                    type="button"
                    className="branch-counter__hero-avatar"
                    onClick={() => setVerifyOpen(true)}
                    title="Click to verify customer photo, ID & account details"
                    aria-label={`Verify ${selectedCustomer.fullName}`}
                  >
                    {selectedCustomer.photoUrl && !heroPhotoFailed ? (
                      <img
                        src={selectedCustomer.photoUrl}
                        alt={selectedCustomer.fullName}
                        onError={() => setHeroPhotoFailed(true)}
                      />
                    ) : (
                      <span>
                        {selectedCustomer.fullName
                          .trim()
                          .split(/\s+/)
                          .filter(Boolean)
                          .slice(0, 2)
                          .map((p) => p[0]?.toUpperCase() ?? "")
                          .join("") || "?"}
                      </span>
                    )}
                  </button>
                  <div>
                    <p className="branch-counter__hero-eyebrow">
                      Selected account
                      {type === "withdrawal" && isSelectedCustomerVerified ? (
                        <span className="branch-counter__verified-pill">Verified ✓</span>
                      ) : null}
                      {type === "withdrawal" && verificationMissing ? (
                        <span className="branch-counter__verify-req-pill">
                          {selectedCustomer.kycTier === "simplified"
                            ? "Simplified KYC · Verify required"
                            : "Verify required"}
                        </span>
                      ) : null}
                    </p>
                    <h3 className="branch-counter__hero-name">{selectedCustomer.fullName}</h3>
                    <p className="muted">
                      {selectedCustomer.accountNumber ?? "—"} ·{" "}
                      {selectedCustomer.accountType?.replace(/_/g, " ") ?? "Account"}
                      {selectedCustomer.phone ? ` · ${selectedCustomer.phone}` : ""}
                    </p>
                  </div>
                </div>
                <div className="branch-counter__hero-actions">
                  {type === "withdrawal" ? (
                    <button
                      type="button"
                      className={`button ${!isSelectedCustomerVerified ? "" : "secondary"} branch-counter__verify`}
                      onClick={() => setVerifyOpen(true)}
                    >
                      {isSelectedCustomerVerified ? "Verified ✓" : "Verify"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="button secondary branch-counter__clear"
                    onClick={() => handleSelectCustomer("")}
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="branch-counter__hero-balances">
                <div className="branch-counter__hero-balance branch-counter__hero-balance--primary">
                  <span>Account balance</span>
                  <strong>{ledgerLoading ? "…" : `GHS ${formatAccountAmount(balances.accountBalance)}`}</strong>
                </div>
                <div className="branch-counter__hero-balance">
                  <span>Withdrawable</span>
                  <strong>
                    {ledgerLoading ? "…" : `GHS ${formatAccountAmount(balances.withdrawableBalance)}`}
                  </strong>
                </div>
                {balances.usesOpeningCharge && balances.lockedAmount > 0 ? (
                  <div className="branch-counter__hero-balance">
                    <span>
                      {balances.deferredLockOnWithdrawal
                        ? "Locked (applies on withdrawal)"
                        : balances.isSavings
                          ? "Locked (savings min)"
                          : "Locked (opening charge)"}
                    </span>
                    <strong>
                      {balances.deferredLockOnWithdrawal
                        ? `GHS ${formatAccountAmount(balances.currentLockedAmount)} (min GHS ${formatAccountAmount(balances.lockedAmount)})`
                        : `GHS ${formatAccountAmount(balances.lockedAmount)}`}
                    </strong>
                  </div>
                ) : null}
                {isMebaDaakyeAccount(selectedCustomer.accountType) ? (
                  <p className="muted" style={{ gridColumn: "1 / -1" }}>
                    {MEBA_CONTROLLER_NOTICE} Withdrawable already subtracts the child-savings hold.
                    Emergency payouts are posted from the customer file, not this counter form.
                  </p>
                ) : null}
                {balances.hasLoanReserve ? (
                  <div className="branch-counter__hero-balance">
                    <span>Loan repayment reserve</span>
                    <strong>GHS {formatAccountAmount(balances.loanReserveAmount)}</strong>
                  </div>
                ) : null}
              </div>
              {balances.hasLoanReserve ? (
                <p className="branch-counter__reserve-note muted" role="status">
                  GHS {formatAccountAmount(balances.loanReserveAmount)} is reserved for the next loan installment
                  and cannot be withdrawn while the loan is open (Susu↔Loans bridge).
                </p>
              ) : null}
            </div>
          ) : (
            <div className="branch-counter__hero branch-counter__hero--empty card">
              <p className="branch-counter__hero-placeholder">
                Search and select a customer to see balance and post a transaction.
              </p>
            </div>
          )}

          <div className="branch-counter__post card">
            <div className="branch-counter__section-head">
              <span className="branch-counter__step">2</span>
              <h3>Post transaction</h3>
            </div>

            <div className="branch-counter__type-tabs" role="tablist" aria-label="Transaction type">
              {txTypes.map((tx) => (
                <button
                  key={tx}
                  type="button"
                  role="tab"
                  aria-selected={type === tx}
                  disabled={!selectedCustomer || posting || sessionExpired}
                  className={`branch-counter__type-tab branch-counter__type-tab--${tx}${type === tx ? " branch-counter__type-tab--active" : ""}`}
                  onClick={() => {
                    setType(tx);
                    setConfirmWithdraw(false);
                  }}
                >
                  {TX_LABELS[tx]}
                </button>
              ))}
            </div>

            <div className="branch-counter__amount-row">
              {showFloatBalance ? (
                <div
                  className={`branch-counter__float-balance${floatSummary.isLowFloat ? " branch-counter__float-balance--low" : ""}`}
                  role="status"
                >
                  <div className="branch-counter__float-balance-head">
                    <span>Float / cash in till</span>
                    <strong>
                      GHS {formatAccountAmount(floatSummary.floatBalance)}
                      {" · "}
                      GHS {formatAccountAmount(floatSummary.expectedCash)}
                    </strong>
                  </div>
                  {floatSummary.isLowFloat ? (
                    <p className="branch-counter__float-reminder">
                      Low float — request extra float before large deposits or Susu collections.
                    </p>
                  ) : null}
                  {floatSummary.expectedCash <= 0 && type === "withdrawal" ? (
                    <p className="branch-counter__float-reminder">
                      No physical cash in till — collect extra cash before paying a withdrawal.
                    </p>
                  ) : null}
                  {projectedTillBalance != null ? (
                    <p className="muted branch-counter__float-projected">
                      Float after this {TX_LABELS[type].toLowerCase()}: GHS{" "}
                      {formatAccountAmount(projectedTillBalance)}
                      {type === "withdrawal"
                        ? ` · Cash left: GHS ${formatAccountAmount(floatSummary.expectedCash - parsedAmount)}`
                        : null}
                    </p>
                  ) : null}
                  {floatInsufficient && floatCheck && !floatCheck.ok ? (
                    <p className="branch-counter__float-warn">{floatCheck.message}</p>
                  ) : null}
                </div>
              ) : null}
              <label className="field branch-counter__amount-field">
                <span>Amount (GHS)</span>
                <input
                  className="input-no-spin"
                  type="number"
                  min={0.01}
                  step={0.01}
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setConfirmWithdraw(false);
                  }}
                  placeholder="0.00"
                  disabled={!selectedCustomer || posting || sessionExpired}
                />
              </label>
              <div className="branch-counter__quick-amounts" aria-label="Quick amounts">
                {QUICK_AMOUNTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="branch-counter__quick-btn"
                    disabled={!selectedCustomer || posting || sessionExpired}
                    onClick={() => applyQuickAmount(q)}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>

            <div className="branch-counter__post-grid">
              {productsForType.length > 0 || missingSusuProduct ? (
                <label className="field">
                  <span>Bank product</span>
                  <select
                    value={missingSusuProduct ? "" : bankProductId}
                    disabled={!selectedCustomer || posting || sessionExpired || missingSusuProduct}
                    onChange={(e) => setBankProductId(e.target.value)}
                  >
                    {missingSusuProduct ? (
                      <option value="">
                        No active Susu {TX_LABELS[type].toLowerCase()} product configured
                      </option>
                    ) : (
                      productsForType.map((product) => (
                        <option key={product.id} value={product.id}>
                          {bankProductDisplayLabel(product)}
                        </option>
                      ))
                    )}
                  </select>
                </label>
              ) : null}
              <label className="field">
                <span>
                  Branch{!isHeadOfficeRole ? " (your counter)" : ""}
                </span>
                <select
                  value={transactionBranchId}
                  disabled={
                    sessionExpired || !isHeadOfficeRole || branches.length <= 1 || !selectedCustomer
                  }
                  title={
                    !isHeadOfficeRole
                      ? "Locked to your assigned branch counter"
                      : undefined
                  }
                  onChange={(e) => setTransactionBranchId(e.target.value)}
                >
                  {branches.length === 1 ? null : <option value="">Select branch</option>}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Notes (optional)</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Walk-in cash, hall counter…"
                  disabled={!selectedCustomer || posting || sessionExpired}
                />
              </label>
            </div>

            {isCrossBranchCustomer && selectedCustomer ? (
              crossBranchWithdrawalBlocked ? (
                <div className="branch-counter__alert" role="alert">
                  <p>
                    <strong>Cross-branch withdrawal disabled.</strong> {selectedCustomer.fullName}{" "}
                    is registered at <strong>{homeBranchLabel}</strong>, while this counter is{" "}
                    <strong>{counterBranchLabel}</strong>. Ask the customer to withdraw at{" "}
                    <strong>{homeBranchLabel}</strong> (walk-in deposits are still allowed here).
                  </p>
                </div>
              ) : (
                <p className="branch-counter__confirm" role="status">
                  <strong>Inter-branch customer:</strong> Home branch is{" "}
                  <strong>{homeBranchLabel}</strong> · Counter till is{" "}
                  <strong>{counterBranchLabel}</strong>.
                  {type === "withdrawal"
                    ? " Verify customer ID and photo before paying cash (Susu commission stays credited to home branch)."
                    : " Deposit posts to this branch till and credits the customer's account."}
                </p>
              )
            ) : null}

            {type === "withdrawal" &&
            selectedCustomer &&
            !crossBranchWithdrawalBlocked &&
            verificationMissing ? (
              <p className="branch-counter__confirm" role="status">
                <strong>Verification required:</strong>{" "}
                {withdrawalVerificationRequirementMessage(withdrawalVerification.reason)}{" "}
                <button
                  type="button"
                  className="branch-counter__inline-verify"
                  onClick={() => setVerifyOpen(true)}
                >
                  Open Verify →
                </button>
              </p>
            ) : null}

            {type === "withdrawal" && confirmWithdraw && selectedCustomer && !crossBranchWithdrawalBlocked ? (
              <p className="branch-counter__confirm" role="status">
                Confirm withdrawal of <strong>GHS {formatAccountAmount(Number(amount))}</strong> for{" "}
                {selectedCustomer.fullName}? Available: GHS {formatAccountAmount(balances.withdrawableBalance)}.
                {isCrossBranchCustomer
                  ? ` (Inter-branch payout from ${counterBranchLabel} till · home branch ${homeBranchLabel})`
                  : ""}
                {!isSelectedCustomerVerified ? (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="branch-counter__inline-verify"
                      onClick={() => setVerifyOpen(true)}
                    >
                      Verify photo &amp; ID first →
                    </button>
                  </>
                ) : null}
              </p>
            ) : null}

            <div className="branch-counter__actions">
              {confirmWithdraw ? (
                <button
                  type="button"
                  className="button secondary"
                  disabled={posting}
                  onClick={() => setConfirmWithdraw(false)}
                >
                  Cancel
                </button>
              ) : null}
              <button
                type="button"
                className={`button branch-counter__submit branch-counter__submit--${type} login-submit${posting ? " login-submit--loading" : ""}`}
                disabled={
                  !selectedCustomer ||
                  posting ||
                  sessionExpired ||
                  txTypes.length === 0 ||
                  tillBlocksPosting ||
                  floatInsufficient ||
                  crossBranchWithdrawalBlocked ||
                  missingSusuProduct
                }
                onClick={() => void handlePost()}
              >
                <span className="login-submit__fill" aria-hidden />
                <span className="login-submit__label">
                  {posting
                    ? "Posting…"
                    : confirmWithdraw
                      ? "Confirm withdrawal"
                      : type === "withdrawal"
                        ? "Review withdrawal"
                        : `Post ${TX_LABELS[type].toLowerCase()}`}
                </span>
              </button>
            </div>
          </div>
        </section>
      </div>

      <section className="card branch-counter__ledger-section">
        <div className="branch-counter__section-head branch-counter__ledger-section-head">
          <span className="branch-counter__step">3</span>
          <h3>Account History</h3>
          <span className="muted branch-counter__ledger-meta">
            {selectedCustomer ? selectedCustomer.fullName : "No customer selected"}
          </span>
          <div className="branch-counter__statement-print-filters">
            <label className="field">
              <span>From</span>
              <input
                type="date"
                value={statementFromDate}
                max={statementToDate || undefined}
                disabled={!selectedCustomer}
                onChange={(e) => setStatementFromDate(e.target.value)}
              />
            </label>
            <label className="field">
              <span>To</span>
              <input
                type="date"
                value={statementToDate}
                min={statementFromDate || undefined}
                disabled={!selectedCustomer}
                onChange={(e) => setStatementToDate(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="button secondary branch-counter__export-btn cif-ledger-toolbar__download"
              disabled={!canDownloadLedger || ledgerLoading}
              onClick={() => void handlePrintStatement()}
            >
              Print statement
            </button>
            <button
              type="button"
              className="button secondary branch-counter__export-btn cif-ledger-toolbar__download"
              disabled={!canDownloadLedger || ledgerLoading}
              onClick={handleDownloadLedger}
            >
              Download CSV
            </button>
          </div>
        </div>

        {!selectedCustomer ? (
          <p className="muted branch-counter__empty">Select a customer to view ledger entries.</p>
        ) : ledgerLoading && recentLedger.length === 0 ? (
          <div className="branch-counter__skeleton-table">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="branch-counter__skeleton-row" />
            ))}
          </div>
        ) : recentLedger.length === 0 ? (
          <p className="muted branch-counter__empty">No ledger entries yet for this account.</p>
        ) : (
          <div className="cif-ledger branch-counter__ledger" role="table">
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
                <strong>Balance</strong>
              </span>
            </div>
            {recentLedger.map((entry) => {
              const lowerNotes = (entry.notes ?? "").toLowerCase();
              const isSavingsInitialDeposit =
                entry.transactionType === "deposit" &&
                isOpeningChargeInitialDepositNote(lowerNotes);
              const susuDetail =
                entry.transactionType === "daily_susu" ||
                entry.transactionType === "susu_reversal" ||
                isSavingsInitialDeposit;
              const typeLabel =
                entry.transactionType === "susu_reversal"
                  ? "Reversal"
                  : lowerNotes.includes(SUSU_COMMISSION_DEBIT_TAG)
                    ? "Debit (commission)"
                    : lowerNotes.includes(SUSU_COMMISSION_REFUND_TAG)
                      ? "Commission refund"
                      : entry.entryType === "credit"
                        ? "Credit"
                        : "Debit";
              const cells = (
                <>
                  <span>{formatLedgerDate(entry.createdAt)}</span>
                  <span className={`cif-ledger__type--${entry.entryType}`}>
                    {typeLabel}
                    {entry.reversalStatus === "reversed" ? " · Reversed" : ""}
                  </span>
                  <span className="branch-counter__ledger-amt">GHS {formatAccountAmount(entry.amount)}</span>
                  <span className="cif-ledger__by" title={entry.performedByName ?? undefined}>
                    {entry.performedByName ?? entry.recordedByName ?? "—"}
                  </span>
                  <span className="branch-counter__ledger-bal">GHS {formatAccountAmount(entry.balanceAfter)}</span>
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
        )}
      </section>

      <BranchCounterStatementPanel />
      <CustomerVerifyModal
        open={verifyOpen}
        customer={selectedCustomer}
        branches={branches}
        counterBranchId={transactionBranchId}
        accountBalance={balances.accountBalance}
        withdrawableBalance={balances.withdrawableBalance}
        loanReserveAmount={balances.loanReserveAmount}
        lockedBalance={balances.usesOpeningCharge ? balances.lockedAmount : 0}
        verified={isSelectedCustomerVerified}
        requiredReason={withdrawalVerification.reason}
        onMarkVerified={() => {
          if (selectedCustomer) {
            setVerifiedCustomerId(selectedCustomer.id);
          }
        }}
        onClose={() => setVerifyOpen(false)}
      />
      <SusuReversalDialog
        open={susuTransactionId != null}
        transactionId={susuTransactionId}
        onClose={() => setSusuTransactionId(null)}
        onCompleted={() => {
          if (selectedCustomer) {
            void useBranchCounterStore.getState().loadLedger(selectedCustomer.id, { force: true });
          }
        }}
      />
    </div>
  );
}
