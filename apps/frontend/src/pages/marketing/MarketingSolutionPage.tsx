import { Link, Navigate, useLocation } from "react-router-dom";
import { faqJsonLd, organizationJsonLd, SeoHead, softwareJsonLd } from "../../components/SeoHead";
import { MarketingLayout } from "./MarketingLayout";
import { getMarketingPage, MARKETING_PAGES } from "./siteMeta";

export function MarketingSolutionPage() {
  const { pathname } = useLocation();
  const slug = pathname.replace(/^\//, "");
  const page = getMarketingPage(slug);

  if (!page) {
    return <Navigate to="/" replace />;
  }

  return (
    <MarketingLayout>
      <SeoHead
        title={page.title}
        description={page.description}
        path={page.path}
        jsonLd={[organizationJsonLd(), softwareJsonLd(), faqJsonLd(page.faqs)]}
      />
      <article className="landing-section marketing-article">
        <p className="landing-eyebrow">{page.eyebrow}</p>
        <h1>{page.h1}</h1>
        <p className="landing-lead">{page.intro}</p>
        <p className="muted">{page.whoFor}</p>

        <h2>What you get</h2>
        <ul className="marketing-article__list">
          {page.outcomes.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>

        <div className="landing-roles-grid">
          {page.features.map((feature) => (
            <article key={feature.title} className="landing-role-card">
              <h3>{feature.title}</h3>
              <p>{feature.text}</p>
            </article>
          ))}
        </div>

        <h2>Questions</h2>
        <dl className="marketing-faq">
          {page.faqs.map((item) => (
            <div key={item.q}>
              <dt>{item.q}</dt>
              <dd>{item.a}</dd>
            </div>
          ))}
        </dl>

        <p className="marketing-article__cta">
          <Link to="/login" className="button">
            Sign in
          </Link>
          <Link to="/#contact" className="button secondary">
            Talk to AABanker
          </Link>
        </p>

        <nav className="marketing-article__related" aria-label="Related solutions">
          {MARKETING_PAGES.filter((p) => p.slug !== page.slug).map((p) => (
            <Link key={p.path} to={p.path}>
              {p.navLabel}
            </Link>
          ))}
        </nav>
      </article>
    </MarketingLayout>
  );
}
