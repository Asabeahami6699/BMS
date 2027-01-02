import { z } from "zod";

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Choose a brand color");

/** 0 keeps the app’s current size (17.25px root / +15% platform default). Each step adds 2px on the root font. */
export const FONT_SIZE_STEP_MAX = 3;
export const FONT_SIZE_STEP_PX = 2;
export const fontSizeStepSchema = z.number().int().min(0).max(FONT_SIZE_STEP_MAX);

function emptyToNull(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Savings cash taken at account opening and locked on the account. */
export const savingsOpeningFeeSchema = z.number().min(0).max(1_000_000);

export const companyProfileSchema = z.object({
  tenantId: z.string().min(1),
  name: z.string().min(1).max(120),
  phone: z.string().max(30).optional(),
  /** Super Admin only: business owner mobile number for instant financial security SMS alerts. */
  ownerAlertPhone: z.string().max(30).optional(),
  email: z.string().email().max(120).optional(),
  address: z.string().max(300).optional(),
  taxId: z.string().max(40).optional(),
  logoUrl: z.string().max(900_000).optional(),
  brandColor: hexColor.optional(),
  fontSizeStep: fontSizeStepSchema.default(0),
  savingsOpeningFeeGhs: savingsOpeningFeeSchema.default(20),
  /** Opt-in Susu ↔ Loans bridge. Only meaningful when both modules are subscribed. */
  susuLoanBridgeEnabled: z.boolean().default(false),
  /** When true, customers of this company can open /account with phone OTP. */
  customerAccountEnabled: z.boolean().default(false),
  /** When true, signed-in customers can request a withdrawal for staff approval. */
  customerWithdrawalEnabled: z.boolean().default(false)
});

export type CompanyProfile = z.infer<typeof companyProfileSchema>;

export const updateCompanyProfileSchema = z.object({
  name: z.string().trim().min(1, "Enter the company name").max(120),
  phone: z.preprocess(emptyToNull, z.string().max(30).nullable().optional()),
  /** Accepted only on Super Admin platform endpoints; ignored on tenant profile updates. */
  ownerAlertPhone: z.preprocess(emptyToNull, z.string().max(30).nullable().optional()),
  email: z.preprocess(emptyToNull, z.string().email("Enter a valid email").max(120).nullable().optional()),
  address: z.preprocess(emptyToNull, z.string().max(300).nullable().optional()),
  taxId: z.preprocess(emptyToNull, z.string().max(40).nullable().optional()),
  logoUrl: z.string().max(900_000).nullable().optional(),
  brandColor: z.preprocess(emptyToNull, hexColor.nullable().optional()),
  fontSizeStep: fontSizeStepSchema.optional(),
  savingsOpeningFeeGhs: savingsOpeningFeeSchema.optional(),
  susuLoanBridgeEnabled: z.boolean().optional(),
  customerAccountEnabled: z.boolean().optional(),
  customerWithdrawalEnabled: z.boolean().optional()
});

export type UpdateCompanyProfileInput = z.infer<typeof updateCompanyProfileSchema>;

export function assertCompanyLogo(logoUrl: string | null | undefined): void {
  if (!logoUrl) {
    return;
  }
  if (!/^data:image\/(jpeg|png|webp);base64,/i.test(logoUrl)) {
    throw new Error("Logo must be a JPEG, PNG, or WebP image.");
  }
  if (logoUrl.length > 900_000) {
    throw new Error("Logo is too large. Use a smaller image.");
  }
}
