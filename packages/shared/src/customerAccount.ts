import { z } from "zod";

export const CUSTOMER_ACCOUNT_PIN_LENGTH = 6;
export const CUSTOMER_ACCOUNT_BALANCE_UNLOCK_MS = 60_000;
export const CUSTOMER_ACCOUNT_AMOUNTS_UNLOCK_MS = 5 * 60_000;
export const CUSTOMER_ACCOUNT_PIN_MAX_ATTEMPTS = 3;
export const CUSTOMER_ACCOUNT_SECURITY_MAX_ATTEMPTS = 3;
export const CUSTOMER_ACCOUNT_OTP_MAX_ATTEMPTS = 3;

export const CUSTOMER_ACCOUNT_SECURITY_QUESTIONS = [
  { id: "birth_town", label: "What town were you born in?" },
  { id: "mother_first", label: "What is your mother's first name?" },
  { id: "personal_word", label: "What personal word do you want to use?" }
] as const;

export type CustomerAccountSecurityQuestionId =
  (typeof CUSTOMER_ACCOUNT_SECURITY_QUESTIONS)[number]["id"];

export function customerAccountSecurityQuestionLabel(id: string | undefined): string | undefined {
  return CUSTOMER_ACCOUNT_SECURITY_QUESTIONS.find((question) => question.id === id)?.label;
}

export function normalizeCustomerAccountSecurityAnswer(answer: string): string {
  return answer.trim().toLowerCase().replace(/\s+/g, " ");
}

export const CUSTOMER_ACCOUNT_PHONE_ERROR =
  "Enter a 10-digit phone number, or +233 followed by 9 digits.";

/** Local 10-digit `0XXXXXXXXX`, or `+233` plus exactly 9 digits. Spaces and dashes are ignored. */
export function compactCustomerAccountPhone(raw: string): string {
  return raw.trim().replace(/[\s-]/g, "");
}

export function isCustomerAccountPhone(raw: string): boolean {
  const value = compactCustomerAccountPhone(raw);
  return /^0\d{9}$/.test(value) || /^\+233\d{9}$/.test(value);
}

export function customerAccountPhoneError(raw: string): string | null {
  return isCustomerAccountPhone(raw) ? null : CUSTOMER_ACCOUNT_PHONE_ERROR;
}

/** Keep a leading `+` for `+233…`; otherwise keep at most 10 digits. */
export function sanitizeCustomerAccountPhoneInput(raw: string): string {
  const compact = compactCustomerAccountPhone(raw);
  if (compact.startsWith("+")) {
    return `+${compact.slice(1).replace(/\D/g, "")}`.slice(0, 13);
  }
  return compact.replace(/\D/g, "").slice(0, 10);
}

const weakCustomerPins = new Set([
  "000000",
  "111111",
  "222222",
  "333333",
  "444444",
  "555555",
  "666666",
  "777777",
  "888888",
  "999999",
  "123456",
  "654321",
  "012345",
  "543210",
  "121212",
  "112233",
  "123123"
]);

export function validateCustomerAccountPinFormat(pin: string): string | null {
  if (!/^\d{6}$/.test(pin)) {
    return "PIN must be exactly 6 digits";
  }
  if (weakCustomerPins.has(pin)) {
    return "Choose a stronger PIN. Avoid sequences and repeated digits.";
  }
  return null;
}

export const customerAccountPhoneSchema = z
  .string()
  .trim()
  .refine(isCustomerAccountPhone, CUSTOMER_ACCOUNT_PHONE_ERROR);

export const customerAccountOtpRequestSchema = z.object({
  subdomain: z.string().trim().min(2).max(63),
  phone: customerAccountPhoneSchema
});

export const customerAccountOtpVerifySchema = z.object({
  subdomain: z.string().trim().min(2).max(63),
  phone: customerAccountPhoneSchema,
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code")
});

export const customerAccountLoginStartSchema = z.object({
  subdomain: z.string().trim().min(2).max(63),
  phone: customerAccountPhoneSchema
});

export const customerAccountSelectSchema = z.object({
  choiceToken: z.string().trim().min(16),
  customerId: z.string().trim().min(1)
});

export const customerAccountSwitchSchema = z.object({
  customerId: z.string().trim().min(1)
});

const customerAccountPinValueSchema = z.string().trim().regex(/^\d{6}$/, "Enter your 6-digit PIN");

