import { create } from "zustand";
import type {
  CustomerAccountHome,
  CustomerAccountPublicStatus,
  CustomerAccountSecurityQuestionId,
  CustomerAccountStatementLine,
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
  getCustomerAccountPassbook,
  getCustomerAccountStatement,
  getCustomerAccountStatus,
  lockCustomerAccountBalance,
  readCustomerAccountToken,
  recoverCustomerAccountPin,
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
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  hydrate: (input: { subdomain: string; force?: boolean }) => Promise<void>;
  refresh: () => Promise<void>;
  refreshSilent: () => Promise<void>;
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
  clear: () => void;
};

const liveSync = createLiveSyncManager();
const silentScheduler = createSilentRefreshScheduler();
let inFlight: Promise<void> | null = null;

async function loadAll(): Promise<{
  home: CustomerAccountHome;
  statement: CustomerAccountStatementLine[];
  passbook: PassbookPayload;
}> {
  const [home, statement, passbook] = await Promise.all([
    getCustomerAccountHome(),
    getCustomerAccountStatement(),
    getCustomerAccountPassbook()
  ]);
  return { home, statement, passbook };
}

export const useCustomerAccountStore = create<CustomerAccountState>((set, get) => ({
  subdomain: null,
  status: null,
  home: null,
  statement: [],
  passbook: null,
  loading: false,
  refreshing: false,
  error: null,
  lastFetchedAt: null,

  hydrate: async ({ subdomain, force }) => {
    set({ subdomain });
    try {
      const status = await getCustomerAccountStatus(subdomain);
      set({ status, error: null });
      if (!status.enabled || !readCustomerAccountToken()) {
        return;
      }
    } catch (error) {
      set({
        status: null,
        error: toUserFacingError(error, "Could not open this company account page")
      });
      return;
    }
    if (!force && isFresh(get().lastFetchedAt, STALE_MS) && get().home) {
      return;
    }
    await get().refresh();
  },

  refresh: async () => {
    if (!readCustomerAccountToken()) {
      return;
    }
    if (inFlight) {
      return inFlight;
    }
    set({ loading: !get().home, refreshing: Boolean(get().home), error: null });
    inFlight = loadAll()
      .then((payload) => {
        set({
          home: payload.home,
          statement: payload.statement,
          passbook: payload.passbook,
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
    silentScheduler.schedule(() => {
      void get().refresh();
    });
  },

  startLiveSync: () => {
    liveSync.start({
      getTenantId: () => get().home?.id ?? "customer-account",
      tables: ["ledger_entries", "customers"],
      onRefresh: () => {
        void get().refreshSilent();
      }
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
    await get().refresh();
  },

  setupSecurityQuestion: async (securityQuestion, securityAnswer) => {
    const home = await setupCustomerAccountSecurityQuestion(securityQuestion, securityAnswer);
    set({ home, lastFetchedAt: null });
    await get().refresh();
  },

  unlockPin: async (pin, scope) => {
    const home = await unlockCustomerAccountPin(pin, scope);
    set({ home, lastFetchedAt: null });
    void get().refresh();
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
    void get().refresh();
  },

  switchAccount: async (customerId) => {
    const home = await switchCustomerAccount(customerId);
    set({
      home,
      statement: [],
      passbook: null,
      lastFetchedAt: null
    });
    if (inFlight) {
      await inFlight;
    }
    await get().refresh();
  },

  clear: () => {
    set({
      home: null,
      statement: [],
      passbook: null,
      lastFetchedAt: null,
      error: null
    });
  }
}));
