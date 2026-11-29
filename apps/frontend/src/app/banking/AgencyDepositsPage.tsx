import { useEffect, useMemo, useRef, useState } from "react";

import { Link, useSearchParams } from "react-router-dom";

import { useShallow } from "zustand/react/shallow";

import {
  adaptDepositCaptureFields,
  AGENCY_BANKING_ACCOUNT_LABEL,
  applyWorkflowAutoFields,
  bankLabelsMatch,
  bankProductDisplayLabel,
  depositProductsForAgencyTeller,
  hasTenantModule,
  isDepositSelfWorkflow,
  isMomoBankProduct,
  formatGhanaCardInput,
  STANDARD_DEPOSIT_CAPTURE_FIELDS,
  validateDepositCaptureWorkflow,
  workflowFieldsForStage,
  formatAccountAmount
} from "@bms/shared";

import { useAuth } from "../../auth/AuthContext";
import { useTransactionPin } from "../../auth/TransactionPinProvider";
import { ensureTransactionStepUpForRole } from "../../lib/ensureTransactionStepUp";
import { ensureTillReadyForAgencyDeposit } from "../../lib/agencyTillGate";

import { BranchCounterCashCalculator } from "../BranchCounterCashCalculator";

import { DynamicWorkflowForm } from "./DynamicWorkflowForm";
import { PartnerAccountVerifyBar } from "./PartnerAccountVerifyBar";

import {
  isSusuCustomer,
  resolveDepositCustomerByAccountNumber
} from "./agencyDepositCustomer";

import { filterRowsBySearch } from "../../components/AdminDataTable";

import { useToast } from "../../components/Toast";

import { balancesFromLedger } from "../../lib/customerBalance";

import { toUserFacingError } from "../../lib/networkError";

import type { Customer, BranchFloatSummary, GhanaBankOption } from "../api";
import {
  getBranchCounterBootstrap,
  listGhanaBanks,
  resolveBankAccountName,
  resolveMomoAccountName
} from "../api";
import {
  detectGhanaMomoNetwork,
  isCompleteGhanaMomoPhone
} from "../../lib/momoPhone";

import {
  selectActiveAgencyCustomers,
  useAgencyTellerStore
} from "../stores/agencyTellerStore";
import { useBranchCounterStore } from "../stores/branchCounterStore";
import { useTellerReconciliationStore } from "../stores/tellerReconciliationStore";

import { TellerDepositStatusList } from "./TellerDepositStatusList";
import { TellerDepositConfirmModal, type DepositPreview } from "./TellerDepositConfirmModal";
import {
  clearTellerDepositDraft,
  loadTellerDepositDraft,
  saveTellerDepositDraft
} from "./tellerDepositDraft";



const QUICK_AMOUNTS = [50, 100, 200, 500, 1000];

const DEFAULT_DEPOSIT_PRODUCT = {
  code: "deposit",
  name: "Deposit",
  bankLabel: "aabanker",
  direction: "deposit" as const,
  workflowFields: [] as import("@bms/shared").BankProductWorkflowField[]
};

type DepositCaptureMode = "banks" | "manual";

type CustomerSearchTab = "all" | "susu" | "savings";



type AgencyDepositsPageProps = {
  /** When true, renders inside the unified Teller Counter page without a duplicate page title. */
  embedded?: boolean;
};

