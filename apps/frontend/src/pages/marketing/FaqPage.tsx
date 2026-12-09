import { Link } from "react-router-dom";
import { faqJsonLd, organizationJsonLd, SeoHead, softwareJsonLd } from "../../components/SeoHead";
import { MarketingLayout } from "./MarketingLayout";
import { FAQ_ITEMS, MARKETING_PAGES } from "./siteMeta";

export function FaqPage() {
  return (
    <MarketingLayout>
      <SeoHead
        title="AABanker FAQ | Susu and cooperative banking software in Ghana"
        description="Answers about AABanker: Ghana Susu software, cooperatives, microfinance, agency banking, offline field collections, and how to contact the team."
        path="/faq"
        jsonLd={[organizationJsonLd(), softwareJsonLd(), faqJsonLd(FAQ_ITEMS)]}
      />
      <article className="landing-section marketing-article">
        <p className="landing-eyebrow">FAQ</p>
        <h1>AABanker questions, answered for search and staff</h1>
        <p className="landing-lead">
          AABanker is banking management software for Ghanaian cooperatives, Susu operators, rural
          banks, and microfinance institutions.
        </p>
        <dl className="marketing-faq">
          {FAQ_ITEMS.map((item) => (
            <div key={item.q}>
              <dt>{item.q}</dt>
              <dd>{item.a}</dd>
            </div>
          ))}
        </dl>
        <nav className="marketing-article__related" aria-label="Solution pages">
          {MARKETING_PAGES.map((page) => (
            <Link key={page.path} to={page.path}>
              {page.navLabel}
            </Link>
          ))}
        </nav>
      </article>
    </MarketingLayout>
  );
}
