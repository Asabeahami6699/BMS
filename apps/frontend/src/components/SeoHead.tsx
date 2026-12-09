import { useEffect } from "react";
import {
  DEFAULT_DESCRIPTION,
  DEFAULT_OG_IMAGE,
  DEFAULT_TITLE,
  SITE_NAME,
  SITE_ORIGIN,
  SITE_PHONE_TEL,
  pageUrl
} from "../pages/marketing/siteMeta";
import { BMS_CONTACT_EMAIL } from "../app/chatApi";

type JsonLd = Record<string, unknown>;

type Props = {
  title?: string;
  description?: string;
  path?: string;
  image?: string;
  jsonLd?: JsonLd[];
};

function upsertMeta(attr: "name" | "property", key: string, content: string) {
  const selector = `meta[${attr}="${key}"]`;
  let el = document.head.querySelector(selector) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertLink(rel: string, href: string) {
  let el = document.head.querySelector(`link[rel="${rel}"]`) as HTMLLinkElement | null;
  if (!el) {
    el = document.createElement("link");
    el.rel = rel;
    document.head.appendChild(el);
  }
  el.href = href;
}

export function organizationJsonLd(): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: SITE_ORIGIN,
    email: BMS_CONTACT_EMAIL,
    telephone: SITE_PHONE_TEL,
    areaServed: { "@type": "Country", name: "Ghana" },
    description: DEFAULT_DESCRIPTION
  };
}

export function softwareJsonLd(): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE_NAME,
    applicationCategory: "FinanceApplication",
    operatingSystem: "Web, Android, iOS (PWA)",
    url: SITE_ORIGIN,
    description: DEFAULT_DESCRIPTION,
    offers: {
      "@type": "Offer",
      availability: "https://schema.org/OnlineOnly",
      priceCurrency: "GHS"
    },
    audience: {
      "@type": "Audience",
      audienceType: "Cooperatives, Susu operators, rural banks, and microfinance institutions in Ghana"
    }
  };
}

export function faqJsonLd(items: Array<{ q: string; a: string }>): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a }
    }))
  };
}

export function SeoHead({
  title = DEFAULT_TITLE,
  description = DEFAULT_DESCRIPTION,
  path = "/",
  image = DEFAULT_OG_IMAGE,
  jsonLd = []
}: Props) {
  const jsonLdSerialized = JSON.stringify(jsonLd);

  useEffect(() => {
    const url = pageUrl(path);
    document.title = title;
    upsertMeta("name", "description", description);
    upsertMeta("property", "og:type", "website");
    upsertMeta("property", "og:site_name", SITE_NAME);
    upsertMeta("property", "og:title", title);
    upsertMeta("property", "og:description", description);
    upsertMeta("property", "og:url", url);
    upsertMeta("property", "og:image", image);
    upsertMeta("name", "twitter:card", "summary_large_image");
    upsertMeta("name", "twitter:title", title);
    upsertMeta("name", "twitter:description", description);
    upsertMeta("name", "twitter:image", image);
    upsertLink("canonical", url);

    const previous = Array.from(document.head.querySelectorAll("script[data-seo-jsonld]"));
    for (const node of previous) {
      node.remove();
    }
    for (const block of JSON.parse(jsonLdSerialized) as JsonLd[]) {
      const script = document.createElement("script");
      script.type = "application/ld+json";
      script.setAttribute("data-seo-jsonld", "true");
      script.text = JSON.stringify(block);
      document.head.appendChild(script);
    }
  }, [title, description, path, image, jsonLdSerialized]);

  return null;
}
