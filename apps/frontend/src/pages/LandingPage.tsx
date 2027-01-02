import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BMS_CONTACT_EMAIL } from "../app/chatApi";
import { getAuthSession } from "../app/api";
import { useAuth } from "../auth/AuthContext";
import { getHomePathForRole } from "../auth/roleRedirect";
import { BmsBrandIcon } from "../components/BmsBrandIcon";
import { LiveChatWidget } from "../components/LiveChatWidget";
import { RevealOnScroll } from "../components/RevealOnScroll";
import { ThemeToggle } from "../components/ThemeToggle";
import { faqJsonLd, organizationJsonLd, SeoHead, softwareJsonLd } from "../components/SeoHead";
import { FAQ_ITEMS, MARKETING_PAGES } from "./marketing/siteMeta";

const BMS_CONTACT_PHONE = "0545276368";

const heroBadges = [
  "Unified Teller Counter",
  "Paystack Bank Lookup",
  "Till Float & Call-over",
  "Owner SMS Alerts",
  "SHA-256 Audit Trail",
  "Loans & Investments",
  "Customer App"
];

const highlights = [
  { value: "Unified Counter", label: "Susu, agency banking & Paystack lookup in one desk" },
  { value: "Zero Cash Leak", label: "Till float, slip call-over & vault cash conservation" },
  { value: "SHA-256 Audit", label: "Immutable trail with user, branch & client IP" },
  { value: "Instant SMS", label: "Super-Admin-locked owner alerts on high-risk moves" }
];

const pillars = [
  {
    tag: "Savings",
    title: "Susu, savings & field routes",
    text: "Daily mobilizer collections, automated cycle commissions, savings lock timing, and one member balance across every branch.",
    points: [
      "Route management & mobilizer batch call-overs",
      "Same-day duplicate deposit protection",
      "Rejected registration return-to-agent workflow"
    ]
  },
  {
    tag: "Banking",
    title: "Unified Teller Counter & agency desk",
    text: "Serve Susu, partner-bank agency deposits/withdrawals, and field cash payouts from one streamlined counter workspace.",
    points: [
      "Paystack partner-bank account lookup & auto-fill",
      "One-click link & use new partner bank accounts",
      "CS approval queues & back-office bank execution"
    ],
    highlight: true
  },
  {
    tag: "End-of-day",
    title: "Till float, call-over & vault close",
    text: "Separate deposit float capacity and physical drawer cash, guided slip-by-slip verification, and disciplined branch vault closing.",
    points: [
      "Day capital = float + initial cash + top-ups",
      "Slip & voucher call-over with progress ring",
      "Auto-flagged drawer overages & shortages"
    ]
  },
  {
    tag: "Security",
    title: "Owner alerts, locks & audit trail",
    text: "Built-in executive protection with instant owner SMS alerts, hash-chained audit records, scheduled system locks, and field audits.",
    points: [
      "Super-Admin-locked owner security alert phone",
      "SHA-256 logs with user, branch & full IP",
      "Weekly/monthly coordinator–mobilizer audits"
    ]
  },
  {
    tag: "Credit",
    title: "Loans & solidarity lending",
    text: "Individual and group solidarity lending with products, credit assessment, approvals, disbursements, and repayment tracking.",
    points: [
      "Solidarity groups, officers & members",
      "Guarantor, income & KYC capture",
      "Portfolio health & overdue visibility"
    ]
  },
  {
    tag: "Wealth & Ops",
    title: "Investments, income & staff hub",
    text: "Fixed deposits, T-bills, bonds, commission-to-capital transfers, HR payroll, role-filtered manual, and Universal Operations.",
    points: [
      "Investment portfolio, maturities & PDF CIF",
      "Commission income to branch capital transfers",
      "Attendance, leave, loans, docs & incidents"
    ]
  }
];

const tellerWorkflowSteps = [
  {
    step: "1",
    title: "Allocate float + physical cash",
    text: "Supervisors push or approve separate deposit float capacity and physical drawer notes in Till Float with live day-capital totals."
  },
  {
    step: "2",
    title: "Post on the Unified Teller Counter",
    text: "Process Susu, Agency Banking, and field payouts from one counter—with instant Paystack bank account verification and duplicate guards."
  },
  {
    step: "3",
    title: "Call-over, settle & lock the vault",
    text: "Verify every deposit slip and withdrawal voucher in Teller Call-over, reconcile physical cash, settle tills, and close the branch vault."
  }
];

