import { create } from "zustand";
import type {
  CustomerAccountHome,
  CustomerAccountLoanPortal,
  CustomerAccountLoanRequest,
  CustomerAccountMomoLookupResult,
  CustomerAccountMomoNetwork,
  CustomerAccountNotification,
  CustomerAccountPublicStatus,
  CustomerAccountSecurityQuestionId,
  CustomerAccountStatementLine,
  CustomerAccountWithdrawal,
  SusuCustomerCycleSummary
} from "@bms/shared";
import { toUserFacingError } from "../../lib/networkError";
import {
  createLiveSyncManager,
  createSilentRefreshScheduler,
  isFresh
} from "../../app/stores/storeSync";
import {
  changeCustomerAccountPin,
  getCustomerAccountHome,
  getCustomerAccountLoanPortal,
  getCustomerAccountPassbook,
  getCustomerAccountStatement,
  getCustomerAccountStatus,
  listCustomerAccountNotifications,
  listCustomerAccountWithdrawals,
  lockCustomerAccountBalance,
  lookupCustomerAccountMomo,
  markCustomerAccountNotificationsRead,
  readCustomerAccountToken,
  recoverCustomerAccountPin,
  cancelCustomerAccountWithdrawal,
  requestCustomerAccountLoan,
  requestCustomerAccountWithdrawal,
  setupCustomerAccountPin,
  setupCustomerAccountSecurityQuestion,
  startCustomerAccountPinRecovery,
  switchCustomerAccount,
  unlockCustomerAccountPin
} from "../customerAccountApi";

const STALE_MS = 60_000;

type PassbookPayload = {
  accountType?: string;
  susu?: SusuCustomerCycleSummary;
  statement: CustomerAccountStatementLine[];
  amountsVisible?: boolean;
};

type CustomerAccountState = {
  subdomain: string | null;
  status: CustomerAccountPublicStatus | null;
  home: CustomerAccountHome | null;
  statement: CustomerAccountStatementLine[];
  passbook: PassbookPayload | null;
  withdrawals: CustomerAccountWithdrawal[];
  notifications: CustomerAccountNotification[];
  loanPortal: CustomerAccountLoanPortal | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  hydrate: (input: { subdomain: string; force?: boolean }) => Promise<void>;
  acceptHome: (home: CustomerAccountHome) => void;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
  hideAmounts: () => void;
  startLiveSync: () => void;
  stopLiveSync: () => void;
  setupPin: (
    pin: string,
    confirmPin: string,
    securityQuestion: CustomerAccountSecurityQuestionId,
    securityAnswer: string
  ) => Promise<void>;
  setupSecurityQuestion: (
    securityQuestion: CustomerAccountSecurityQuestionId,
    securityAnswer: string
  ) => Promise<void>;
  unlockPin: (pin: string, scope: "balance" | "amounts") => Promise<void>;
  hideBalance: () => Promise<void>;
  changePin: (currentPin: string, pin: string, confirmPin: string) => Promise<void>;
  startPinRecovery: () => Promise<{ question: string; pinLocked: boolean; securityLocked: boolean }>;
  recoverPin: (securityAnswer: string, pin: string, confirmPin: string) => Promise<void>;
  switchAccount: (customerId: string) => Promise<void>;
  lookupMomo: (
    phone: string,
    network: CustomerAccountMomoNetwork
  ) => Promise<CustomerAccountMomoLookupResult>;
  submitWithdrawal: (input: {
    pin: string;
    amount: number;
    fulfillmentMode: "next_day_cash" | "momo";
    momoNumber?: string;
    momoNetwork?: CustomerAccountMomoNetwork;
    momoAccountName?: string;
  }) => Promise<CustomerAccountWithdrawal>;
  cancelWithdrawal: (id: string, pin: string) => Promise<CustomerAccountWithdrawal>;
  submitLoan: (input: CustomerAccountLoanRequest) => Promise<void>;
  markNotificationsRead: (id?: string) => Promise<void>;
  clear: () => void;
};

const liveSync = createLiveSyncManager();
const silentScheduler = createSilentRefreshScheduler();
let inFlight: Promise<void> | null = null;
let statusFetchedAt: number | null = null;