export const customerAccountPinLoginSchema = z.object({
  subdomain: z.string().trim().min(2).max(63),
  phone: customerAccountPhoneSchema,
  pin: customerAccountPinValueSchema,
  customerId: z.string().trim().min(1).optional()
});
const customerAccountSecurityQuestionSchema = z.enum(["birth_town", "mother_first", "personal_word"]);
const customerAccountSecurityAnswerSchema = z
  .string()
  .trim()
  .min(2, "Enter your security answer")
  .max(80, "Keep the security answer under 80 characters");

export const customerAccountPinSetupSchema = z
  .object({
    pin: customerAccountPinValueSchema,
    confirmPin: customerAccountPinValueSchema,
    securityQuestion: customerAccountSecurityQuestionSchema,
    securityAnswer: customerAccountSecurityAnswerSchema
  })
  .superRefine((data, ctx) => {
    const formatError = validateCustomerAccountPinFormat(data.pin);
    if (formatError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: formatError, path: ["pin"] });
    }
    if (data.pin !== data.confirmPin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "PIN confirmation does not match",
        path: ["confirmPin"]
      });
    }
  });

export const customerAccountSecuritySetupSchema = z.object({
  securityQuestion: customerAccountSecurityQuestionSchema,
  securityAnswer: customerAccountSecurityAnswerSchema
});

export const customerAccountPinRecoverSchema = z
  .object({
    securityAnswer: customerAccountSecurityAnswerSchema,
    pin: customerAccountPinValueSchema,
    confirmPin: customerAccountPinValueSchema
  })
  .superRefine((data, ctx) => {
    const formatError = validateCustomerAccountPinFormat(data.pin);
    if (formatError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: formatError, path: ["pin"] });
    }
    if (data.pin !== data.confirmPin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "PIN confirmation does not match",
        path: ["confirmPin"]
      });
    }
  });

export const customerAccountPinRecoverStartSchema = z.object({
  subdomain: z.string().trim().min(2).max(63),
  phone: customerAccountPhoneSchema,
  customerId: z.string().trim().min(1)
});

export const customerAccountPinRecoverLoginSchema = z
  .object({
    subdomain: z.string().trim().min(2).max(63),
    phone: customerAccountPhoneSchema,
    customerId: z.string().trim().min(1),
    securityAnswer: customerAccountSecurityAnswerSchema,
    pin: customerAccountPinValueSchema,
    confirmPin: customerAccountPinValueSchema
  })
  .superRefine((data, ctx) => {
    const formatError = validateCustomerAccountPinFormat(data.pin);
    if (formatError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: formatError, path: ["pin"] });
    }
    if (data.pin !== data.confirmPin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "PIN confirmation does not match",
        path: ["confirmPin"]
      });
    }
  });

export const customerAccountPinUnlockSchema = z.object({
  pin: customerAccountPinValueSchema,
  scope: z.enum(["balance", "amounts"]).default("balance")
});

export const customerAccountPinChangeSchema = z
  .object({
    currentPin: customerAccountPinValueSchema,
    pin: customerAccountPinValueSchema,
    confirmPin: customerAccountPinValueSchema
  })
  .superRefine((data, ctx) => {
    const formatError = validateCustomerAccountPinFormat(data.pin);
    if (formatError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: formatError, path: ["pin"] });
    }
    if (data.pin !== data.confirmPin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "PIN confirmation does not match",
        path: ["confirmPin"]
      });
    }
    if (data.pin === data.currentPin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Choose a different PIN. The old PIN cannot be used.",
        path: ["pin"]
      });
    }
  });

export const customerAccountPinResetSchema = z
  .object({
    code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
    pin: customerAccountPinValueSchema,
    confirmPin: customerAccountPinValueSchema
  })
  .superRefine((data, ctx) => {
    const formatError = validateCustomerAccountPinFormat(data.pin);
    if (formatError) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: formatError, path: ["pin"] });
    }
    if (data.pin !== data.confirmPin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "PIN confirmation does not match",
        path: ["confirmPin"]
      });
    }
  });