const securityControls = [
  {
    badge: "Executive SMS",
    title: "Instant Owner Security Alerts",
    text: "A Super-Admin-locked alert phone receives immediate SMS on owner drawings, capital voids, EOD vault totals, and commission transfers—bypassing branch mute settings."
  },
  {
    badge: "Tamper-proof",
    title: "Immutable SHA-256 Audit Trail",
    text: "High-risk edits capture before/after snapshots alongside actor name & email, resolved branch, and normalized client IP address—with a one-click High-risk security filter."
  },
  {
    badge: "Access control",
    title: "System Locks & Schedules",
    text: "Lock tenant or branch operations immediately or automatically on daily operating-hours schedules to prevent unauthorized after-hours posting."
  },
  {
    badge: "Field oversight",
    title: "Weekly & Monthly Mobilizer Audits",
    text: "Configurable coordinator audit cadences prompt periodic physical passbook spot-checks per field agent and automatically escalate discrepancies."
  },
  {
    badge: "Capital control",
    title: "Commission-to-Capital Transfers",
    text: "Every commission and fee links back to the customer and account, with audited transfers and reversals directly into Branch Capital."
  },
  {
    badge: "Resilience",
    title: "Data Migration & Nightly Backups",
    text: "Go live cleanly with a 4-step audited opening-balance migration wizard, backed by encrypted nightly PostgreSQL backups and executive snapshots."
  }
];

const bankingDesks = [
  {
    code: "TC",
    title: "Unified teller counter",
    text: "Handle Susu collections, partner-bank agency banking with Paystack lookup, field cash payouts, and slip call-over in one workspace."
  },
  {
    code: "CS",
    title: "Customer service",
    text: "Approve withdrawals, open accounts, review rejected mobilizer registrations, and serve members with clear counter queues."
  },
  {
    code: "BO",
    title: "Back office",
    text: "Execute partner-bank transactions, balance company accounts across branches, and fulfill ecash and liquidity requests."
  },
  {
    code: "AC",
    title: "Accountant",
    text: "Monitor vault and bank cash, trial balance, branch capital, commission income, loan portfolios, and branch financial summaries."
  },
  {
    code: "AU",
    title: "Auditor",
    text: "Inspect immutable SHA-256 audit logs, high-risk security events, drawer variances, reversed transactions, and mobilizer field audits."
  },
  {
    code: "HR",
    title: "Human resources",
    text: "Manage staff profiles, branch assignments, attendance, leave, appointments, payroll, custom job titles, and training."
  }
];

const universalOps = [
  { code: "AT", title: "Attendance", text: "Clock in and out, breaks, history, and monthly attendance reports." },
  { code: "LV", title: "Leave management", text: "Annual, sick, maternity, and custom leave types with structured approvals." },
  { code: "SL", title: "Staff loans", text: "Apply, track repayments, and review schedules from your staff portal." },
  { code: "AN", title: "Announcements", text: "Company updates, operational circulars, holidays, and policy notices." },
  { code: "SM", title: "Role-filtered Site Manual", text: "Built-in SOPs and desk guides automatically tailored to each user's role." },
  { code: "IR", title: "Incident reporting", text: "Log cash variances, fraud signals, customer complaints, and operational errors." }
];

const features = [
  {
    code: "MT",
    title: "Multi-tenant isolation",
    text: "Each cooperative runs in its own isolated workspace with branches, subscribed modules, and super-admin controls.",
    tag: null
  },
  {
    code: "CL",
    title: "Single customer ledger",
    text: "Members maintain one unified balance across branches—deposit or withdraw anywhere without splitting accounts.",
    tag: null
  },
  {
    code: "PS",
    title: "Paystack bank verification",
    text: "Instant partner-bank account name resolution, depositor auto-fill, and one-click account saving at the teller counter.",
    tag: "New"
  },
  {
    code: "TF",
    title: "Modern Till Float & Call-over",
    text: "Separate float capacity & physical cash, live drawer cash equations, checklist progress rings, and one-click settlement.",
    tag: "New"
  },
  {
    code: "OS",
    title: "Owner Security SMS Alerts",
    text: "Instant executive SMS notifications for drawings, capital voids, vault closings, and commission transfers.",
    tag: "Security"
  },
  {
    code: "SL",
    title: "System locks & schedules",
    text: "Enforce operating hours automatically or pause workspace activity instantly during audits and incidents.",
    tag: "Security"
  },
  {
    code: "FA",
    title: "Mobilizer field audits",
    text: "Weekly or monthly coordinator audit prompts with automatic discrepancy notifications and full audit logging.",
    tag: "New"
  },
  {
    code: "CC",
    title: "Commission-to-capital engine",
    text: "Customer-attributed fee ledger with audited transfers and reversals from institutional income to branch capital.",
    tag: "Finance"
  },
  {
    code: "DM",
    title: "4-step Data Migration wizard",
    text: "Import legacy customers, accounts, and verified opening balances cleanly with a full audit trail.",
    tag: "New"
  },
  {
    code: "LN",
    title: "Loans & solidarity lending",
    text: "Individual and group credit products, guarantor assessment, approvals, disbursement, and repayment schedules.",
    tag: "Credit"
  },
  {
    code: "IV",
    title: "Investment management",
    text: "Fixed deposits, treasury bills, bonds, and shares with multi-tier rates, maturities, and PDF customer CIF exports.",
    tag: "Wealth"
  },
  {
    code: "BK",
    title: "Encrypted nightly backups",
    text: "Automated encrypted PostgreSQL backups and real-time background sync keep every branch resilient.",
    tag: "Reliability"
  },
  {
    code: "CA",
    title: "Customer app",
    text: "Members sign in with phone and PIN, check Susu, Savings, and Meba Daakye, read statements and passbooks, request withdrawals, and install the app on their phone.",
    tag: "New"
  }
];

