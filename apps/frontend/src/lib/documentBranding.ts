import { parseTenantSubdomain } from "@bms/shared";
import { readCachedCompanyHost } from "./tenantHostCache";

const DEFAULT_TITLE = "aabanker — Banking Management System";
const DEFAULT_APP_NAME = "aabanker";
const DEFAULT_DESCRIPTION = "aabanker — Banking Management System. Install on desktop or mobile.";
const DEFAULT_FAVICON = "/favicon.png";
const DEFAULT_APPLE_ICON = "/icons/icon-180.png";
const DEFAULT_MANIFEST = "/manifest.webmanifest";
const ACTIVE_BRAND_STORAGE_KEY = "bms.activeBrand.v1";

export type DocumentBrandingAudience = "staff" | "customer";

export type DocumentBrandingOptions = {
  companyName?: string;
  pagePrefix?: string;
  logoUrl?: string;
  brandColor?: string;
  subdomain?: string | null;
  tenantId?: string | null;
  apiBaseUrl?: string;
  audience?: DocumentBrandingAudience;
};

function currentAudience(explicit?: DocumentBrandingAudience): DocumentBrandingAudience {
  if (explicit) {
    return explicit;
  }
  if (typeof window !== "undefined" && window.location.pathname.startsWith("/account")) {
    return "customer";
  }
  return "staff";
}

type CachedActiveBrand = {
  name: string;
  subdomain?: string;
  tenantId?: string;
  logoUrl?: string;
  brandColor?: string;
};

let activeManifestSignature = "";
let activeBlobManifestUrl: string | null = null;
let manifestBuildToken = 0;

function setMetaContent(name: string, content: string): void {
  let el = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.name = name;
    document.head.appendChild(el);
  }
  if (el.getAttribute("content") !== content) {
    el.setAttribute("content", content);
  }
}

/**
 * Replaces favicon link elements with fresh `<link rel="icon">` / `<link rel="shortcut icon">`
 * tags (without stale fixed `sizes="32x32"` attributes) so browsers immediately repaint the tab icon.
 */
function setBrandFavicon(href: string): void {
  const existing = Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]')
  );
  if (
    existing.length === 2 &&
    existing[0]?.getAttribute("href") === href &&
    !existing[0]?.hasAttribute("sizes") &&
    existing[1]?.getAttribute("href") === href
  ) {
    return;
  }
  for (const el of existing) {
    el.remove();
  }
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.type = "image/png";
  icon.href = href;
  const shortcut = document.createElement("link");
  shortcut.rel = "shortcut icon";
  shortcut.type = "image/png";
  shortcut.href = href;
  document.head.appendChild(icon);
  document.head.appendChild(shortcut);
}

function setBrandAppleIcon(href: string): void {
  const existing = Array.from(
    document.querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-icon"]')
  );
  if (existing.length === 1 && existing[0]?.getAttribute("href") === href) {
    return;
  }
  for (const el of existing) {
    el.remove();
  }
  const apple = document.createElement("link");
  apple.rel = "apple-touch-icon";
  apple.setAttribute("sizes", "180x180");
  apple.href = href;
  document.head.appendChild(apple);
}

function setManifestLink(href: string): void {
  let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (link && link.getAttribute("href") === href) {
    return;
  }
  if (!link) {
    link = document.createElement("link");
    link.rel = "manifest";
    document.head.appendChild(link);
  }
  link.setAttribute("href", href);
}

function shortHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function deriveShortName(company: string): string {
  const clean = company.trim().replace(/\s+/g, " ");
  if (clean.length <= 15) {
    return clean;
  }
  const words = clean.split(" ");
  let out = "";
  for (const word of words) {
    const candidate = out ? `${out} ${word}` : word;
    if (candidate.length > 15) {
      break;
    }
    out = candidate;
  }
  return out || clean.slice(0, 15).trim();
}