export function AgencyDepositsPage({ embedded = false }: AgencyDepositsPageProps = {}) {

  const { user } = useAuth();
  const { requestStepUp } = useTransactionPin();
  const { showToast } = useToast();

  const [searchParams, setSearchParams] = useSearchParams();

  const [search, setSearch] = useState("");

  const [amount, setAmount] = useState("");

  const [notes, setNotes] = useState("");

  const [bankProductId, setBankProductId] = useState("");

  const [workflowData, setWorkflowData] = useState<Record<string, unknown>>({});

  const [calculatorOpen, setCalculatorOpen] = useState(false);

  const [captureMode, setCaptureMode] = useState<DepositCaptureMode>("banks");

  const [customerSearchTab, setCustomerSearchTab] = useState<CustomerSearchTab>("all");

  const [accountNumberInput, setAccountNumberInput] = useState("");

  const [accountLookupBusy, setAccountLookupBusy] = useState(false);

  const [lookupCustomer, setLookupCustomer] = useState<Customer | null>(null);

  const [partnerAccountMeta, setPartnerAccountMeta] = useState<{
    accountNumber?: string;
    bankLabel?: string;
  } | null>(null);
  const [lookupBankChoice, setLookupBankChoice] = useState("");
  const [paystackBanks, setPaystackBanks] = useState<GhanaBankOption[]>([]);
  const [unmatchedAccount, setUnmatchedAccount] = useState<{
    accountNumber: string;
    bankName?: string;
    message?: string;
  } | null>(null);
  const [depositorLookupBusy, setDepositorLookupBusy] = useState(false);
  const [depositorLookup, setDepositorLookup] = useState<{
    phone: string;
    verified: boolean;
    accountName: string | null;
    networkLabel: string;
    message?: string;
  } | null>(null);
  const depositorLookupSeqRef = useRef(0);
  const depositorLookupKeyRef = useRef<string | null>(null);
  const lastAutoFilledDepositorNameRef = useRef<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmPreview, setConfirmPreview] = useState<DepositPreview | null>(null);
  const [pendingPost, setPendingPost] = useState<{
    amount: number;
    workflowData: Record<string, unknown>;
    queuesForBackOffice: boolean;
  } | null>(null);
  const draftHydratedRef = useRef(false);



  const hasSusu = hasTenantModule(user?.subscribedModules, "susu_management");
  const hasBanking = hasTenantModule(user?.subscribedModules, "banking");



  const {

    customers,

    branches,

    bankProducts,

    transactionBranchId,

    selectedCustomerId,

    ledgerByCustomer,

    loading,

    depositsLoading,

    posting,

    error,

    lastFetchedAt,

    hydrate,

    startLiveSync,

    stopLiveSync,

    setTransactionBranchId,

    selectCustomer,

    postDeposit,

    updatePendingDeposit,

    cancelPendingDeposit,

    recentDeposits,

    depositsBusinessDate

  } = useAgencyTellerStore(

    useShallow((s) => ({

      customers: s.customers,

      branches: s.branches,

      bankProducts: s.bankProducts,

      transactionBranchId: s.transactionBranchId,

      selectedCustomerId: s.selectedCustomerId,

      ledgerByCustomer: s.ledgerByCustomer,

      loading: s.loading,

      depositsLoading: s.depositsLoading,

      posting: s.posting,

      error: s.error,

      lastFetchedAt: s.lastFetchedAt,

      recentDeposits: s.recentDeposits,

      depositsBusinessDate: s.depositsBusinessDate,

      hydrate: s.hydrate,

      startLiveSync: s.startLiveSync,

      stopLiveSync: s.stopLiveSync,

      setTransactionBranchId: s.setTransactionBranchId,

      selectCustomer: s.selectCustomer,

      postDeposit: s.postDeposit,

      updatePendingDeposit: s.updatePendingDeposit,

      cancelPendingDeposit: s.cancelPendingDeposit

    }))

  );



  useEffect(() => {

    hydrate();

    startLiveSync();

    return () => stopLiveSync();

  }, [hydrate, startLiveSync, stopLiveSync]);

  useEffect(() => {
    if (draftHydratedRef.current) {
      return;
    }
    draftHydratedRef.current = true;
    const draft = loadTellerDepositDraft();
    if (!draft) {
      return;
    }
    setAmount(draft.amount);
    setNotes(draft.notes);
    setBankProductId(draft.bankProductId);
    setWorkflowData(draft.workflowData);
    setCaptureMode(draft.captureMode);
    setCustomerSearchTab(draft.customerSearchTab);
    setAccountNumberInput(draft.accountNumberInput);
  }, []);

  useEffect(() => {
    if (!draftHydratedRef.current) {
      return;
    }
    saveTellerDepositDraft({
      amount,
      notes,
      bankProductId,
      workflowData,
      captureMode,
      customerSearchTab,
      accountNumberInput
    });
  }, [amount, notes, bankProductId, workflowData, captureMode, customerSearchTab, accountNumberInput]);



  useEffect(() => {
    // In unified Teller Counter (embedded), Agency deposits is strictly for partner bank deposits:
    // never pull Susu/Savings customerId from URL or carry over a non-partner customer selection.
    if (embedded) {
      if (!partnerAccountMeta && selectedCustomerId) {
        selectCustomer("");
      }
      return;
    }

    const paramId = searchParams.get("customerId");

    if (paramId) {

      selectCustomer(paramId);

    }

  }, [embedded, partnerAccountMeta, selectedCustomerId, searchParams, selectCustomer]);



  const activeCustomers = useMemo(() => selectActiveAgencyCustomers(customers), [customers]);

  const selectedCustomer = useMemo(() => {
    if (embedded && !partnerAccountMeta) {
      return null;
    }
    if (lookupCustomer?.id === selectedCustomerId) {
      return lookupCustomer;
    }
    return activeCustomers.find((c) => c.id === selectedCustomerId) ?? null;
  }, [embedded, partnerAccountMeta, activeCustomers, selectedCustomerId, lookupCustomer]);

  const depositProducts = useMemo(
    () =>
      depositProductsForAgencyTeller({
        products: bankProducts,
        modules: user?.subscribedModules,
        captureMode,
        customerSearchTab,
        customerAccountType: selectedCustomer?.accountType,
        isPartnerBankAccount: embedded || Boolean(partnerAccountMeta)
      }),
    [
      bankProducts,
      user?.subscribedModules,
      captureMode,
      customerSearchTab,
      selectedCustomer?.accountType,
      embedded,
      partnerAccountMeta
    ]
  );

  const missingDepositProduct = bankProducts.length > 0 && depositProducts.length === 0;

  const customersForSearchTab = useMemo(() => {
    if (customerSearchTab === "susu") {
      return activeCustomers.filter((customer) => isSusuCustomer(customer));
    }
    if (customerSearchTab === "savings") {
      return activeCustomers.filter((customer) => !isSusuCustomer(customer));
    }
    return activeCustomers;
  }, [activeCustomers, customerSearchTab]);

  const filteredCustomers = useMemo(
    () =>
      filterRowsBySearch(customersForSearchTab, search, [
        "fullName",
        "phone",
        "accountNumber",
        "idCardNumber"
      ] as (keyof (typeof customersForSearchTab)[0])[]).slice(0, 10),
    [customersForSearchTab, search]
  );

  const showCatalogLoader = loading && activeCustomers.length === 0;

  const branchSelectable =
    captureMode === "banks" && Boolean(selectedCustomerId) && !partnerAccountMeta;

  const tellerBranchId = useMemo(() => {
    if (user?.branchId) {
      return user.branchId;
    }
    if (transactionBranchId && branches.some((branch) => branch.id === transactionBranchId)) {
      return transactionBranchId;
    }
    return branches[0]?.id ?? "";
  }, [user?.branchId, transactionBranchId, branches]);

  useEffect(() => {
    if (branches.length === 1 && transactionBranchId !== branches[0].id) {
      setTransactionBranchId(branches[0].id);
    }
  }, [branches, transactionBranchId, setTransactionBranchId]);

  useEffect(() => {
    if (!branchSelectable && tellerBranchId && transactionBranchId !== tellerBranchId) {
      setTransactionBranchId(tellerBranchId);
    }
  }, [branchSelectable, tellerBranchId, transactionBranchId, setTransactionBranchId]);

  useEffect(() => {
    if (depositProducts.length === 0) {
      if (bankProductId) {
        setBankProductId("");
      }
      return;
    }
    const isCurrentValid =
      Boolean(bankProductId) && depositProducts.some((product) => product.id === bankProductId);
    if (depositProducts.length === 1) {
      if (bankProductId !== depositProducts[0]!.id) {
        setBankProductId(depositProducts[0]!.id);
      }
      return;
    }
    if (!isCurrentValid) {
      if (partnerAccountMeta?.bankLabel) {
        const matched = depositProducts.find((product) =>
          bankLabelsMatch(product.bankLabel, partnerAccountMeta.bankLabel)
        );
        if (matched) {
          setBankProductId(matched.id);
          return;
        }
      }
      if (bankProductId) {
        setBankProductId("");
      }
    }
  }, [depositProducts, bankProductId, partnerAccountMeta?.bankLabel]);

  const canPostDeposit =
    !missingDepositProduct && (captureMode === "manual" || Boolean(selectedCustomer));

  const selectedProduct = useMemo(
    () => depositProducts.find((p) => p.id === bankProductId),
    [depositProducts, bankProductId]
  );

  const captureFields = useMemo(() => {
    const product = selectedProduct ?? DEFAULT_DEPOSIT_PRODUCT;
    const base = selectedProduct
      ? workflowFieldsForStage(selectedProduct, "capture")
      : STANDARD_DEPOSIT_CAPTURE_FIELDS;
    return adaptDepositCaptureFields(product, base);
  }, [selectedProduct]);

  const depositSelf = isDepositSelfWorkflow(workflowData);

  const visibleCaptureFields = useMemo(() => {
    if (!depositSelf) {
      return captureFields;
    }
    return captureFields.filter(
      (field) => field.key !== "depositor_name" && field.key !== "depositor_number"
    );
  }, [captureFields, depositSelf]);

  const usesWorkflowAmount = useMemo(
    () => captureFields.some((field) => field.key === "amount_figure"),
    [captureFields]
  );

  const selectedBranch = branches.find((branch) => branch.id === transactionBranchId);



  const captureFieldKeys = useMemo(() => captureFields.map((field) => field.key).join(","), [captureFields]);

  useEffect(() => {
    if (!selectedCustomer && !selectedBranch) {
      return;
    }

    setWorkflowData((prev) => {
      const next = { ...prev };
      let changed = false;

      const apply = (key: string, value: string | undefined) => {
        if (!value || !captureFieldKeys.includes(key)) {
          return;
        }
        if (next[key]) {
          return;
        }
        next[key] = value;
        changed = true;
      };

      if (selectedBranch) {
        apply("branch", selectedBranch.name);
      }
      if (selectedCustomer) {
        apply("account_holder_name", selectedCustomer.fullName);
        if (selectedCustomer.idCardNumber) {
          apply("ghana_card_number", formatGhanaCardInput(selectedCustomer.idCardNumber));
        }
      }
      if (partnerAccountMeta?.accountNumber) {
        apply("account_number", partnerAccountMeta.accountNumber);
      } else if (selectedCustomer && !embedded) {
        if (selectedProduct && isMomoBankProduct(selectedProduct)) {
          const phoneDigits = selectedCustomer.phone?.replace(/\D/g, "").slice(-10);
          if (phoneDigits) {
            apply("account_number", phoneDigits);
          }
        } else if (selectedCustomer.accountNumber) {
          apply("account_number", selectedCustomer.accountNumber);
        }
      }

      return changed ? next : prev;
    });
  }, [
    selectedCustomer?.id,
    selectedCustomer?.fullName,
    selectedCustomer?.accountNumber,
    selectedCustomer?.idCardNumber,
    selectedCustomer?.phone,
    selectedProduct?.id,
    selectedBranch?.id,
    selectedBranch?.name,
    partnerAccountMeta?.accountNumber,
    captureFieldKeys
  ]);



  // Lazily load Paystack Ghana bank list for partner account lookup (agency banking only).
  useEffect(() => {
    if (!hasBanking || paystackBanks.length > 0) {
      return;
    }
    let cancelled = false;
    void listGhanaBanks()
      .then((res) => {
        if (!cancelled && res.banks.length > 0) {
          setPaystackBanks(res.banks);
        }
      })
      .catch(() => {
        /* non-blocking */
      });
    return () => {
      cancelled = true;
    };
  }, [hasBanking, paystackBanks.length]);

  const partnerLookupBankLabels = useMemo(() => {
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const product of bankProducts) {
      if (product.direction !== "deposit" || !product.isActive) continue;
      const label = product.bankLabel.trim();
      if (!label || /\bsusu\b/i.test(label) || /^bms$/i.test(label)) continue;
      const key = label.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        labels.push(label);
      }
    }
    return labels;
  }, [bankProducts]);

  // Auto-fill Depositor name from 10-digit Ghana mobile number via Paystack MoMo Resolve (agency banking only).
  const depositorNumberDigits = String(workflowData.depositor_number ?? "").replace(/\D/g, "");
  const canAutoFillDepositor =
    hasBanking &&
    !depositSelf &&
    captureFieldKeys.includes("depositor_number") &&
    captureFieldKeys.includes("depositor_name");

  useEffect(() => {
    if (!canAutoFillDepositor) {
      setDepositorLookup(null);
      setDepositorLookupBusy(false);
      depositorLookupKeyRef.current = null;
      return;
    }
    if (!isCompleteGhanaMomoPhone(depositorNumberDigits)) {
      if (depositorLookup && depositorLookup.phone !== depositorNumberDigits) {
        setDepositorLookup(null);
        depositorLookupKeyRef.current = null;
      }
      setDepositorLookupBusy(false);
      return;
    }
    const network = detectGhanaMomoNetwork(depositorNumberDigits);
    if (!network) {
      return;
    }
    const lookupKey = `${network}:${depositorNumberDigits}`;
    if (depositorLookupKeyRef.current === lookupKey) {
      return;
    }

    const timer = window.setTimeout(() => {
      const seq = ++depositorLookupSeqRef.current;
      setDepositorLookupBusy(true);
      void resolveMomoAccountName(depositorNumberDigits, network)
        .then((res) => {
          if (seq !== depositorLookupSeqRef.current) return;
          depositorLookupKeyRef.current = lookupKey;
          setDepositorLookup({
            phone: res.phone,
            verified: res.verified,
            accountName: res.accountName,
            networkLabel: res.networkLabel,
            message: res.message
          });
          if (res.verified && res.accountName) {
            const resolvedName = res.accountName;
            setWorkflowData((prev) => {
              const currentName = String(prev.depositor_name ?? "").trim();
              if (!currentName || currentName === lastAutoFilledDepositorNameRef.current) {
                lastAutoFilledDepositorNameRef.current = resolvedName;
                return { ...prev, depositor_name: resolvedName };
              }
              return prev;
            });
          }
        })
        .catch(() => {
          if (seq !== depositorLookupSeqRef.current) return;
          setDepositorLookup(null);
        })
        .finally(() => {
          if (seq === depositorLookupSeqRef.current) {
            setDepositorLookupBusy(false);
          }
        });
    }, 350);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAutoFillDepositor, depositorNumberDigits]);

  const ledger = selectedCustomerId ? ledgerByCustomer[selectedCustomerId] ?? [] : [];

  const balances = useMemo(

    () =>

      selectedCustomer

        ? balancesFromLedger(selectedCustomer, ledger)

        : { accountBalance: 0, withdrawableBalance: 0, lockedAmount: 0, isSavings: false },

    [selectedCustomer, ledger]

  );



  function resetDepositForm() {
    setAmount("");
    setNotes("");
    setWorkflowData({});
    setDepositorLookup(null);
    depositorLookupKeyRef.current = null;
    lastAutoFilledDepositorNameRef.current = null;
  }

  function clearDepositForm() {
    clearTellerDepositDraft();
    resetDepositForm();
    setBankProductId("");
    setAccountNumberInput("");
    setUnmatchedAccount(null);
  }

  function updateCustomerSearchParam(customerId?: string) {
    const nextParams = new URLSearchParams(searchParams);
    if (customerId) {
      nextParams.set("customerId", customerId);
    } else {
      nextParams.delete("customerId");
    }
    setSearchParams(nextParams, { replace: true });
  }

  function parseLookupBankSelection(): { bankCode?: string; bankName?: string } {
    if (lookupBankChoice.startsWith("paystack:")) {
      const rest = lookupBankChoice.slice("paystack:".length);
      const sep = rest.indexOf(":");
      if (sep > 0) {
        return { bankCode: rest.slice(0, sep), bankName: rest.slice(sep + 1) };
      }
      return { bankCode: rest };
    }
    if (lookupBankChoice.startsWith("product:")) {
      return { bankName: lookupBankChoice.slice("product:".length) };
    }
    if (selectedProduct && !/\bsusu\b/i.test(selectedProduct.bankLabel)) {
      return { bankName: selectedProduct.bankLabel };
    }
    return {};
  }

  function matchDepositProductForBank(
    bankLabel?: string | null,
    preferredProductId?: string | null
  ): string | undefined {
    if (preferredProductId && depositProducts.some((p) => p.id === preferredProductId)) {
      return preferredProductId;
    }
    if (!bankLabel?.trim()) {
      return undefined;
    }
    const direct = depositProducts.find((p) => bankLabelsMatch(p.bankLabel, bankLabel));
    if (direct) {
      return direct.id;
    }
    if (/(mtn|telecel|vodafone|airtel|tigo|momo|at money)/i.test(bankLabel)) {
      const momoProd = depositProducts.find((p) => isMomoBankProduct(p));
      if (momoProd) return momoProd.id;
    }
    return undefined;
  }

  function applyPartnerAccountToSlip(input: {
    accountNumber: string;
    accountName?: string;
    bankLabel?: string;
    bankProductId?: string | null;
    ghanaCardNumber?: string;
  }) {
    setCaptureMode("manual");
    selectCustomer("");
    setLookupCustomer(null);
    setPartnerAccountMeta({
      accountNumber: input.accountNumber,
      bankLabel: input.bankLabel
    });
    setUnmatchedAccount(null);
    updateCustomerSearchParam();

    const matchedProductId = matchDepositProductForBank(input.bankLabel, input.bankProductId);
    if (matchedProductId) {
      setBankProductId(matchedProductId);
    }

    setWorkflowData((prev) => ({
      ...prev,
      ...(selectedBranch ? { branch: selectedBranch.name } : {}),
      account_number: input.accountNumber,
      ...(input.accountName?.trim() ? { account_holder_name: input.accountName.trim() } : {}),
      ...(input.ghanaCardNumber?.trim()
        ? { ghana_card_number: formatGhanaCardInput(input.ghanaCardNumber.trim()) }
        : {})
    }));
  }

  function enableManualMode() {
    setCaptureMode("manual");
    selectCustomer("");
    setLookupCustomer(null);
    setPartnerAccountMeta(null);
    setAccountNumberInput("");
    setUnmatchedAccount(null);
    setSearch("");
    resetDepositForm();
    updateCustomerSearchParam();
  }

  function enableBanksMode() {
    setCaptureMode("banks");
    selectCustomer("");
    setLookupCustomer(null);
    setPartnerAccountMeta(null);
    setAccountNumberInput("");
    setUnmatchedAccount(null);
    setSearch("");
    resetDepositForm();
    updateCustomerSearchParam();
  }

  function handleSelectCustomer(id: string, customer?: Customer) {
    setCaptureMode("banks");
    selectCustomer(id);
    setLookupCustomer(customer ?? null);
    setPartnerAccountMeta(null);
    setUnmatchedAccount(null);
    updateCustomerSearchParam(id || undefined);
  }

  async function handleAccountLookup(overrideBank?: { bankCode?: string; bankName?: string }) {
    const trimmed = accountNumberInput.trim();
    if (!trimmed) {
      showToast("Enter an account number to look up", "error");
      return;
    }

    setAccountLookupBusy(true);
    setUnmatchedAccount(null);
    try {
      // 1 & 2. Check BMS saved partner accounts + prior agency transactions first.
      if (!overrideBank) {
        const result = await resolveDepositCustomerByAccountNumber(trimmed, activeCustomers, {
          partnerBankOnly: embedded
        });
        if (result) {
          if (result.customer) {
            setCaptureMode("banks");
            setLookupCustomer(result.customer);
            selectCustomer(result.customer.id);
            if (!embedded) {
              updateCustomerSearchParam(result.customer.id);
            }
            if (result.partnerAccountNumber) {
              setPartnerAccountMeta({
                accountNumber: result.partnerAccountNumber,
                bankLabel: result.partnerBankLabel
              });
            } else {
              setPartnerAccountMeta(null);
            }
            const matchedProductId = matchDepositProductForBank(
              result.partnerBankLabel,
              result.partnerBankProductId
            );
            if (matchedProductId) {
              setBankProductId(matchedProductId);
            }
            if (result.partnerAccountName || result.partnerGhanaCardNumber) {
              setWorkflowData((prev) => ({
                ...prev,
                ...(result.partnerAccountNumber ? { account_number: result.partnerAccountNumber } : {}),
                ...(result.partnerAccountName ? { account_holder_name: result.partnerAccountName } : {}),
                ...(result.partnerGhanaCardNumber
                  ? { ghana_card_number: formatGhanaCardInput(result.partnerGhanaCardNumber) }
                  : {})
              }));
            }
            showToast(
              `Account found — ${result.partnerAccountName || result.customer.fullName}`,
              "success"
            );
            return;
          }

          if (result.partnerAccountNumber) {
            applyPartnerAccountToSlip({
              accountNumber: result.partnerAccountNumber,
              accountName: result.partnerAccountName,
              bankLabel: result.partnerBankLabel,
              bankProductId: result.partnerBankProductId,
              ghanaCardNumber: result.partnerGhanaCardNumber
            });
            showToast(
              `Account found from agency records — ${result.partnerAccountName || result.partnerAccountNumber}`,
              "success"
            );
            return;
          }
        }
      }

      // 3. Fall back to Paystack Ghana bank / MoMo resolve API when a partner bank is selected.
      const bankTarget = overrideBank ?? parseLookupBankSelection();
      const digitsOnly = trimmed.replace(/\D/g, "");
      if (hasBanking && (bankTarget.bankCode || bankTarget.bankName) && digitsOnly.length >= 6) {
        const paystackRes = await resolveBankAccountName(digitsOnly, {
          bankCode: bankTarget.bankCode,
          bankName: bankTarget.bankCode ? undefined : bankTarget.bankName
        });
        if (paystackRes.verified && paystackRes.accountName) {
          applyPartnerAccountToSlip({
            accountNumber: paystackRes.accountNumber || trimmed,
            accountName: paystackRes.accountName,
            bankLabel: paystackRes.bankName || bankTarget.bankName
          });
          showToast(
            `Verified via Paystack (${paystackRes.bankName}) — ${paystackRes.accountName}`,
            "success"
          );
          return;
        }
        setUnmatchedAccount({
          accountNumber: trimmed,
          bankName: paystackRes.bankName || bankTarget.bankName,
          message:
            paystackRes.message ||
            "Could not auto-fetch details from Paystack. Add this account directly to the deposit slip."
        });
        return;
      }

      // 4. Not yet in saved transactions — allow one-click add or choosing a bank for Paystack lookup.
      setUnmatchedAccount({
        accountNumber: trimmed,
        bankName: bankTarget.bankName,
        message: hasBanking
          ? "Account is not in saved agency transactions yet. Pick a partner bank above to verify via Paystack, or add it directly to the deposit slip."
          : "Account is not in saved records yet. Add it directly to the deposit slip to continue."
      });
    } catch (err) {
      const msg = toUserFacingError(err, "Account lookup failed");
      setUnmatchedAccount({
        accountNumber: trimmed,
        message: `${msg}. You can still add this account directly to the deposit slip.`
      });
    } finally {
      setAccountLookupBusy(false);
    }
  }



  function applyCalculatorAmount(value: number) {

    setAmount(String(value));

    if (usesWorkflowAmount) {

      setWorkflowData((prev) =>

        applyWorkflowAutoFields(captureFields, { ...prev, amount_figure: value })

      );

    }

    setCalculatorOpen(false);

  }



  async function handlePost() {

    if (captureMode === "banks" && !selectedCustomer) {
      showToast(
        `Select a customer, use banks account lookup, or switch to ${AGENCY_BANKING_ACCOUNT_LABEL.toLowerCase()} entry`,
        "error"
      );
      return;
    }

    const workflowAmount = Number(workflowData.amount_figure);

    const parsedAmount = usesWorkflowAmount ? workflowAmount : Number(amount);

    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {

      showToast("Enter a valid amount greater than zero", "error");

      return;

    }

    if (!transactionBranchId) {

      showToast("Select the branch where cash is received", "error");

      return;

    }

    if (missingDepositProduct) {
      showToast(
        embedded
          ? "No active partner bank deposit product is configured. Configure one in Bank products first."
          : "No active Susu deposit bank product is configured for this account. Configure one in Bank products first.",
        "error"
      );
      return;
    }

    if (depositProducts.length > 0 && !bankProductId) {

      showToast("Select a deposit bank product", "error");

      return;

    }

    const workflowProduct = selectedProduct ?? DEFAULT_DEPOSIT_PRODUCT;
    const workflowValidation = validateDepositCaptureWorkflow(workflowProduct, workflowData);
    if (!workflowValidation.ok) {
      showToast(workflowValidation.errors[0] ?? "Check deposit form fields", "error");
      return;
    }

    const normalizedWorkflowData = workflowValidation.data;
    const queuesForBackOffice =
      captureMode === "manual" || Boolean(partnerAccountMeta);
    const branch = branches.find((item) => item.id === transactionBranchId);
    const commission = Number(normalizedWorkflowData.commission);

    const accountHolderName =
      typeof normalizedWorkflowData.account_holder_name === "string" &&
      normalizedWorkflowData.account_holder_name.trim()
        ? normalizedWorkflowData.account_holder_name.trim()
        : selectedCustomer?.fullName?.trim() || AGENCY_BANKING_ACCOUNT_LABEL;

    setPendingPost({
      amount: parsedAmount,
      workflowData: normalizedWorkflowData,
      queuesForBackOffice
    });
    setConfirmPreview({
      accountHolderName,
      accountTypeLabel:
        captureMode === "manual"
          ? AGENCY_BANKING_ACCOUNT_LABEL
          : selectedCustomer && hasSusu
            ? isSusuCustomer(selectedCustomer)
              ? "AABANKER SUSU account"
              : "aabanker Savings account"
            : selectedCustomer
              ? "aabanker account"
              : undefined,
      amount: parsedAmount,
      amountInWords:
        typeof normalizedWorkflowData.amount_in_words === "string"
          ? normalizedWorkflowData.amount_in_words
          : undefined,
      branchName: branch ? `${branch.name} (${branch.code})` : "—",
      productLabel: selectedProduct ? bankProductDisplayLabel(selectedProduct) : undefined,
      accountNumber:
        typeof normalizedWorkflowData.account_number === "string"
          ? normalizedWorkflowData.account_number
          : undefined,
      depositorName:
        depositSelf || normalizedWorkflowData.depositor_name === "Self"
          ? "Self"
          : typeof normalizedWorkflowData.depositor_name === "string"
            ? normalizedWorkflowData.depositor_name
            : undefined,
      commission: Number.isFinite(commission) && commission > 0 ? commission : undefined,
      notes: notes.trim() || undefined,
      queuesForBackOffice
    });
    setConfirmOpen(true);

  }

  async function confirmPost() {
    if (!pendingPost) {
      return;
    }

    setConfirming(true);
    try {
      await ensureTransactionStepUpForRole(user?.role, requestStepUp);

      if (transactionBranchId) {
        let floatSummary: BranchFloatSummary | null = null;
        if (hasSusu) {
          const bootstrap = await getBranchCounterBootstrap(
            transactionBranchId,
            new Date().toISOString().slice(0, 10)
          );
          floatSummary = bootstrap.floatSummary;
        }
        const tillGate = await ensureTillReadyForAgencyDeposit({
          hasSusuModule: hasSusu,
          role: user?.role ?? "",
          branchId: transactionBranchId,
          amount: pendingPost.amount,
          floatSummary
        });
        if (!tillGate.ok) {
          showToast(tillGate.message, "error");
          return;
        }
      }

      const payload = {
        customerId: selectedCustomer?.id,
        amount: pendingPost.amount,
        transactionBranchId,
        notes: notes.trim() || undefined,
        bankProductId: bankProductId || undefined,
        workflowData: pendingPost.workflowData,
        manualPartnerAccount: pendingPost.queuesForBackOffice
      };
      const currentCaptureMode = captureMode;
      const queued = pendingPost.queuesForBackOffice;
      const postedAmount = pendingPost.amount;

      setConfirmOpen(false);
      setConfirmPreview(null);
      setPendingPost(null);

      if (currentCaptureMode === "manual") {
        resetDepositForm();
        setBankProductId("");
      } else {
        resetDepositForm();
      }
      clearTellerDepositDraft();

      showToast(`Recording deposit GHS ${formatAccountAmount(postedAmount)}…`, "info");

      void postDeposit(payload)
        .then(() => {
          if (hasSusu && useBranchCounterStore.getState().lastFetchedAt != null) {
            void useBranchCounterStore.getState().refreshSilent();
          }
          if (useTellerReconciliationStore.getState().lastFetchedAt != null) {
            void useTellerReconciliationStore.getState().refreshSilent();
          }
          showToast(
            queued
              ? `Deposit GHS ${formatAccountAmount(postedAmount)} recorded — pending back-office bank execution`
              : `Deposit GHS ${formatAccountAmount(postedAmount)} credited to customer account`,
            "success"
          );
        })
        .catch((err) => {
          showToast(toUserFacingError(err, "Failed to record deposit"), "error");
        });
    } catch (error) {
      showToast(
        error instanceof Error && error.message.includes("cancelled")
          ? "Transaction cancelled — PIN required before recording deposits"
          : toUserFacingError(error, "Could not verify till float status"),
        "error"
      );
    } finally {
      setConfirming(false);
    }
  }



  const updatedLabel = lastFetchedAt

    ? `Updated ${new Date(lastFetchedAt).toLocaleTimeString()}`

    : "Loading…";



  return (
    <div className={`branch-counter agency-deposits-counter${embedded ? " branch-counter--embedded" : ""}`}>
      <header className={`branch-counter__toolbar${embedded ? " teller-counter__embedded-bar" : ""}`}>
        <div>
          {embedded ? null : (
            <>
              <p className="role-workspace__eyebrow">Agency banking · Teller</p>
              <h2>Record deposit</h2>
            </>
          )}
          <p className="muted branch-counter__subtitle">
            {embedded
              ? `Partner bank deposits & linked bank accounts — queue for back-office bank execution · ${updatedLabel}`
              : `AABANKER SUSU & Savings credit immediately · ${AGENCY_BANKING_ACCOUNT_LABEL.toLowerCase()} deposits queue for back-office bank execution · ${updatedLabel}`}
          </p>
          {error ? <p className="error-text">{error}</p> : null}
        </div>
        <div className="branch-counter__toolbar-actions">
          <button
            type="button"
            className="button secondary branch-counter__calc-btn"
            onClick={() => setCalculatorOpen(true)}
            aria-label="Open cash calculator"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="4" y="2" width="16" height="20" rx="2" />
              <path d="M8 6h8M8 10h2M12 10h2M16 10h0M8 14h2M12 14h2M16 14h0M8 18h2M12 18h4" />
            </svg>
            Calculator
          </button>
          {embedded ? null : (
            <Link to="/app/banking/teller" className="button secondary">
              ← Teller desk
            </Link>
          )}
        </div>
      </header>

      <BranchCounterCashCalculator
        open={calculatorOpen}
        onClose={() => setCalculatorOpen(false)}
        onApply={applyCalculatorAmount}
      />

      <div className="branch-counter__workspace">
        <section className="branch-counter__find card">
          <div className="branch-counter__section-head">
            <span className="branch-counter__step">1</span>
            <h3>{embedded ? "Partner bank account" : "Find customer"}</h3>
          </div>

          <button
            type="button"
            className={`button agency-deposits-mode-btn${captureMode === "manual" ? " agency-deposits-mode-btn--active" : ""}`}
            onClick={enableManualMode}
          >
            {AGENCY_BANKING_ACCOUNT_LABEL}
          </button>

          {captureMode === "manual" ? (
            <div className="agency-deposits-manual-mode">
              <p className="muted agency-deposits-account-hint">
                {AGENCY_BANKING_ACCOUNT_LABEL} — enter all deposit slip details on the form for partner
                bank deposits without a linked AABANKER SUSU or savings profile.
              </p>
              <button type="button" className="button secondary" onClick={enableBanksMode}>
                ← Back to account search
              </button>
            </div>
          ) : (
            <>
              {!embedded && (hasSusu || activeCustomers.length > 0) ? (
                <>
                  {hasSusu ? (
                  <div className="branch-counter__type-tabs" role="tablist" aria-label="Account type">
                    {(
                      [
                        { id: "all" as const, label: "All accounts" },
                        { id: "susu" as const, label: "Susu" },
                        { id: "savings" as const, label: "Savings" }
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={customerSearchTab === tab.id}
                        className={`branch-counter__type-tab branch-counter__type-tab--deposit${customerSearchTab === tab.id ? " branch-counter__type-tab--active" : ""}`}
                        onClick={() => setCustomerSearchTab(tab.id)}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  ) : null}

                  <label className="field branch-counter__search">
                    <span className="sr-only">Search</span>
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Name, phone, or account number…"
                      autoComplete="off"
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
                        {filteredCustomers.map((customer) => (
                          <li key={customer.id}>
                            <button
                              type="button"
                              role="option"
                              aria-selected={customer.id === selectedCustomerId}
                              className={`branch-counter__pick${customer.id === selectedCustomerId ? " branch-counter__pick--active" : ""}`}
                              onClick={() => handleSelectCustomer(customer.id)}
                            >
                              <span className="branch-counter__pick-main">
                                <strong>{customer.fullName}</strong>
                                <span className="branch-counter__pick-acct">
                                  <span>{customer.accountNumber ?? "Pending acct"}</span>
                                  {customer.accountType ? (
                                    <span
                                      className={`branch-counter__pick-type branch-counter__pick-type--${customer.accountType}`}
                                    >
                                      {customer.accountType === "meba_daakye"
                                        ? "Meba Daakye"
                                        : customer.accountType.charAt(0).toUpperCase() +
                                          customer.accountType.slice(1).replace(/_/g, " ")}
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                              <span className="muted branch-counter__pick-phone">
                                {customer.phone}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              ) : null}

              <div className="agency-deposits-banks-lookup">
                <h4 className="agency-deposits-lookup-title">Banks account lookup</h4>
                <p className="muted agency-deposits-account-hint">
                  Search saved agency records or look up via Paystack. If an account is new, you can add it straight to the slip.
                </p>
                {hasBanking ? (
                  <label className="field">
                    <span>Partner bank (optional · for Paystack lookup)</span>
                    <select
                      value={lookupBankChoice}
                      disabled={accountLookupBusy}
                      onChange={(e) => setLookupBankChoice(e.target.value)}
                    >
                      <option value="">
                        {selectedProduct && !/\bsusu\b/i.test(selectedProduct.bankLabel)
                          ? `Use selected product (${selectedProduct.bankLabel})`
                          : "Select bank for Paystack lookup…"}
                      </option>
                      {partnerLookupBankLabels.length > 0 ? (
                        <optgroup label="Configured partner banks">
                          {partnerLookupBankLabels.map((label) => (
                            <option key={label} value={`product:${label}`}>
                              {label}
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                      {paystackBanks.length > 0 ? (
                        <optgroup label="Ghana banks (Paystack)">
                          {paystackBanks.map((bank) => (
                            <option key={bank.code} value={`paystack:${bank.code}:${bank.name}`}>
                              {bank.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : null}
                    </select>
                  </label>
                ) : null}
                <label className="field">
                  <span>Bank account number</span>
                  <input
                    type="text"
                    value={accountNumberInput}
                    onChange={(e) => {
                      setAccountNumberInput(e.target.value);
                      if (unmatchedAccount) {
                        setUnmatchedAccount(null);
                      }
                    }}
                    placeholder="Partner bank account number"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleAccountLookup();
                      }
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="button primary"
                  disabled={accountLookupBusy || !accountNumberInput.trim()}
                  onClick={() => void handleAccountLookup()}
                >
                  {accountLookupBusy ? "Looking up…" : "Find account"}
                </button>
                {unmatchedAccount ? (
                  <div className="agency-deposits-unmatched-card" role="status">
                    <strong>Account {unmatchedAccount.accountNumber} not in saved records</strong>
                    {unmatchedAccount.message ? (
                      <p className="muted agency-deposits-unmatched-card__msg">
                        {unmatchedAccount.message}
                      </p>
                    ) : null}
                    <div className="agency-deposits-unmatched-card__actions">
                      <button
                        type="button"
                        className="button primary"
                        onClick={() => {
                          const bankTarget = parseLookupBankSelection();
                          applyPartnerAccountToSlip({
                            accountNumber: unmatchedAccount.accountNumber,
                            bankLabel: bankTarget.bankName || unmatchedAccount.bankName
                          });
                          showToast(
                            `Account ${unmatchedAccount.accountNumber} added to deposit slip — enter holder name to continue`,
                            "info"
                          );
                        }}
                      >
                        + Add &amp; use this account
                      </button>
                      {hasBanking && parseLookupBankSelection().bankName ? (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={accountLookupBusy}
                          onClick={() => void handleAccountLookup(parseLookupBankSelection())}
                        >
                          {accountLookupBusy ? "Checking Paystack…" : "Lookup via Paystack"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                {selectedCustomer && captureMode === "banks" && partnerAccountMeta ? (
                  <div className="agency-deposits-account-result">
                    <strong>{selectedCustomer.fullName}</strong>
                    <span className="muted">
                      {partnerAccountMeta.bankLabel
                        ? `${partnerAccountMeta.bankLabel} · ${partnerAccountMeta.accountNumber}`
                        : partnerAccountMeta.accountNumber}
                    </span>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </section>

        <section className="branch-counter__main">
          <div className="branch-counter__hero card">
            <div className="branch-counter__hero-top">
              <div>
                <p className="branch-counter__hero-eyebrow">
                  {captureMode === "manual"
                    ? "Agency banking"
                    : selectedCustomer
                      ? "Selected account"
                      : "Deposit details"}
                </p>
                <h3 className="branch-counter__hero-name">
                  {captureMode === "manual"
                    ? AGENCY_BANKING_ACCOUNT_LABEL
                    : selectedCustomer?.fullName ?? "Select or look up an account"}
                </h3>
                <p className="muted">
                  {captureMode === "manual" ? (
                    "Enter all deposit slip details below"
                  ) : selectedCustomer ? (
                    embedded ? (
                      <>
                        {partnerAccountMeta?.bankLabel
                          ? `${partnerAccountMeta.bankLabel} · `
                          : "Partner bank · "}
                        {partnerAccountMeta?.accountNumber ?? "—"}
                      </>
                    ) : (
                      <>
                        {partnerAccountMeta?.accountNumber ??
                          selectedCustomer?.accountNumber ??
                          "—"}{" "}
                        · {selectedCustomer?.accountType?.replace(/_/g, " ") ?? "Account"}
                        {hasSusu && isSusuCustomer(selectedCustomer) ? " · Susu" : ""}
                      </>
                    )
                  ) : (
                    embedded
                      ? "Use Agency Banking Account or look up a linked partner bank account"
                      : "Customer name appears here after search or banks lookup"
                  )}
                </p>
              </div>
              {selectedCustomer || captureMode === "manual" ? (
                <button
                  type="button"
                  className="button secondary branch-counter__clear"
                  onClick={() => (captureMode === "manual" ? enableBanksMode() : handleSelectCustomer(""))}
                >
                  Clear
                </button>
              ) : null}
            </div>
            {!embedded && captureMode !== "manual" && selectedCustomer && hasSusu ? (
              <div className="branch-counter__hero-balances">
                <div className="branch-counter__hero-balance branch-counter__hero-balance--primary">
                  <span>Account balance</span>
                  <strong>GHS {formatAccountAmount(balances.accountBalance)}</strong>
                </div>
                <div className="branch-counter__hero-balance">
                  <span>Withdrawable</span>
                  <strong>GHS {formatAccountAmount(balances.withdrawableBalance)}</strong>
                </div>
              </div>
            ) : null}
          </div>

          <div className="branch-counter__post card">
                <div className="branch-counter__section-head branch-counter__section-head--split">
                  <div>
                    <span className="branch-counter__step">2</span>
                    <h3>Record deposit</h3>
                  </div>
                  <button
                    type="button"
                    className="button secondary branch-counter__clear-form"
                    disabled={posting}
                    onClick={clearDepositForm}
                  >
                    Clear form
                  </button>
                </div>



                <div className="branch-counter__post-grid">
                  {loading && bankProducts.length === 0 ? (
                    <label className="field">
                      <span>Deposit product</span>
                      <select disabled value="">
                        <option value="">Loading products…</option>
                      </select>
                    </label>
                  ) : depositProducts.length > 0 ? (
                    <label className="field">
                      <span>Deposit product</span>
                      <select
                        value={bankProductId}
                        disabled={posting}
                        onChange={(e) => setBankProductId(e.target.value)}
                      >
                        <option value="">Select product</option>
                        {depositProducts.map((product) => (
                          <option key={product.id} value={product.id}>
                            {bankProductDisplayLabel(product)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : bankProducts.length > 0 ? (
                    <label className="field">
                      <span>Deposit product</span>
                      <select disabled value="">
                        <option value="">
                          {embedded
                            ? "No active partner bank deposit product configured"
                            : "No active Susu deposit product configured"}
                        </option>
                      </select>
                    </label>
                  ) : null}
                  <label className="field">
                    <span>Branch</span>
                    <select
                      value={transactionBranchId}
                      disabled={posting || !branchSelectable}
                      onChange={(e) => setTransactionBranchId(e.target.value)}
                    >
                      {branches.length === 1 ? null : <option value="">Select branch</option>}
                      {branches.map((branch) => (
                        <option key={branch.id} value={branch.id}>
                          {branch.name} ({branch.code})
                        </option>
                      ))}
                    </select>
                    {!branchSelectable ? (
                      <small className="muted">
                        Locked to your registered branch until a Susu or Savings account is selected.
                      </small>
                    ) : null}
                  </label>
                  <label className="field">
                    <span>Notes (optional)</span>
                    <input
                      type="text"
                      value={notes}
                      disabled={posting}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Reference or remark"
                    />
                  </label>
                </div>

                {!usesWorkflowAmount ? (
                  <div className="branch-counter__amount-row">
                    <label className="field branch-counter__amount-field">
                      <span>Amount (GHS)</span>
                      <input
                        className="input-no-spin"
                        type="number"
                        min={0.01}
                        step={0.01}
                        inputMode="decimal"
                        value={amount}
                        disabled={posting}
                        onChange={(e) => setAmount(e.target.value)}
                        placeholder="0.00"
                      />
                    </label>
                    <div className="branch-counter__quick-amounts" aria-label="Quick amounts">
                      {QUICK_AMOUNTS.map((value) => (
                        <button
                          key={value}
                          type="button"
                          className="branch-counter__quick-btn"
                          disabled={posting}
                          onClick={() => setAmount(String(value))}
                        >
                          {value}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                <PartnerAccountVerifyBar
                  product={selectedProduct}
                  fields={visibleCaptureFields}
                  accountNumber={String(workflowData.account_number ?? "")}
                  currentAccountHolderName={String(workflowData.account_holder_name ?? "")}
                  disabled={posting}
                  onApplyAccountHolderName={(name) => {
                    setWorkflowData((prev) =>
                      applyWorkflowAutoFields(captureFields, {
                        ...prev,
                        account_holder_name: name
                      })
                    );
                  }}
                />

                {canAutoFillDepositor && (depositorLookupBusy || depositorLookup) ? (
                  <div
                    className={`momo-lookup-status ${
                      depositorLookupBusy
                        ? "momo-lookup-status--loading"
                        : depositorLookup?.verified
                          ? "momo-lookup-status--verified"
                          : "momo-lookup-status--warn"
                    }`}
                    aria-live="polite"
                  >
                    {depositorLookupBusy ? (
                      <span>Looking up depositor name for {depositorNumberDigits} via Paystack…</span>
                    ) : depositorLookup?.verified && depositorLookup.accountName ? (
                      <>
                        <span>✓</span>
                        <span>
                          Depositor verified ({depositorLookup.networkLabel}):{" "}
                          <strong>{depositorLookup.accountName}</strong>
                        </span>
                        {String(workflowData.depositor_name ?? "").trim().toLowerCase() !==
                        depositorLookup.accountName.toLowerCase() ? (
                          <button
                            type="button"
                            className="partner-verify-bar__apply-btn"
                            onClick={() => {
                              const resolved = depositorLookup.accountName!;
                              lastAutoFilledDepositorNameRef.current = resolved;
                              setWorkflowData((prev) => ({ ...prev, depositor_name: resolved }));
                            }}
                          >
                            Use verified name
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <span>
                        Could not auto-fill depositor name from {depositorLookup?.phone} — enter
                        depositor name manually.
                      </span>
                    )}
                  </div>
                ) : null}

                <DynamicWorkflowForm
                  fields={visibleCaptureFields}
                  values={workflowData}
                  disabled={posting}
                  onChange={(key, value) => {
                    setWorkflowData((prev) =>
                      applyWorkflowAutoFields(captureFields, { ...prev, [key]: value })
                    );
                    if (key === "amount_figure") {
                      setAmount(String(value));
                    }
                  }}
                />

                {usesWorkflowAmount ? (
                  <div className="branch-counter__quick-amounts" aria-label="Quick amounts">
                    {QUICK_AMOUNTS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        className="branch-counter__quick-btn"
                        disabled={posting}
                        onClick={() => {
                          setAmount(String(value));
                          setWorkflowData((prev) =>
                            applyWorkflowAutoFields(captureFields, { ...prev, amount_figure: value })
                          );
                        }}
                      >
                        {value}
                      </button>
                    ))}
                  </div>
                ) : null}

                <button
                  type="button"
                  className="button primary branch-counter__submit"
                  disabled={posting || !canPostDeposit}
                  onClick={() => void handlePost()}
                >
                  {posting ? "Posting…" : "Review & record deposit"}
                </button>
                {!canPostDeposit && captureMode === "banks" ? (
                  <p className="muted branch-counter__post-hint">
                    {embedded
                      ? "Click Agency Banking Account or look up a linked partner bank account to enable posting."
                      : "Select an account on the left or use banks account lookup to enable posting."}
                  </p>
                ) : null}
              </div>
        </section>
      </div>

      <TellerDepositConfirmModal
        open={confirmOpen}
        preview={confirmPreview}
        confirming={confirming}
        onConfirm={() => void confirmPost()}
        onCancel={() => {
          if (confirming) {
            return;
          }
          setConfirmOpen(false);
          setConfirmPreview(null);
          setPendingPost(null);
        }}
      />

      <TellerDepositStatusList
        deposits={recentDeposits}
        loading={depositsLoading && recentDeposits.length === 0}
        businessDate={depositsBusinessDate}
        onEdit={async (deposit) => {
          try {
            await updatePendingDeposit(deposit.id, {
              amount: deposit.amount,
              notes: deposit.notes
            });
            showToast("Deposit updated", "success");
          } catch (err) {
            showToast(toUserFacingError(err, "Could not update deposit"), "error");
            throw err;
          }
        }}
        onCancel={async (deposit, reason) => {
          try {
            await cancelPendingDeposit(deposit.id, reason);
            showToast("Deposit removed", "success");
          } catch (err) {
            showToast(toUserFacingError(err, "Could not delete deposit"), "error");
            throw err;
          }
        }}
      />
    </div>
  );

}