const investmentSpotlight = [
  {
    step: "1",
    title: "Configure investment products",
    text: "Set up fixed deposits, T-bills, bonds, or shares with tenure tiers, rates, and branch availability."
  },
  {
    step: "2",
    title: "Capture applications in the field",
    text: "Staff complete wizard-style forms with customer photos, KYC, beneficiaries, and investment terms."
  },
  {
    step: "3",
    title: "Track portfolio & maturities",
    text: "Monitor active positions, process redemptions, run maturity reports, and export customer records as PDF."
  }
];

const loanSpotlight = [
  {
    step: "1",
    title: "Register solidarity groups",
    text: "Create groups at a branch, assign officers, and onboard existing customers as group members."
  },
  {
    step: "2",
    title: "Apply with full assessment",
    text: "Staff capture guarantor, income, loan purpose, and identity photos before submitting for review."
  },
  {
    step: "3",
    title: "Approve, disburse, repay",
    text: "Structured workflow from approval through disbursement with installment tracking and overdue alerts."
  }
];

const roles = [
  {
    title: "Owner & company admin",
    text: "Receives instant security SMS alerts, configures branches, schedules system locks, manages commission transfers, and supervises financial snapshots."
  },
  {
    title: "Teller & customer service",
    text: "Operates the Unified Teller Counter with Paystack verification, runs slip-by-slip Teller Call-over, and reconciles drawer cash daily."
  },
  {
    title: "Coordinator & field mobilizer",
    text: "Works assigned routes, posts Susu batches, fixes returned registrations, and completes weekly or monthly field audits."
  },
  {
    title: "Back office & accountant",
    text: "Executes partner-bank settlements, monitors vault and bank liquidity, reviews trial balance, and approves branch capital allocations."
  },
  {
    title: "Internal auditor",
    text: "Verifies the SHA-256 immutable audit trail with user, branch, and IP details, investigates drawer variances, and tracks high-risk flags."
  },
  {
    title: "HR & every staff member",
    text: "HR manages staff and payroll; every employee uses Universal Operations and the role-filtered Site Manual daily."
  },
  {
    title: "Customers",
    text: "Sign in with phone and PIN, check Susu, Savings, and Meba Daakye, read statements and passbooks, request withdrawals, and install the customer app on the phone."
  }
];

const steps = [
  {
    n: "01",
    title: "Onboard & lock security settings",
    text: "Register your cooperative with subscribed modules, branch structure, and a Super-Admin-locked Owner Security Alert phone."
  },
  {
    n: "02",
    title: "Migrate legacy data cleanly",
    text: "Use the 4-step audited Data Migration wizard to bring over customers, routes, and verified opening balances without downtime."
  },
  {
    n: "03",
    title: "Run field, counter & banking desks",
    text: "Mobilizers collect on routes; tellers operate the Unified Counter with Paystack lookup; credit and investment desks serve members."
  },
  {
    n: "04",
    title: "Call-over, vault close & audit",
    text: "Complete Teller Call-over, settle tills, close branch vaults with instant Owner SMS confirmation, and review SHA-256 audit trails."
  }
];