function deriveInitials(company: string): string {
  const parts = company
    .trim()
    .split(/\s+/)
    .filter((p) => /[a-z0-9]/i.test(p));
  if (parts.length === 0) {
    return "CO";
  }
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

function writeActiveBrandCache(brand: CachedActiveBrand | null): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (!brand) {
      window.localStorage.removeItem(ACTIVE_BRAND_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(ACTIVE_BRAND_STORAGE_KEY, JSON.stringify(brand));
  } catch {
    if (brand) {
      try {
        window.localStorage.setItem(
          ACTIVE_BRAND_STORAGE_KEY,
          JSON.stringify({ ...brand, logoUrl: undefined })
        );
      } catch {
        /* ignore storage quota errors */
      }
    }
  }
}

function readActiveBrandCache(): CachedActiveBrand | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(ACTIVE_BRAND_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedActiveBrand>;
    if (!parsed || typeof parsed.name !== "string" || !parsed.name.trim()) {
      return null;
    }
    return {
      name: parsed.name.trim(),
      subdomain:
        typeof parsed.subdomain === "string" && parsed.subdomain.trim()
          ? parsed.subdomain.trim().toLowerCase()
          : undefined,
      tenantId:
        typeof parsed.tenantId === "string" && parsed.tenantId.trim()
          ? parsed.tenantId.trim()
          : undefined,
      logoUrl:
        typeof parsed.logoUrl === "string" && parsed.logoUrl.trim()
          ? parsed.logoUrl.trim()
          : undefined,
      brandColor:
        typeof parsed.brandColor === "string" && parsed.brandColor.trim()
          ? parsed.brandColor.trim()
          : undefined
    };
  } catch {
    return null;
  }
}

function revokeBlobManifestSoon(): void {
  if (activeBlobManifestUrl) {
    const prev = activeBlobManifestUrl;
    activeBlobManifestUrl = null;
    window.setTimeout(() => URL.revokeObjectURL(prev), 5_000);
  }
}

