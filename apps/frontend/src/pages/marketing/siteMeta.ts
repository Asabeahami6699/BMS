export const SITE_ORIGIN = "https://aabanker.com";
export const SITE_NAME = "AABanker";
export const SITE_PHONE = "0545276368";
export const SITE_PHONE_TEL = "+233545276368";
export const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}/images/landing/hero-banking.jpg`;

export const DEFAULT_TITLE =
  "AABanker | Susu, Cooperative & Microfinance Software in Ghana";
export const DEFAULT_DESCRIPTION =
  "AABanker is banking management software for Ghanaian cooperatives, Susu operators, rural banks and microfinance institutions. Run field collections, teller counters, agency banking, loans, vault close, SHA-256 audit trails, and a customer app for balances, statements, and withdrawals in one system.";

export type MarketingPageSlug =
  | "susu-management-software-ghana"
  | "microfinance-management-software"
  | "cooperative-credit-union-software"
  | "agency-banking-software"
  | "loan-management-software";

export type MarketingSolutionPage = {
  slug: MarketingPageSlug;
  path: `/${MarketingPageSlug}`;
  navLabel: string;
  title: string;
  description: string;
  h1: string;
  eyebrow: string;
  intro: string;
  whoFor: string;
  outcomes: string[];
  features: Array<{ title: string; text: string }>;
  faqs: Array<{ q: string; a: string }>;
};

export const MARKETING_PAGES: MarketingSolutionPage[] = [
  {
    slug: "susu-management-software-ghana",
    path: "/susu-management-software-ghana",
    navLabel: "Susu software",
    title: "Susu Management Software in Ghana | AABanker",
    description:
      "AABanker is Susu management software for Ghana: field-agent collections, call-over, 31-day cycles and commissions, dormant-account alerts, and branch vault close.",
    h1: "Susu management software built for Ghana",
    eyebrow: "Susu collections & field operations",
    intro:
      "AABanker is banking software used by Ghanaian cooperatives and Susu operators to run daily mobilizer collections, call-over, cycle commissions, and cash handover without losing control of the vault.",
    whoFor:
      "Susu companies, cooperatives, and rural savings groups that collect daily or weekly contributions through field agents (mobilizers) and need the office to post, reconcile, and close cash the same day.",
    outcomes: [
      "Field agents record collections on the phone, including offline, then sync.",
      "Call-over checks only customers collected today before coordinator posting.",
      "31-day Susu cycles, commission boxes, and passbook summaries stay in sync with the ledger.",
      "Dormant and zero-collection alerts help coordinators follow up slipping routes."
    ],
    features: [
      {
        title: "Daily collection batches",
        text: "Mobilizers collect by customer, top up same-day payments, share receipts, and uncollect a mistaken draft line before the batch is posted."
      },
      {
        title: "Call-over & cash variance",
        text: "Coordinators post batches against cash received, open shortage or overage cases, and keep reversals linked to the original batch."
      },
      {
        title: "Cycles & commissions",
        text: "Track Susu passbook boxes, institution commission, and customer savings credited per 31-day page."
      }
    ],
    faqs: [
      {
        q: "Is AABanker Susu software for Ghana?",
        a: "Yes. AABanker is built for Ghanaian Susu and cooperative operations: field collections, Ghana Card / Tier 1 KYC caps, GHS amounts, and office call-over."
      },
      {
        q: "Can field collectors work without internet?",
        a: "Yes. Agents can queue collections on the phone and retry or discard failed items when they are back online."
      }
    ]
  },
  {
    slug: "microfinance-management-software",
    path: "/microfinance-management-software",
    navLabel: "Microfinance",
    title: "Microfinance Management Software | AABanker",
    description:
      "Microfinance management software for African MFIs and Ghanaian cooperatives: savings, loans, teller, payroll, audit trails, and multi-branch control.",
    h1: "Microfinance management software for multi-branch institutions",
    eyebrow: "MFI & savings operations",
    intro:
      "AABanker brings savings, credit, teller cash, staff payroll, and owner-grade security into one workspace so microfinance institutions are not running Susu on spreadsheets and loans in a separate tool.",
    whoFor:
      "Microfinance institutions, savings and loans companies, and growing Susu operators that add credit, agency banking, or multiple branches.",
    outcomes: [
      "One member record across Susu, savings, loans, and withdrawals.",
      "Role-based workspaces for field agents, tellers, coordinators, accountants, and owners.",
      "Immutable SHA-256 audit logs with user, branch, and IP.",
      "End-of-day vault close with a live checklist for unposted batches and open tills."
    ],
    features: [
      {
        title: "Unified member ledger",
        text: "Credits, withdrawals, commissions, and reversals post through the same customer ledger with branch scope."
      },
      {
        title: "Staff & payroll",
        text: "Role payroll defaults, agent commissions, attendance, and payslip previews sit next to collection performance."
      },
      {
        title: "Owner controls",
        text: "Capital injections and drawings, system locks, and SMS alerts on high-risk moves."
      }
    ],
    faqs: [
      {
        q: "Is AABanker only for Susu?",
        a: "No. Susu is a core module, but AABanker also covers teller banking, loans, investments, agency banking, payroll, and vault close."
      }
    ]
  },
  {
    slug: "cooperative-credit-union-software",
    path: "/cooperative-credit-union-software",
    navLabel: "Cooperatives",
    title: "Cooperative & Credit Union Software | AABanker",
    description:
      "Cooperative and credit union software for Ghana: multi-branch members, teller desks, field Susu, loans, investments, and board-level audit trails.",
    h1: "Cooperative and credit union software for Ghanaian branches",
    eyebrow: "Cooperatives & credit unions",
    intro:
      "AABanker is built for cooperatives that run members, counters, and field collectors across several branches and need one system the board can audit.",
    whoFor:
      "Credit unions, cooperatives, and rural banks in Ghana that combine walk-in teller service with field Susu collectors.",
    outcomes: [
      "Branch-scoped tellers and coordinators without mixing another branch’s cash.",
      "Guided till float, slip call-over, and expected vault close.",
      "Loans and investments beside daily savings so members are not split across tools.",
      "Contactable vendor presence: Ghana phone and email on every public page."
    ],
    features: [
      {
        title: "Multi-branch tenancy",
        text: "Each cooperative is a tenant with branches, roles, and optional company branding on its subdomain."
      },
      {
        title: "Teller & vault",
        text: "Allocate float, post on the unified counter, call over slips, settle tills, and save closing vault balances."
      },
      {
        title: "Governance",
        text: "Hash-chained audit logs, owner SMS, and scheduled system locks support board and regulator questions."
      }
    ],
    faqs: [
      {
        q: "Does AABanker support more than one branch?",
        a: "Yes. AABanker is multi-branch: tellers, coordinators, and reports can be limited to a home branch while head office sees the cooperative."
      }
    ]
  },
  {
    slug: "agency-banking-software",
    path: "/agency-banking-software",
    navLabel: "Agency banking",
    title: "Agency Banking Software | AABanker",
    description:
      "Agency banking software for Ghanaian cooperatives: partner-bank deposits and withdrawals, Paystack account lookup, CS approval, and teller cash controls.",
    h1: "Agency banking on the same counter as Susu",
    eyebrow: "Partner-bank agency desk",
    intro:
      "AABanker puts partner-bank agency deposits and withdrawals on the same Unified Teller Counter as Susu, with Paystack account lookup and approval queues.",
    whoFor:
      "Cooperatives and MFIs in Ghana that offer agency banking for a partner commercial bank alongside their own Susu and savings.",
    outcomes: [
      "Look up and auto-fill partner-bank accounts before posting.",
      "CS approval and back-office bank execution instead of informal WhatsApp confirmations.",
      "Agency cash still sits in till float, call-over, and vault close.",
      "One customer-facing desk instead of a separate agency app."
    ],
    features: [
      {
        title: "Paystack bank lookup",
        text: "Verify partner-bank account names at the counter before cash moves."
      },
      {
        title: "Approval queues",
        text: "Customer service and back office execute agency payouts with a recorded status, not a side notebook."
      },
      {
        title: "Shared EOD",
        text: "Agency tickets consume the same till and vault workflow as Susu deposits."
      }
    ],
    faqs: [
      {
        q: "Can we run agency banking without dropping Susu?",
        a: "Yes. Agency banking is a module on the same teller workspace as Susu collections and savings."
      }
    ]
  },
  {
    slug: "loan-management-software",
    path: "/loan-management-software",
    navLabel: "Loans",
    title: "Loan Management Software | AABanker",
    description:
      "Loan management software for Ghanaian cooperatives and MFIs: individual and solidarity group lending, KYC, disbursement, repayment, and portfolio overdue views.",
    h1: "Loan management beside the Susu ledger",
    eyebrow: "Credit & solidarity lending",
    intro:
      "AABanker manages individual and group solidarity loans on the same member you already collect Susu from, so credit officers see savings behaviour and loan status together.",
    whoFor:
      "Cooperatives and microfinance lenders in Ghana that disburse small individual or group loans to members who also save daily.",
    outcomes: [
      "Products, applications, credit assessment, approval, and disbursement in one flow.",
      "Guarantor, income, and KYC capture on the borrower record.",
      "Portfolio health and overdue visibility for officers and coordinators.",
      "Repayments post to the same customer ledger as savings."
    ],
    features: [
      {
        title: "Solidarity groups",
        text: "Group officers and members for group-guaranteed lending common in Ghanaian MFIs."
      },
      {
        title: "Disbursement & recovery",
        text: "Track what was paid out, what is due, and which loans are slipping."
      },
      {
        title: "Shared KYC",
        text: "Upgrade Simplified (Tier 1) members when they need a higher balance or a loan, using Ghana Card workflow already in the system."
      }
    ],
    faqs: [
      {
        q: "Is loan management separate from Susu?",
        a: "It is a separate module, but it uses the same customer, branch, and ledger. Officers do not re-register the member."
      }
    ]
  }
];

export const FAQ_ITEMS: Array<{ q: string; a: string }> = [
  {
    q: "What is AABanker?",
    a: "AABanker is a banking management system for Ghanaian cooperatives, Susu operators, rural banks, and microfinance institutions. It covers field collections, teller counters, agency banking, loans, investments, payroll, end-of-day vault close, and a customer app for balances, statements, and withdrawals."
  },
  {
    q: "Where is AABanker used?",
    a: "AABanker is built for Ghana (GHS, Ghana Card / Tier 1 KYC, field mobilizers, and cooperative branch operations) and can serve similar Susu and MFI workflows elsewhere in Africa."
  },
  {
    q: "Who is AABanker for?",
    a: "Field agents (mobilizers), tellers, coordinators, accountants, credit officers, owners, auditors, and customers in multi-branch savings and credit institutions."
  },
  {
    q: "Does AABanker work for Susu collectors without internet?",
    a: "Yes. The field-agent app queues collections and registrations offline, then syncs with per-item retry when the phone is back online."
  },
  {
    q: "How do we contact AABanker?",
    a: `Email asabeahami6699@gmail.com or call 0545276368 (Ghana). You can also use live chat on aabanker.com.`
  },
  {
    q: "Is customer data isolated per cooperative?",
    a: "Yes. AABanker is multi-tenant. Each cooperative (tenant) has its own members, branches, users, and books. Company subdomains such as yourco.aabanker.com open that tenant’s login."
  },
  {
    q: "How do customers install the AABanker customer app?",
    a: "Open the company page, tap Customer account on the sign-in screen, then tap Install app. Customers can also use Install app in the customer menu. After install, the home-screen icon opens straight to the customer account so they can sign in with phone and PIN."
  }
];

export function pageUrl(path: string): string {
  if (path === "/") return `${SITE_ORIGIN}/`;
  return `${SITE_ORIGIN}${path}`;
}

export function getMarketingPage(slug: string): MarketingSolutionPage | undefined {
  return MARKETING_PAGES.find((p) => p.slug === slug);
}