export function LandingPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const session = getAuthSession();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMobileMenuOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  function handlePrimaryCta() {
    setMobileMenuOpen(false);
    if (session?.accessToken && user) {
      navigate(getHomePathForRole(user.role, user.subscribedModules));
      return;
    }
    navigate("/login");
  }

  return (
    <div className="landing">
      <SeoHead
        jsonLd={[organizationJsonLd(), softwareJsonLd(), faqJsonLd(FAQ_ITEMS.slice(0, 4))]}
      />
      <header
        className={`landing-nav landing-animate-in landing-animate-in--nav${
          mobileMenuOpen ? " is-menu-open" : ""
        }`}
      >
        <Link to="/" className="landing-nav-brand" onClick={() => setMobileMenuOpen(false)}>
          <BmsBrandIcon />
          <span>
            <strong>AABanker</strong>
            <small>Susu &amp; cooperative banking software</small>
          </span>
        </Link>

        <nav className="landing-nav-links" aria-label="Primary">
          <a href="#platform" onClick={() => setMobileMenuOpen(false)}>Platform</a>
          <a href="#customer-app" onClick={() => setMobileMenuOpen(false)}>Customer app</a>
          <a href="#teller" onClick={() => setMobileMenuOpen(false)}>Teller &amp; EOD</a>
          <a href="#security" onClick={() => setMobileMenuOpen(false)}>Security</a>
          <a href="#loans" onClick={() => setMobileMenuOpen(false)}>Loans</a>
          <a href="#investments" onClick={() => setMobileMenuOpen(false)}>Investments</a>
          <Link to="/susu-management-software-ghana" onClick={() => setMobileMenuOpen(false)}>
            Susu software
          </Link>
          <Link to="/faq" onClick={() => setMobileMenuOpen(false)}>
            FAQ
          </Link>
          <a href="#contact" onClick={() => setMobileMenuOpen(false)}>Contact</a>
        </nav>

        <div className="landing-nav-actions">
          <ThemeToggle />
          {session?.accessToken && user ? (
            <button type="button" className="button" onClick={handlePrimaryCta}>
              Go to dashboard
            </button>
          ) : (
            <>
              <Link to="/login" className="landing-link-btn">
                Sign in
              </Link>
              <button
                type="button"
                className="button landing-nav-cta-desktop"
                onClick={handlePrimaryCta}
              >
                Get started
              </button>
            </>
          )}
          <button
            type="button"
            className="landing-mobile-menu-btn"
            aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((open) => !open)}
          >
            {mobileMenuOpen ? (
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M6 6l12 12M18 6L6 18"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M4 7h16M4 12h16M4 17h16"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </button>
        </div>

        {mobileMenuOpen ? (
          <nav className="landing-mobile-drawer" aria-label="Mobile navigation">
            <a href="#platform" onClick={() => setMobileMenuOpen(false)}>Platform</a>
            <a href="#customer-app" onClick={() => setMobileMenuOpen(false)}>Customer app</a>
            <a href="#teller" onClick={() => setMobileMenuOpen(false)}>Teller &amp; EOD</a>
            <a href="#security" onClick={() => setMobileMenuOpen(false)}>Security</a>
            <a href="#loans" onClick={() => setMobileMenuOpen(false)}>Loans</a>
            <a href="#investments" onClick={() => setMobileMenuOpen(false)}>Investments</a>
            <Link to="/susu-management-software-ghana" onClick={() => setMobileMenuOpen(false)}>
              Susu software
            </Link>
            <Link to="/microfinance-management-software" onClick={() => setMobileMenuOpen(false)}>
              Microfinance
            </Link>
            <Link to="/faq" onClick={() => setMobileMenuOpen(false)}>
              FAQ
            </Link>
            <a href="#contact" onClick={() => setMobileMenuOpen(false)}>Contact</a>
            <div className="landing-mobile-drawer__actions">
              {session?.accessToken && user ? (
                <button type="button" className="button" onClick={handlePrimaryCta}>
                  Go to dashboard
                </button>
              ) : (
                <>
                  <Link
                    to="/login"
                    className="button secondary"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Sign in
                  </Link>
                  <button type="button" className="button" onClick={handlePrimaryCta}>
                    Get started
                  </button>
                </>
              )}
            </div>
          </nav>
        ) : null}
      </header>

      {/* Hero Section */}
      <section className="landing-hero">
        <div className="landing-hero-copy">
          <p className="landing-eyebrow landing-animate-in landing-animate-in--1">
            Ghana Susu, cooperative &amp; microfinance software
          </p>
          <h1 className="landing-animate-in landing-animate-in--2">
            Run every counter, vault, and{" "}
            <span className="landing-gradient-text">branch desk with total control</span>
          </h1>
          <p className="landing-lead landing-animate-in landing-animate-in--3">
            AABanker unifies daily Susu collections for Ghanaian cooperatives and MFIs, a single
            Teller Counter with Paystack partner-bank verification, disciplined Till Float and slip
            call-over, loans and investments, Universal Operations for staff, a customer app for
            balances, statements, and withdrawals, and owner-grade security—with instant SMS alerts
            and an immutable SHA-256 audit trail.
          </p>
          <ul
            className="landing-hero-badges landing-animate-in landing-animate-in--4"
            aria-label="Key capabilities"
          >
            {heroBadges.map((badge) => (
              <li key={badge}>{badge}</li>
            ))}
          </ul>
          <div className="landing-hero-cta landing-animate-in landing-animate-in--5">
            <button
              type="button"
              className="button landing-cta-primary"
              onClick={handlePrimaryCta}
            >
              {session?.accessToken && user ? "Open your dashboard" : "Sign in to your workspace"}
            </button>
            <a href="#customer-app" className="button secondary landing-cta-secondary">
              See the customer app
            </a>
          </div>
          <p className="landing-hero-note muted landing-animate-in landing-animate-in--6">
            Migrating from spreadsheets or a legacy system? Use our audited 4-step Data Migration
            wizard to launch fast with verified opening balances.
          </p>
        </div>
            
        {/* Editorial Banking Photography + Live Telemetry */}
        <div className="landing-hero-panel landing-animate-in--panel">
          <figure className="landing-hero-photo-card landing-animate-in landing-animate-in--6">
            <img
              src="/images/landing/hero-banking.jpg"
              alt="Banking advisors reviewing cooperative branch performance and financial reports together"
              className="landing-hero-photo"
              {...{ fetchpriority: "high" }}
            />
            <div className="landing-hero-photo-scrim" aria-hidden />
            <div className="landing-hero-photo-top">
              <span className="landing-hero-live-pill">
                <span className="landing-hero-live-dot" aria-hidden />
                Vault Balanced · 100% Call-over Verified
              </span>
            </div>
            <figcaption className="landing-hero-photo-caption">
              <div>
                <p className="landing-hero-photo-kicker">Unified Teller Counter &amp; EOD</p>
                <p className="landing-hero-photo-title">
                  Till float, slip call-over &amp; instant owner oversight
                </p>
              </div>
              <div className="landing-hero-photo-pills">
                <span>SHA-256 Audit</span>
                <span>Paystack Verified</span>
              </div>
            </figcaption>
          </figure>

          <div className="landing-mock-card landing-mock-card--small landing-mock-card--accent landing-animate-in landing-animate-in--7">
            <p className="landing-mock-label">Owner Security SMS</p>
            <p className="landing-mock-value">Instant Alert</p>
            <p className="landing-mock-meta">Drawings · Voids · EOD vault · Transfers</p>
          </div>

          <div className="landing-mock-card landing-mock-card--small landing-animate-in landing-animate-in--8">
            <p className="landing-mock-label">Paystack &amp; Field Oversight</p>
            <p className="landing-mock-value">Zero Drift</p>
            <p className="landing-mock-meta">Bank lookup · Solidarity credit · Weekly audits</p>
          </div>
        </div>
      </section>

      {/* Proof Highlights Strip */}
      <section className="landing-stats" id="highlights">
        {highlights.map((item, index) => (
          <RevealOnScroll key={item.label} as="article" className="landing-stat" delay={index * 80}>
            <p className="landing-stat-value">{item.value}</p>
            <p className="landing-stat-label">{item.label}</p>
          </RevealOnScroll>
        ))}
      </section>

      {/* 6-Pillar Platform Overview */}
      <section className="landing-section landing-section--alt" id="platform">
        <RevealOnScroll className="landing-section-head landing-section-head--center">
          <p className="landing-eyebrow">One unified banking suite</p>
          <h2>Susu, agency banking, EOD cash control, security, credit &amp; wealth together</h2>
          <p className="muted landing-section-sub">
            Start with daily Susu collections and expand seamlessly into Paystack-verified agency
            banking, till float &amp; call-over, owner SMS controls, solidarity loans, investments,
            and Universal Operations.
          </p>
        </RevealOnScroll>
        <div className="landing-pillar-grid landing-pillar-grid--six">
          {pillars.map((pillar, index) => (
            <RevealOnScroll
              key={pillar.title}
              as="article"
              className={`landing-pillar-card${
                pillar.highlight ? " landing-pillar-card--highlight" : ""
              }`}
              delay={index * 80}
            >
              <span className="landing-pillar-tag">{pillar.tag}</span>
              <h3>{pillar.title}</h3>
              <p>{pillar.text}</p>
              <ul>
                {pillar.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            </RevealOnScroll>
          ))}
        </div>
      </section>

      {/* NEW Spotlight: Unified Teller Counter & EOD Cash Control */}
      <section className="landing-section landing-teller-spotlight" id="teller">
        <div className="landing-loans-spotlight__inner">
          <RevealOnScroll className="landing-loans-spotlight__copy">
            <p className="landing-eyebrow">Unified Teller Counter &amp; End-of-Day</p>
            <h2>From morning float push to balanced vault close—zero spreadsheets</h2>
            <p className="muted">
              Tellers work from one modern counter for Susu, partner-bank agency banking, and field
              payouts. Supervisors issue separate deposit float capacity and physical drawer cash,
              and close the day through guided slip-by-slip Teller Call-over.
            </p>
            <ul className="landing-loans-checklist">
              <li>Instant Paystack partner-bank account name verification &amp; depositor auto-fill</li>
              <li>Separate float capacity and physical drawer cash (Day capital = float + cash)</li>
              <li>Slip &amp; voucher Teller Call-over with live progress ring &amp; cash equation</li>
              <li>Same-day duplicate deposit guard &amp; automatic drawer variance case flagging</li>
            </ul>
            <button
              type="button"
              className="button landing-cta-primary"
              onClick={handlePrimaryCta}
            >
              {session?.accessToken && user ? "Open Teller workspace" : "See it in your workspace"}
            </button>
          </RevealOnScroll>
          <div className="landing-loans-flow">
            <RevealOnScroll as="figure" className="landing-spotlight-media">
              <img
                src="/images/landing/teller-desk.jpg"
                alt="Branch operations specialist reviewing daily ledger charts and teller reconciliation"
                className="landing-spotlight-media__img landing-spotlight-media__img--top"
                loading="lazy"
              />
              <figcaption className="landing-spotlight-media__cap">
                <span className="landing-spotlight-media__badge">Branch Desk &amp; EOD</span>
                <span>Supervised till float, Paystack lookup &amp; daily drawer close</span>
              </figcaption>
            </RevealOnScroll>
            {tellerWorkflowSteps.map((item, index) => (
              <RevealOnScroll
                key={item.title}
                as="article"
                className="landing-loans-flow__step"
                delay={index * 90}
              >
                <span className="landing-loans-flow__num">{item.step}</span>
                <div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              </RevealOnScroll>
            ))}
          </div>
        </div>
      </section>

      <section className="landing-section" id="customer-app">
        <div className="landing-split-header">
          <RevealOnScroll className="landing-section-head">
            <p className="landing-eyebrow">Customer app</p>
            <h2>Members check balances, statements, and withdrawals from their phone</h2>
            <p className="muted landing-section-sub">
              Each company can turn on a customer account page. Customers open the company login,
              tap Customer account, then sign in with their phone number and one PIN for Susu,
              Savings, and Meba Daakye.
            </p>
          </RevealOnScroll>
        </div>
        <div className="landing-feature-grid">
          {[
            {
              title: "Phone and PIN sign-in",
              text: "First visit uses an SMS code. After that, the customer signs in with phone and PIN. Balances stay hidden until the PIN is entered."
            },
            {
              title: "Accounts, statement, and passbook",
              text: "Swipe Susu, Savings, and Meba Daakye cards, filter the statement by date, and open every passbook page."
            },
            {
              title: "Withdrawals and alerts",
              text: "Request cash pickup or MoMo, follow the request status, and read office alerts, including a call-office note if money is late."
            },
            {
              title: "Install on the phone",
              text: "From the company login, tap Customer account, then Install app. The installed app opens straight to the customer page on the next visit."
            }
          ].map((item, index) => (
            <RevealOnScroll
              key={item.title}
              as="article"
              className="landing-feature-card"
              delay={index * 50}
            >
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </RevealOnScroll>
          ))}
        </div>
        <RevealOnScroll className="landing-customer-install">
          <div>
            <h3>How customers install the app</h3>
            <ol>
              <li>Open the company page, for example company.aabanker.com.</li>
              <li>On the staff sign-in screen, tap Customer account.</li>
              <li>Tap Install app, or use the Install app item in the customer menu.</li>
              <li>Open the home-screen icon next time to go straight to the customer account.</li>
            </ol>
          </div>
          <a href="#contact" className="button landing-cta-primary">
            Ask us to turn on the customer app
          </a>
        </RevealOnScroll>
      </section>

      {/* NEW Spotlight: Owner Security, Governance & Audit Controls */}
      <section className="landing-section landing-section--alt" id="security">
        <RevealOnScroll className="landing-section-head landing-section-head--center">
          <p className="landing-eyebrow">Security, governance &amp; fraud prevention</p>
          <h2>Owner-grade protection built directly into every transaction</h2>
          <p className="muted landing-section-sub">
            Protect cooperative liquidity against unauthorized edits, silent vault variances, and
            after-hours posting with hardware-free executive controls that staff cannot bypass.
          </p>
        </RevealOnScroll>
        <div className="landing-security-grid">
          {securityControls.map((item, index) => (
            <RevealOnScroll
              key={item.title}
              as="article"
              className="landing-security-card"
              delay={index * 60}
            >
              <span className="landing-security-badge">{item.badge}</span>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </RevealOnScroll>
          ))}
        </div>
      </section>

      {/* Agency Banking Desks */}
      <section className="landing-section" id="banking">
        <div className="landing-split-header">
          <RevealOnScroll className="landing-section-head">
            <p className="landing-eyebrow">Role-based workspaces</p>
            <h2>Purpose-built desks for every department</h2>
            <p className="muted landing-section-sub">
              Clean, collapsible navigation keeps each role focused—from unified counter posting and
              CS approvals to accountant trial balances, SHA-256 auditor queues, and HR payroll.
            </p>
          </RevealOnScroll>
          <RevealOnScroll as="figure" className="landing-spotlight-media landing-split-header__media" delay={80}>
            <img
              src="/images/landing/advisory-meeting.jpg"
              alt="Financial advisor consulting with a cooperative member across an office desk"
              className="landing-spotlight-media__img landing-spotlight-media__img--mid"
              loading="lazy"
            />
            <figcaption className="landing-spotlight-media__cap">
              <span className="landing-spotlight-media__badge">Front &amp; Back Office</span>
              <span>Coordinated customer service, approvals &amp; branch accounting</span>
            </figcaption>
          </RevealOnScroll>
        </div>
        <div className="landing-feature-grid">
          {bankingDesks.map((desk, index) => (
            <RevealOnScroll
              key={desk.title}
              as="article"
              className="landing-feature-card"
              delay={index * 50}
            >
              <div className="landing-feature-card__head">
                <span className="landing-code-badge" aria-hidden>
                  {desk.code}
                </span>
              </div>
              <h3>{desk.title}</h3>
              <p>{desk.text}</p>
            </RevealOnScroll>
          ))}
        </div>
      </section>

      {/* Universal Operations & Role-Filtered Site Manual */}
      <section className="landing-section landing-section--alt" id="universal-ops">
        <RevealOnScroll className="landing-section-head landing-section-head--center">
          <p className="landing-eyebrow">Universal Operations &amp; Staff Enablement</p>
          <h2>Every employee gets their own operations hub and role-tailored manual</h2>
          <p className="muted landing-section-sub">
            Tellers, field mobilizers, coordinators, CS, and back-office staff all access
            attendance, leave, announcements, incident reporting, and an interactive Site Manual
            filtered strictly to their job duties.
          </p>
        </RevealOnScroll>
        <div className="landing-feature-grid">
          {universalOps.map((item, index) => (
            <RevealOnScroll
              key={item.title}
              as="article"
              className="landing-feature-card"
              delay={index * 50}
            >
              <div className="landing-feature-card__head">
                <span className="landing-code-badge landing-code-badge--teal" aria-hidden>
                  {item.code}
                </span>
                <span className="landing-feature-tag">Staff</span>
              </div>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </RevealOnScroll>
          ))}
        </div>
      </section>

      {/* Loans Spotlight */}
      <section className="landing-section landing-loans-spotlight" id="loans">
        <div className="landing-loans-spotlight__inner">
          <RevealOnScroll className="landing-loans-spotlight__copy">
            <p className="landing-eyebrow">Loans department</p>
            <h2>Group solidarity lending built for real cooperatives</h2>
            <p className="muted">
              Register loan groups with officers and members, run credit assessment with guarantor
              and income details, and move applications through approval, disbursement, and
              repayment—with printable forms for field teams.
            </p>
            <ul className="landing-loans-checklist">
              <li>Individual and group solidarity products</li>
              <li>Weekly or monthly repayment schedules</li>
              <li>Permission-based access for coordinators and credit staff</li>
              <li>Portfolio overview with overdue installment visibility</li>
            </ul>
            <button
              type="button"
              className="button landing-cta-primary"
              onClick={() => {
                if (session?.accessToken && user) {
                  handlePrimaryCta();
                  return;
                }
                document.getElementById("contact")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              {session?.accessToken && user ? "Open your workspace" : "Talk to us about loans"}
            </button>
          </RevealOnScroll>
          <div className="landing-loans-flow">
            <RevealOnScroll as="figure" className="landing-spotlight-media">
              <img
                src="/images/landing/loans-group.jpg"
                alt="Credit officer reviewing solidarity group loan applications with cooperative members"
                className="landing-spotlight-media__img landing-spotlight-media__img--top"
                loading="lazy"
              />
              <figcaption className="landing-spotlight-media__cap">
                <span className="landing-spotlight-media__badge">Solidarity Credit</span>
                <span>Group onboarding, guarantor review &amp; repayment schedules</span>
              </figcaption>
            </RevealOnScroll>
            {loanSpotlight.map((item, index) => (
              <RevealOnScroll
                key={item.title}
                as="article"
                className="landing-loans-flow__step"
                delay={index * 90}
              >
                <span className="landing-loans-flow__num">{item.step}</span>
                <div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              </RevealOnScroll>
            ))}
          </div>
        </div>
      </section>

      {/* Investments Spotlight */}
      <section className="landing-section landing-investments-spotlight" id="investments">
        <div className="landing-loans-spotlight__inner landing-investments-spotlight__inner">
          <RevealOnScroll className="landing-loans-spotlight__copy">
            <p className="landing-eyebrow">Investment management</p>
            <h2>Fixed deposits, treasury bills, bonds, and shares in one portfolio</h2>
            <p className="muted">
              Configure investment products with multi-tier rates, onboard customers through
              customizable application forms with photos and KYC, and supervise the full
              lifecycle—from approval through maturity, redemption, and auto-renewal.
            </p>
            <ul className="landing-loans-checklist">
              <li>Product catalog with tenure and rate tiers</li>
              <li>Wizard-style applications with customer CIF layout</li>
              <li>Portfolio filters, audit trail, and maturity reports</li>
              <li>Direct PDF export with portrait and ID photos</li>
            </ul>
            <button
              type="button"
              className="button landing-cta-primary"
              onClick={() => {
                if (session?.accessToken && user) {
                  handlePrimaryCta();
                  return;
                }
                document.getElementById("contact")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              {session?.accessToken && user
                ? "Open your workspace"
                : "Talk to us about investments"}
            </button>
          </RevealOnScroll>
          <div className="landing-loans-flow">
            <RevealOnScroll as="figure" className="landing-spotlight-media">
              <img
                src="/images/landing/investments-growth.png"
                alt="Growing stacks of coins and a savings jar with green shoots representing compounding investments"
                className="landing-spotlight-media__img landing-spotlight-media__img--center"
                loading="lazy"
              />
              <figcaption className="landing-spotlight-media__cap">
                <span className="landing-spotlight-media__badge">Compounding Wealth</span>
                <span>Fixed deposits, T-bills, maturity tracking &amp; printable CIFs</span>
              </figcaption>
            </RevealOnScroll>
            {investmentSpotlight.map((item, index) => (
              <RevealOnScroll
                key={item.title}
                as="article"
                className="landing-loans-flow__step"
                delay={index * 90}
              >
                <span className="landing-loans-flow__num">{item.step}</span>
                <div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              </RevealOnScroll>
            ))}
          </div>
        </div>
      </section>

      {/* Complete Capabilities Grid */}
      <section className="landing-section" id="features">
        <RevealOnScroll className="landing-section-head">
          <p className="landing-eyebrow">Platform capabilities</p>
          <h2>Everything modern cooperatives &amp; MFIs need in one system</h2>
          <p className="muted landing-section-sub">
            Engineered for multi-branch scale, real-time sync, strict cash conservation, and smooth
            migration from legacy tools—on both desktop and mobile.
          </p>
        </RevealOnScroll>
        <div className="landing-feature-grid">
          {features.map((feature, index) => (
            <RevealOnScroll
              key={feature.title}
              as="article"
              className="landing-feature-card"
              delay={index * 45}
            >
              <div className="landing-feature-card__head">
                <span className="landing-code-badge" aria-hidden>
                  {feature.code}
                </span>
                {feature.tag ? <span className="landing-feature-tag">{feature.tag}</span> : null}
              </div>
              <h3>{feature.title}</h3>
              <p>{feature.text}</p>
            </RevealOnScroll>
          ))}
        </div>
      </section>

      {/* How It Works */}
      <section className="landing-section landing-section--alt" id="how-it-works">
        <RevealOnScroll className="landing-section-head">
          <p className="landing-eyebrow">How it works</p>
          <h2>From legacy migration to daily collections, call-over &amp; executive alerts</h2>
        </RevealOnScroll>
        <ol className="landing-steps">
          {steps.map((step, index) => (
            <RevealOnScroll key={step.n} as="li" className="landing-step" delay={index * 90}>
              <span className="landing-step-num">{step.n}</span>
              <div>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </div>
            </RevealOnScroll>
          ))}
        </ol>
      </section>

      {/* Roles */}
      <section className="landing-section" id="roles">
        <RevealOnScroll className="landing-section-head">
          <p className="landing-eyebrow">Who uses aabanker</p>
          <h2>Built for every layer of your organization</h2>
          <p className="muted landing-section-sub">
            Granular role permissions and tailored documentation put the right workspace in front of
            every team member—from field mobilizers to owners and auditors—and customers get their
            own phone app for balances, statements, and withdrawals.
          </p>
        </RevealOnScroll>
        <div className="landing-roles-grid">
          {roles.map((item, index) => (
            <RevealOnScroll key={item.title} as="article" className="landing-role-card" delay={index * 70}>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </RevealOnScroll>
          ))}
        </div>
      </section>

      {/* Contact */}
      <section className="landing-section" id="contact">
        <RevealOnScroll className="landing-section-head">
          <p className="landing-eyebrow">Contact</p>
          <h2>Ready to modernize your cooperative?</h2>
          <p className="muted landing-section-sub">
            Tell us about your branches, Susu volume, agency banking partners, and migration
            timeline. Use live chat (bottom right) or email—our team will get you live quickly.
          </p>
        </RevealOnScroll>
        <RevealOnScroll className="landing-contact-card card" delay={100}>
          <p>
            <strong>Email:</strong>{" "}
            <a href={`mailto:${BMS_CONTACT_EMAIL}`}>{BMS_CONTACT_EMAIL}</a>
            {" · "}
            <strong>Phone:</strong>{" "}
            <a href={`tel:${BMS_CONTACT_PHONE}`}>{BMS_CONTACT_PHONE}</a>
          </p>
          <p className="muted">
            aabanker — Banking Management System for cooperatives and MFIs. Unified Teller Counter,
            Paystack verification, Till Float &amp; Call-over, Owner Security SMS alerts, SHA-256
            audit trails, Loans, Investments, Universal Operations, and the customer app in one
            workspace.
          </p>
        </RevealOnScroll>
      </section>

      {/* Final CTA Band */}
      <RevealOnScroll as="section" className="landing-section landing-cta-band">
        <div className="landing-cta-band__copy">
          <p className="landing-eyebrow">Grow with discipline</p>
          <h2>Start with savings. Scale with bank-grade cash controls.</h2>
          <p className="muted">
            Sign in with credentials from your administrator, or contact us to onboard and migrate
            your cooperative onto AABanker.
          </p>
          <div className="landing-cta-band__actions">
            <Link to="/login" className="button landing-cta-primary">
              {session?.accessToken && user ? "Open dashboard" : "Sign in"}
            </Link>
            <a href="#contact" className="button secondary">
              Talk to our team
            </a>
          </div>
        </div>
        <figure className="landing-cta-band__media">
          <img
            src="/images/landing/savings-scale.png"
            alt="Hand adding coins to growing stacks with a flourishing tree symbolizing steady savings growth"
            className="landing-cta-band__img"
            loading="lazy"
          />
        </figure>
      </RevealOnScroll>

      <footer className="landing-footer">
        <p>
          <strong>AABanker</strong> — Susu, cooperative, microfinance, agency banking, and loan
          software for Ghana.
        </p>
        <nav className="landing-footer-links" aria-label="Solutions">
          {MARKETING_PAGES.map((page) => (
            <Link key={page.path} to={page.path}>
              {page.navLabel}
            </Link>
          ))}
          <Link to="/faq">FAQ</Link>
        </nav>
        <p className="muted">
          Contact us: <a href={`mailto:${BMS_CONTACT_EMAIL}`}>{BMS_CONTACT_EMAIL}</a> ·{" "}
          <a href={`tel:${BMS_CONTACT_PHONE}`}>{BMS_CONTACT_PHONE}</a>
        </p>
        <p className="muted">
          Multi-tenant · Unified Teller Counter · Paystack Verification · Owner SMS Alerts ·
          SHA-256 Audit Trail · Loans &amp; Investments · Customer App · Live Sync
        </p>
      </footer>

      <LiveChatWidget />
    </div>
  );
}