type IconVariant = "any" | "maskable" | "apple";

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve(null);
      return;
    }
    const img = new Image();
    if (!src.startsWith("data:")) {
      img.crossOrigin = "anonymous";
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawLogoToSquarePng(
  img: HTMLImageElement,
  size: number,
  variant: IconVariant
): string | null {
  if (typeof document === "undefined") {
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    if (variant === "maskable" || variant === "apple") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size, size);
    } else {
      ctx.clearRect(0, 0, size, size);
    }

    const padRatio = variant === "maskable" ? 0.16 : variant === "apple" ? 0.1 : 0.06;
    const pad = Math.round(size * padRatio);
    const box = size - pad * 2;
    const scale = Math.min(
      box / Math.max(1, img.naturalWidth),
      box / Math.max(1, img.naturalHeight)
    );
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const x = Math.round((size - w) / 2);
    const y = Math.round((size - h) / 2);
    ctx.drawImage(img, x, y, w, h);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

function renderMonogramPng(
  company: string,
  brandColor: string | undefined,
  size: number,
  variant: IconVariant
): string | null {
  if (typeof document === "undefined") {
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }
    const bg = brandColor && /^#[0-9a-f]{3,8}$/i.test(brandColor) ? brandColor : "#3d5afe";
    ctx.fillStyle = bg;
    if (variant === "any") {
      const r = Math.round(size * 0.2);
      ctx.beginPath();
      ctx.moveTo(r, 0);
      ctx.arcTo(size, 0, size, size, r);
      ctx.arcTo(size, size, 0, size, r);
      ctx.arcTo(0, size, 0, 0, r);
      ctx.arcTo(0, 0, size, 0, r);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillRect(0, 0, size, size);
    }

    const initials = deriveInitials(company);
    const fontScale = variant === "maskable" ? 0.36 : 0.44;
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 ${Math.round(size * fontScale)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(initials, size / 2, size / 2 + Math.round(size * 0.02));
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

async function applyFallbackBlobManifest(options: {
  company: string;
  logo?: string;
  brandColor?: string;
  signature: string;
  audience?: DocumentBrandingAudience;
}): Promise<void> {
  if (typeof window === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") {
    return;
  }
  const token = ++manifestBuildToken;
  const origin = window.location.origin;

  const loadedImg = options.logo ? await loadImageElement(options.logo) : null;
  if (token !== manifestBuildToken) {
    return;
  }

  const icon192 =
    (loadedImg ? drawLogoToSquarePng(loadedImg, 192, "any") : null) ??
    renderMonogramPng(options.company, options.brandColor, 192, "any");
  const icon512 =
    (loadedImg ? drawLogoToSquarePng(loadedImg, 512, "any") : null) ??
    renderMonogramPng(options.company, options.brandColor, 512, "any");
  const icon512Maskable =
    (loadedImg ? drawLogoToSquarePng(loadedImg, 512, "maskable") : null) ??
    renderMonogramPng(options.company, options.brandColor, 512, "maskable");

  const icons: Array<{ src: string; sizes: string; type: string; purpose?: string }> = [];
  if (icon192) icons.push({ src: icon192, sizes: "192x192", type: "image/png", purpose: "any" });
  if (icon512) icons.push({ src: icon512, sizes: "512x512", type: "image/png", purpose: "any" });
  if (icon512Maskable) {
    icons.push({ src: icon512Maskable, sizes: "512x512", type: "image/png", purpose: "maskable" });
  }
  if (icons.length === 0) {
    icons.push(
      { src: `${origin}/icons/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `${origin}/icons/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" }
    );
  }

  const customerApp = options.audience === "customer";
  const startPath = customerApp ? "/account" : "/";
  const manifest = {
    id: `${origin}${startPath}`,
    name: options.company,
    short_name: deriveShortName(options.company),
    description: customerApp
      ? `${options.company} — Customer account`
      : `${options.company} — Staff & Operations Portal`,
    start_url: `${origin}${startPath}`,
    scope: `${origin}/`,
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    orientation: "any",
    lang: "en",
    dir: "ltr",
    theme_color: "#0b0e14",
    background_color: "#0b0e14",
    categories: ["finance", "business"],
    prefer_related_applications: false,
    icons
  };

  const nextBlobUrl = URL.createObjectURL(
    new Blob([JSON.stringify(manifest)], { type: "application/manifest+json" })
  );
  const prevBlobUrl = activeBlobManifestUrl;
  activeBlobManifestUrl = nextBlobUrl;
  activeManifestSignature = options.signature;

  setManifestLink(nextBlobUrl);

  if (prevBlobUrl) {
    window.setTimeout(() => URL.revokeObjectURL(prevBlobUrl), 5_000);
  }
}

/**
 * Bootstraps company branding & PWA manifest immediately at app startup from cached
 * company host/workspace metadata.
 */
export function bootstrapDocumentBrandingFromCache(apiBaseUrl?: string): void {
  if (typeof window === "undefined") {
    return;
  }
  const hostSub = parseTenantSubdomain(window.location.hostname);
  if (hostSub) {
    const cachedHost = readCachedCompanyHost(hostSub);
    if (cachedHost?.name) {
      applyDocumentBranding({
        companyName: cachedHost.name,
        logoUrl: cachedHost.logoUrl,
        brandColor: cachedHost.brandColor,
        subdomain: hostSub,
        apiBaseUrl,
        audience: currentAudience()
      });
    }
    return;
  }

  const active = readActiveBrandCache();
  if (active?.name) {
    applyDocumentBranding({
      companyName: active.name,
      logoUrl: active.logoUrl,
      brandColor: active.brandColor,
      subdomain: active.subdomain,
      tenantId: active.tenantId,
      apiBaseUrl,
      audience: currentAudience()
    });
  }
}

/**
 * Updates browser tab title, favicon, apple-touch-icon, app-name meta tags,
 * and real HTTPS PWA manifest URL so Chrome Desktop, Edge Desktop, Android WebAPK,
 * and iOS Safari all install the app with the company's exact name and square PNG logo.
 */
export function applyDocumentBranding(options: DocumentBrandingOptions): void {
  if (typeof document === "undefined") {
    return;
  }
  const company = options.companyName?.trim();
  const logo = options.logoUrl?.trim();
  const brandColor = options.brandColor?.trim();
  const audience = currentAudience(options.audience);
  const sub = options.subdomain?.trim().toLowerCase() || undefined;
  const tenantId =
    options.tenantId?.trim() && options.tenantId.trim() !== "platform"
      ? options.tenantId.trim()
      : undefined;
  const apiBase = options.apiBaseUrl?.trim().replace(/\/+$/, "").replace(/\/api$/, "") || undefined;

  if (company) {
    document.title = options.pagePrefix ? `${options.pagePrefix} · ${company}` : company;
    setMetaContent("application-name", company);
    setMetaContent("apple-mobile-web-app-title", deriveShortName(company));
    setMetaContent(
      "description",
      audience === "customer" ? `${company} — Customer account` : `${company} — Staff & Operations Portal`
    );

    writeActiveBrandCache({
      name: company,
      subdomain: sub,
      tenantId,
      logoUrl: logo,
      brandColor
    });

    const signature = `${sub ?? ""}|${tenantId ?? ""}|${company}|${brandColor ?? ""}|${logo ?? ""}|${audience}`;
    const v = shortHash(signature);
    const idQuery = sub
      ? `subdomain=${encodeURIComponent(sub)}`
      : tenantId
        ? `tenantId=${encodeURIComponent(tenantId)}`
        : "";

    const host = window.location.hostname.toLowerCase().replace(/\.$/, "");
    const useSameOriginProxy =
      window.location.protocol === "https:" &&
      (host === "aabanker.com" || host.endsWith(".aabanker.com") || host.endsWith(".vercel.app"));
    const pwaBase = useSameOriginProxy
      ? "/pwa"
      : apiBase
        ? `${apiBase}/api/v1/auth`
        : "";

    if (pwaBase && idQuery) {
      // Same-origin proxied HTTPS manifest & exact server-rendered square PNG icons on production,
      // and direct local backend URLs on localhost.
      const sameOriginFlag = useSameOriginProxy ? "&sameOrigin=1" : "";
      const faviconUrl = `${pwaBase}/company-icon?${idQuery}&size=64&purpose=any&v=${v}`;
      const appleIconUrl = `${pwaBase}/company-icon?${idQuery}&size=180&purpose=apple&v=${v}`;
      setBrandFavicon(faviconUrl);
      setBrandAppleIcon(appleIconUrl);

      if (signature !== activeManifestSignature) {
        manifestBuildToken += 1;
        activeManifestSignature = signature;
        revokeBlobManifestSoon();
        const originParam = encodeURIComponent(window.location.origin);
        const startFlag = audience === "customer" ? "&start=account" : "";
        setManifestLink(
          `${pwaBase}/manifest.webmanifest?${idQuery}&origin=${originParam}${sameOriginFlag}&v=${v}${startFlag}`
        );
      }
      return;
    }

    // Fallback when API base URL or tenant identifier is unavailable
    if (logo) {
      setBrandFavicon(logo);
      setBrandAppleIcon(logo);
    }
    if (signature !== activeManifestSignature) {
      void applyFallbackBlobManifest({ company, logo, brandColor, signature, audience });
    }
    return;
  }

  // No company context (platform admin or generic aabanker landing page)
  document.title = options.pagePrefix ? `${options.pagePrefix} · ${DEFAULT_APP_NAME}` : DEFAULT_TITLE;
  setMetaContent("application-name", DEFAULT_APP_NAME);
  setMetaContent("apple-mobile-web-app-title", DEFAULT_APP_NAME);
  setMetaContent("description", DEFAULT_DESCRIPTION);
  setBrandFavicon(DEFAULT_FAVICON);
  setBrandAppleIcon(DEFAULT_APPLE_ICON);

  writeActiveBrandCache(null);

  if (activeManifestSignature !== "default") {
    manifestBuildToken += 1;
    activeManifestSignature = "default";
    revokeBlobManifestSoon();
    setManifestLink(DEFAULT_MANIFEST);
  }
}

export function resetDocumentBranding(): void {
  applyDocumentBranding({});
}