export type CustomerAccountOtpRequest = z.infer<typeof customerAccountOtpRequestSchema>;
export type CustomerAccountOtpVerify = z.infer<typeof customerAccountOtpVerifySchema>;
export type CustomerAccountLoginStart = z.infer<typeof customerAccountLoginStartSchema>;
export type CustomerAccountPinLogin = z.infer<typeof customerAccountPinLoginSchema>;
export type CustomerAccountSelect = z.infer<typeof customerAccountSelectSchema>;
export type CustomerAccountSwitch = z.infer<typeof customerAccountSwitchSchema>;
export type CustomerAccountPinSetup = z.infer<typeof customerAccountPinSetupSchema>;
export type CustomerAccountSecuritySetup = z.infer<typeof customerAccountSecuritySetupSchema>;
export type CustomerAccountPinUnlock = z.infer<typeof customerAccountPinUnlockSchema>;
export type CustomerAccountPinChange = z.infer<typeof customerAccountPinChangeSchema>;
export type CustomerAccountPinReset = z.infer<typeof customerAccountPinResetSchema>;
export type CustomerAccountPinRecover = z.infer<typeof customerAccountPinRecoverSchema>;
export type CustomerAccountPinRecoverStart = z.infer<typeof customerAccountPinRecoverStartSchema>;
export type CustomerAccountPinRecoverLogin = z.infer<typeof customerAccountPinRecoverLoginSchema>;

export const CUSTOMER_APP_REQUESTER_ID = "customer-app";

export const customerAccountMomoNetworkSchema = z.enum(["MTN", "VOD", "ATL"]);

export const customerAccountMomoLookupSchema = z.object({
  phone: z.string().trim().min(9, "Enter the MoMo number"),
  network: customerAccountMomoNetworkSchema
});

export const customerAccountWithdrawalCancelSchema = z.object({
  pin: customerAccountPinValueSchema
});

export const CUSTOMER_APP_CANCEL_REASON = "Cancelled by the customer";

export const customerAccountWithdrawalRequestSchema = z
  .object({
    pin: customerAccountPinValueSchema,
    amount: z.number().positive("Enter an amount greater than zero"),
    fulfillmentMode: z.enum(["next_day_cash", "momo"]),
    momoNumber: z.string().trim().min(9).optional(),
    momoNetwork: customerAccountMomoNetworkSchema.optional(),
    momoAccountName: z.string().trim().min(2).max(120).optional(),
    reason: z.string().trim().min(3).max(200).optional()
  })
  .superRefine((data, ctx) => {
    if (data.fulfillmentMode !== "momo") {
      return;
    }
    if (!data.momoNumber) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Enter the MoMo number",
        path: ["momoNumber"]
      });
    }
    if (!data.momoNetwork) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Select MTN, Telecel, or AirtelTigo",
        path: ["momoNetwork"]
      });
    }
  });

export type CustomerAccountMomoLookup = z.infer<typeof customerAccountMomoLookupSchema>;
export type CustomerAccountWithdrawalRequest = z.infer<typeof customerAccountWithdrawalRequestSchema>;
export type CustomerAccountWithdrawalCancel = z.infer<typeof customerAccountWithdrawalCancelSchema>;
export type CustomerAccountMomoNetwork = z.infer<typeof customerAccountMomoNetworkSchema>;

export type CustomerAccountWithdrawal = {
  id: string;
  amount: number;
  fulfillmentMode: "next_day_cash" | "momo";
  status: string;
  requestedAt: string;
  approvedAt?: string;
  paidAt?: string;
  rejectedReason?: string;
  momoNumber?: string;
  momoAccountName?: string;
  momoNetwork?: CustomerAccountMomoNetwork;
};

export type CustomerAccountLoanSummary = {
  id: string;
  productName?: string;
  principalAmount: number;
  status: string;
  appliedAt: string;
  rejectionReason?: string;
  outstandingPrincipal?: number;
};

export type CustomerAccountLoanProduct = {
  id: string;
  name: string;
  minAmount: number;
  maxAmount: number;
  interestRatePercent: number;
  termMonths: number;
  repaymentFrequency: string;
};

export type CustomerAccountLoanPortal = {
  enabled: boolean;
  qualified: boolean;
  kycReady: boolean;
  suggestedMaxLoanGhs: number;
  reasons: string[];
  products: CustomerAccountLoanProduct[];
  applications: CustomerAccountLoanSummary[];
};

