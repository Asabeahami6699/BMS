import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { BMS_CONTACT_EMAIL } from "../../app/chatApi";
import { getAuthSession } from "../../app/api";
import { useAuth } from "../../auth/AuthContext";
import { getHomePathForRole } from "../../auth/roleRedirect";
import { BmsBrandIcon } from "../../components/BmsBrandIcon";
import { LiveChatWidget } from "../../components/LiveChatWidget";
import { ThemeToggle } from "../../components/ThemeToggle";
import { MARKETING_PAGES, SITE_PHONE, SITE_PHONE_TEL } from "./siteMeta";

type Props = {
  children: React.ReactNode;
  homeAnchors?: boolean;
};

export function MarketingLayout({ children, homeAnchors = false }: Props) {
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

  const close = () => setMobileMenuOpen(false);

  const solutionLinks = (
    <>
      {MARKETING_PAGES.map((page) => (
        <Link key={page.path} to={page.path} onClick={close}>
          {page.navLabel}
        </Link>
      ))}
      <Link to="/faq" onClick={close}>
        FAQ
      </Link>
    </>
  );

  return (
    <div className="landing">
      <header
        className={`landing-nav landing-animate-in landing-animate-in--nav${
          mobileMenuOpen ? " is-menu-open" : ""
        }`}
      >
        <Link to="/" className="landing-nav-brand" onClick={close}>
          <BmsBrandIcon />
          <span>
            <strong>AABanker</strong>
            <small>Susu &amp; cooperative banking software</small>
          </span>
        </Link>

        <nav className="landing-nav-links" aria-label="Primary">
          {homeAnchors ? (
            <>
              <a href="#platform" onClick={close}>
                Platform
              </a>
              <a href="#teller" onClick={close}>
                Teller &amp; EOD
              </a>
              <a href="#loans" onClick={close}>
                Loans
              </a>
            </>
          ) : (
            <Link to="/" onClick={close}>
              Home
            </Link>
          )}
          {solutionLinks}
          {homeAnchors ? (
            <a href="#contact" onClick={close}>
              Contact
            </a>
          ) : (
            <Link to="/#contact" onClick={close}>
              Contact
            </Link>
          )}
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
              <button type="button" className="button landing-nav-cta-desktop" onClick={handlePrimaryCta}>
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
                <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            )}
          </button>
        </div>

        {mobileMenuOpen ? (
          <nav className="landing-mobile-drawer" aria-label="Mobile navigation">
            {homeAnchors ? (
              <>
                <a href="#platform" onClick={close}>
                  Platform
                </a>
                <a href="#teller" onClick={close}>
                  Teller &amp; EOD
                </a>
              </>
            ) : (
              <Link to="/" onClick={close}>
                Home
              </Link>
            )}
            {solutionLinks}
            {homeAnchors ? (
              <a href="#contact" onClick={close}>
                Contact
              </a>
            ) : (
              <Link to="/#contact" onClick={close}>
                Contact
              </Link>
            )}
            <div className="landing-mobile-drawer__actions">
              {session?.accessToken && user ? (
                <button type="button" className="button" onClick={handlePrimaryCta}>
                  Go to dashboard
                </button>
              ) : (
                <>
                  <Link to="/login" className="button secondary" onClick={close}>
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

      {children}

      <footer className="landing-footer">
        <p>
          <strong>AABanker</strong> — Susu, cooperative, microfinance, agency banking, and loan software
          for Ghana.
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
          Contact: <a href={`mailto:${BMS_CONTACT_EMAIL}`}>{BMS_CONTACT_EMAIL}</a> ·{" "}
          <a href={`tel:${SITE_PHONE_TEL}`}>{SITE_PHONE}</a> · Ghana
        </p>
      </footer>

      <LiveChatWidget />
    </div>
  );
}
