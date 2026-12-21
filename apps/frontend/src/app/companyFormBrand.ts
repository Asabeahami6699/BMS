import { getCompanyProfile } from "./api";

export type CompanyFormBrand = {
  companyName?: string;
  companyPhone?: string;
  companyAddress?: string;
  companyLogoUrl?: string;
};

export function isUsableLogoUrl(logoUrl: string | undefined | null): logoUrl is string {
  if (!logoUrl?.trim()) {
    return false;
  }
  const value = logoUrl.trim();
  return /^data:image\/(jpeg|png|webp|gif|svg\+xml)/i.test(value) || /^https?:\/\//i.test(value);
}

export async function resolveCompanyFormBrand(
  context: CompanyFormBrand = {}
): Promise<CompanyFormBrand> {
  if (isUsableLogoUrl(context.companyLogoUrl) && context.companyName?.trim()) {
    return context;
  }
  try {
    const profile = await getCompanyProfile();
    return {
      companyName: context.companyName?.trim() || profile.name,
      companyPhone: context.companyPhone?.trim() || profile.phone,
      companyAddress: context.companyAddress?.trim() || profile.address,
      companyLogoUrl: isUsableLogoUrl(context.companyLogoUrl)
        ? context.companyLogoUrl.trim()
        : isUsableLogoUrl(profile.logoUrl)
          ? profile.logoUrl.trim()
          : undefined
    };
  } catch {
    return context;
  }
}

export function companyLogoWatermarkHtml(logoUrl: string | undefined, tileCount = 24): string {
  if (!isUsableLogoUrl(logoUrl)) {
    return "";
  }
  const src = logoUrl
    .trim()
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
  return `<div class="form-logo-watermark" aria-hidden="true">
    <div class="form-logo-watermark__grid">
      ${Array.from({ length: tileCount }, () => `<img src="${src}" alt="" />`).join("")}
    </div>
  </div>`;
}

export const COMPANY_LOGO_WATERMARK_STYLES = `
  .form-logo-watermark {
    position: absolute;
    inset: -18%;
    z-index: 0;
    pointer-events: none;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .form-logo-watermark__grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 48px 28px;
    width: 145%;
    min-height: 145%;
    align-content: space-evenly;
    opacity: 0.08;
    transform: rotate(-28deg);
  }
  .form-logo-watermark__grid img {
    width: 118px;
    max-width: 100%;
    height: auto;
    object-fit: contain;
    display: block;
    margin: 0 auto;
  }
`;