export const customerAccountLoanRequestSchema = z.object({
  pin: customerAccountPinValueSchema,
  productId: z.string().trim().min(1, "Choose a loan product"),
  principalAmount: z.number().positive("Enter a loan amount"),
  loanPurpose: z.enum([
    "working_capital",
    "business_expansion",
    "education",
    "medical",
    "home_improvement",
    "debt_consolidation",
    "equipment",
    "personal",
    "other"
  ]),
  loanPurposeOther: z.string().trim().max(120).optional(),
  sourceOfIncome: z.enum(["salary", "business", "trading", "farming", "pension", "remittance", "other"]),
  sourceOfIncomeOther: z.string().trim().max(120).optional(),
  occupation: z.string().trim().min(1, "Enter your occupation"),
  monthlyIncome: z.number().positive("Enter your monthly income"),
  guarantor: z.object({
    fullName: z.string().trim().min(1, "Enter the guarantor name"),
    phone: z.string().trim().min(9, "Enter the guarantor phone"),
    relationship: z.string().trim().min(1, "Enter the relationship"),
    occupation: z.string().trim().min(1, "Enter the guarantor occupation"),
    location: z.string().trim().min(1, "Enter the guarantor location")
  })
}).superRefine((data, ctx) => {
  if (data.loanPurpose === "other" && !data.loanPurposeOther?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Describe the loan purpose",
      path: ["loanPurposeOther"]
    });
  }
  if (data.sourceOfIncome === "other" && !data.sourceOfIncomeOther?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Describe the income source",
      path: ["sourceOfIncomeOther"]
    });
  }
});

export type CustomerAccountLoanRequest = z.infer<typeof customerAccountLoanRequestSchema>;

export type CustomerAccountNotification = {
  id: string;
  kind: string;
  title: string;
  body: string;
  withdrawalId?: string;
  readAt?: string | null;
  createdAt: string;
};

export type CustomerAccountMomoLookupResult = {
  configured: boolean;
  verified: boolean;
  phone: string;
  network: CustomerAccountMomoNetwork;
  networkLabel: string;
  accountName: string | null;
  message?: string;
};

export type CustomerAccountLoginStartResult = {
  method: "otp" | "pin";
  accounts: CustomerAccountChoice[];
  smsAvailable: boolean;
};

export type CustomerAccountChoice = {
  id: string;
  fullName: string;
  accountNumber?: string;
  accountType?: string;
  pinLocked?: boolean;
};

export type CustomerAccountStaffPinStatus = {
  pinSet: boolean;
  pinLocked: boolean;
  securityLocked: boolean;
  failedAttempts: number;
};

export type CustomerAccountPublicStatus = {
  enabled: boolean;
  withdrawalEnabled?: boolean;
  name: string;
  subdomain: string;
  logoUrl?: string;
  brandColor?: string;
  tenantId?: string;
  officePhone?: string;
  officeAddress?: string;
};

export type CustomerAccountHome = {
  id: string;
  fullName: string;
  accountNumber?: string;
  accountType?: string;
  status: string;
  phone: string;
  pinSet: boolean;
  pinLocked: boolean;
  securityQuestionSet: boolean;
  securityQuestion?: string;
  securityLocked: boolean;
  pinAttemptsRemaining?: number;
  balanceVisible: boolean;
  amountsVisible: boolean;
  balanceUnlockExpiresAt?: string | null;
  amountsUnlockExpiresAt?: string | null;
  accountBalance: number | null;
  withdrawableBalance: number | null;
  lockedBalance?: number | null;
  loanCollateralLocked?: number | null;
  loanReserveAmount?: number | null;
  dailyContributionAmount?: number | null;
  linkedAccounts?: CustomerAccountChoice[];
  withdrawalEnabled?: boolean;
  pendingWithdrawal?: CustomerAccountWithdrawal | null;
  loanRequestEnabled?: boolean;
  loanQualified?: boolean;
  loanSuggestedMaxGhs?: number | null;
  pendingLoan?: CustomerAccountLoanSummary | null;
  unreadNotificationCount?: number;
  branchName?: string;
  branchCode?: string;
  officeAddress?: string;
  lastSignedInAt?: string | null;
};

/** Customer-facing activity text. Internal batch ids stay off the customer app. */
export function customerAccountActivityLabel(
  reason: string | undefined,
  entryType: "credit" | "debit"
): string {
  const fallback = entryType === "credit" ? "Deposit" : "Withdrawal";
  const raw = reason?.trim() ?? "";
  if (!raw) {
    return fallback;
  }
  if (/\bbatch\b/i.test(raw) || /batch\s*post/i.test(raw)) {
    return fallback;
  }
  const cleaned = raw
    .replace(/\s*·\s*disclosure:[0-9a-f-]+/gi, "")
    .replace(/\s*disclosure:[0-9a-f-]+/gi, "")
    .trim();
  if (/customer app withdrawal/i.test(cleaned)) {
    return "Customer app withdrawal";
  }
  return cleaned || fallback;
}

export type CustomerAccountStatementLine = {
  id: string;
  createdAt: string;
  entryType: "credit" | "debit";
  amount: number | null;
  balanceAfter: number | null;
  reason?: string;
  reversalStatus?: "posted" | "reversed";
};