async function loadAll(onHome?: (home: CustomerAccountHome) => void): Promise<{
  home: CustomerAccountHome;
  statement: CustomerAccountStatementLine[];
  passbook: PassbookPayload;
  withdrawals: CustomerAccountWithdrawal[] | null;
  notifications: CustomerAccountNotification[];
  loanPortal: CustomerAccountLoanPortal | null;
}> {
  const home = await getCustomerAccountHome();
  onHome?.(home);
  const [statement, passbook, notifications] = await Promise.all([
    getCustomerAccountStatement(),
    getCustomerAccountPassbook(),
    listCustomerAccountNotifications().catch(() => [])
  ]);
  let withdrawals: CustomerAccountWithdrawal[] | null = [];
  if (home.withdrawalEnabled) {
    withdrawals = await listCustomerAccountWithdrawals().catch(() => null);
  }
  const loanPortal = home.loanRequestEnabled
    ? await getCustomerAccountLoanPortal().catch(() => null)
    : null;
  return { home, statement, passbook, withdrawals, notifications, loanPortal };
}

export const useCustomerAccountStore = create<CustomerAccountState>((set, get) => ({
  subdomain: null,
  status: null,
  home: null,
  statement: [],
  passbook: null,
  withdrawals: [],
  notifications: [],
  loanPortal: null,
  loading: false,
  refreshing: false,
  error: null,
  lastFetchedAt: null,

  hydrate: async ({ subdomain, force }) => {
    const sameCompany = get().subdomain === subdomain && get().status;
    set({ subdomain });
    if (!force && sameCompany && isFresh(statusFetchedAt, STALE_MS)) {
      if (!get().status?.enabled || !readCustomerAccountToken()) {
        return;
      }
    } else {
      try {
        const status = await getCustomerAccountStatus(subdomain);
        statusFetchedAt = Date.now();
        set({ status, error: null });
        if (!status.enabled || !readCustomerAccountToken()) {
          return;
        }
      } catch (error) {
        statusFetchedAt = null;
        set({
          status: null,
          error: toUserFacingError(error, "Could not open this company account page")
        });
        return;
      }
    }
    if (!force && isFresh(get().lastFetchedAt, STALE_MS) && get().home) {
      return;
    }
    await get().refresh();
  },

  acceptHome: (home) => {
    set({ home, loading: false, error: null });
  },

  refresh: async () => {
    if (!readCustomerAccountToken()) {
      return;
    }
    if (inFlight) {
      set({ refreshing: Boolean(get().home) });
      await inFlight;
      set({ refreshing: false });
      return;
    }
    set({ loading: !get().home, refreshing: Boolean(get().home), error: null });
    inFlight = loadAll((home) => {
      set({ home, loading: false });
    })
      .then((payload) => {
        set({
          home: payload.home,
          statement: payload.statement,
          passbook: payload.passbook,
          withdrawals: payload.withdrawals ?? get().withdrawals,
          notifications: payload.notifications,
          loanPortal: payload.loanPortal,
          loading: false,
          refreshing: false,
          lastFetchedAt: Date.now(),
          error: null
        });
      })
      .catch((error) => {
        set({
          loading: false,
          refreshing: false,
          error: toUserFacingError(error, "Could not load account")
        });
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },

  refreshSilent: async () => {
    if (!readCustomerAccountToken()) {
      return;
    }
    if (inFlight) {
      return inFlight;
    }
    inFlight = loadAll()
      .then((payload) => {
        set({
          home: payload.home,
          statement: payload.statement,
          passbook: payload.passbook,
          withdrawals: payload.withdrawals ?? get().withdrawals,
          notifications: payload.notifications,
          loanPortal: payload.loanPortal,
          loading: false,
          lastFetchedAt: Date.now(),
          error: null
        });
      })
      .catch(() => {
        set({ loading: false });
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },

  hideAmounts: () => {
    const home = get().home;
    const passbook = get().passbook;
    set({
      home: home
        ? {
            ...home,
            amountsVisible: false,
            amountsUnlockExpiresAt: null
          }
        : home,
      passbook: passbook
        ? {
            ...passbook,
            amountsVisible: false
          }
        : passbook
    });
  },

  startLiveSync: () => {
    liveSync.start({
      getTenantId: () => get().status?.tenantId ?? get().subdomain ?? "customer-account",
      tables: [
        "ledger_entries",
        "customer_balance_disclosures",
        "customer_account_notifications",
        "loan_applications"
      ],
      onRefresh: () => {
        silentScheduler.schedule(() => {
          void get().refreshSilent();
        });
      },
      isStale: () => !isFresh(get().lastFetchedAt, STALE_MS)
    });
  },

  stopLiveSync: () => {
    liveSync.stop();
    silentScheduler.clear();
  },

  setupPin: async (pin, confirmPin, securityQuestion, securityAnswer) => {
    const home = await setupCustomerAccountPin(pin, confirmPin, securityQuestion, securityAnswer);
    set({ home, lastFetchedAt: null });
    if (inFlight) {
      await inFlight;
    }
    await get().refreshSilent();
  },

  setupSecurityQuestion: async (securityQuestion, securityAnswer) => {
    const home = await setupCustomerAccountSecurityQuestion(securityQuestion, securityAnswer);
    set({ home, lastFetchedAt: null });
    await get().refreshSilent();
  },

  unlockPin: async (pin, scope) => {
    const home = await unlockCustomerAccountPin(pin, scope);
    set({ home, lastFetchedAt: null });
    void get().refreshSilent();
  },

  hideBalance: async () => {
    const current = get().home;
    if (current) {
      set({
        home: {
          ...current,
          balanceVisible: false,
          accountBalance: null,
          withdrawableBalance: null,
          lockedBalance: null,
          balanceUnlockExpiresAt: null
        }
      });
    }
    try {
      const home = await lockCustomerAccountBalance();
      set({ home });
    } catch {
      // UI already hid the balance
    }
  },

  changePin: async (currentPin, pin, confirmPin) => {
    await changeCustomerAccountPin(currentPin, pin, confirmPin);
  },

  startPinRecovery: async () => startCustomerAccountPinRecovery(),

  recoverPin: async (securityAnswer, pin, confirmPin) => {
    const home = await recoverCustomerAccountPin(securityAnswer, pin, confirmPin);
    set({ home, lastFetchedAt: null });
    void get().refreshSilent();
  },

  switchAccount: async (customerId) => {
    const home = await switchCustomerAccount(customerId);
    set({
      home,
      statement: [],
      passbook: null,
      withdrawals: [],
      notifications: [],
      loanPortal: null,
      lastFetchedAt: null
    });
    void get().refreshSilent();
  },

  lookupMomo: async (phone, network) => lookupCustomerAccountMomo(phone, network),

  submitWithdrawal: async (input) => {
    const created = await requestCustomerAccountWithdrawal(input);
    set({
      withdrawals: [created, ...get().withdrawals.filter((row) => row.id !== created.id)],
      lastFetchedAt: null
    });
    await get().refreshSilent();
    return created;
  },

  cancelWithdrawal: async (id, pin) => {
    const cancelled = await cancelCustomerAccountWithdrawal(id, pin);
    set({
      withdrawals: get().withdrawals.map((row) => (row.id === cancelled.id ? cancelled : row)),
      lastFetchedAt: null
    });
    await get().refreshSilent();
    return cancelled;
  },

  submitLoan: async (input) => {
    await requestCustomerAccountLoan(input);
    set({ lastFetchedAt: null });
    await get().refreshSilent();
  },

  markNotificationsRead: async (id) => {
    const notifications = await markCustomerAccountNotificationsRead(id);
    const home = get().home;
    set({
      notifications,
      home: home
        ? {
            ...home,
            unreadNotificationCount: notifications.filter((item) => !item.readAt).length
          }
        : home
    });
  },

  clear: () => {
    set({
      home: null,
      statement: [],
      passbook: null,
      withdrawals: [],
      notifications: [],
      loanPortal: null,
      lastFetchedAt: null,
      error: null
    });
    statusFetchedAt = null;
  }
}));
