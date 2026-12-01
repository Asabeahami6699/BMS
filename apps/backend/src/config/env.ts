import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
config({ path: resolve(backendRoot, ".env") });

const envSchema = z.object({
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  /** Project JWT secret (Settings → API) — enables offline token verification when Auth API is unreachable */
  SUPABASE_JWT_SECRET: z.string().min(1).optional(),
  /** When true, skip Supabase even if URL/keys are set (local dev without cloud). */
  SUPABASE_DISABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  SUPER_ADMIN_EMAIL: z.string().email().default("super@bms.com"),
  SUPER_ADMIN_PASSWORD: z.string().min(8).default("ChangeMe123!"),
  SUPER_ADMIN_FULL_NAME: z.string().min(1).default("Platform Super Admin"),
  BOOTSTRAP_DEMO_ADMIN: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Primary frontend origin (e.g. https://aabanker.com or Vercel URL). */
  FRONTEND_URL: z.string().url().optional(),
  /** Optional comma-separated list of additional allowed CORS origins. */
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  /** Dedicated AES-256 key material for staff password references (recommended in production). */
  PASSWORD_REF_ENCRYPTION_KEY: z.string().min(16).optional(),
  OLLAMA_BASE_URL: z.string().url().default("http://127.0.0.1:11434"),
  OLLAMA_MODEL: z.string().min(1).default("llama3.2:3b"),
  ARKESEL_API_KEY: z.string().min(1).optional(),
  ARKESEL_SENDER_ID: z.string().min(1).max(11).optional(),
  ARKESEL_SMS_BASE_URL: z.string().url().default("https://sms.arkesel.com"),
  /**
   * Arkesel transport mode:
   * - "auto" (default): sends via Arkesel v2 with a single transient retry on network/5xx errors
   * - "v2": sends via POST /api/v2/sms/send without retry
   * - "v1": explicitly sends via legacy GET /sms/api?action=send-sms
   */
  ARKESEL_API_MODE: z.enum(["auto", "v1", "v2"]).default("auto"),
  /** Live Ghana Paystack secret key (sk_live_...) for MoMo / bank account name resolution. */
  PAYSTACK_SECRET_KEY: z.string().min(1).optional(),
  /** MoMo number companies pay subscription fees to (platform owner). */
  PLATFORM_MOMO_NUMBER: z.string().min(1).optional(),
  PLATFORM_MOMO_ACCOUNT_NAME: z.string().min(1).optional(),
  PLATFORM_MOMO_NETWORK: z.string().min(1).default("MTN"),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  SMTP_FROM: z.string().email().optional(),
  SMTP_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /**
   * Dev/test only: allow x-user-id / x-role header auth without a Bearer JWT.
   * Ignored when NODE_ENV is production (header auth is always rejected there).
   */
  ALLOW_HEADER_AUTH: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true")
});

const parsed = envSchema.safeParse(process.env);

type Env = z.infer<typeof envSchema>;

const fallbackEnv: Env = {
  SUPABASE_DISABLED: false,
  SUPER_ADMIN_EMAIL: "super@bms.com",
  SUPER_ADMIN_PASSWORD: "ChangeMe123!",
  SUPER_ADMIN_FULL_NAME: "Platform Super Admin",
  BOOTSTRAP_DEMO_ADMIN: false,
  OLLAMA_BASE_URL: "http://127.0.0.1:11434",
  OLLAMA_MODEL: "llama3.2:3b",
  ARKESEL_SMS_BASE_URL: "https://sms.arkesel.com",
  ARKESEL_API_MODE: "auto",
  PLATFORM_MOMO_NETWORK: "MTN",
  SMTP_PORT: 587,
  SMTP_SECURE: false,
  ALLOW_HEADER_AUTH: false
};

export const env: Env = parsed.success ? parsed.data : fallbackEnv;

const IS_TEST = Boolean(process.env.VITEST) || process.env.NODE_ENV === "test";

let supabaseRuntimeDisabled = false;

/** Call when Supabase is configured but unreachable so the API uses in-memory stores. */
export function disableSupabaseRuntime(reason: string): void {
  if (supabaseRuntimeDisabled) {
    return;
  }
  supabaseRuntimeDisabled = true;
  console.warn(`[supabase] Unavailable — using in-memory storage for this process (${reason})`);
}

export function isSupabaseRuntimeDisabled(): boolean {
  return supabaseRuntimeDisabled;
}

export function hasSupabaseConfig(): boolean {
  return (
    !IS_TEST &&
    !supabaseRuntimeDisabled &&
    !env.SUPABASE_DISABLED &&
    Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY)
  );
}

export function hasSupabaseAuthConfig(): boolean {
  return (
    !IS_TEST &&
    !supabaseRuntimeDisabled &&
    !env.SUPABASE_DISABLED &&
    Boolean(env.SUPABASE_URL && env.SUPABASE_ANON_KEY)
  );
}

export function getSupabaseJwtSecret(): string | undefined {
  return env.SUPABASE_JWT_SECRET;
}

export function getSuperAdminCredentials() {
  return {
    email: env.SUPER_ADMIN_EMAIL ?? "super@bms.com",
    password: env.SUPER_ADMIN_PASSWORD ?? "ChangeMe123!",
    fullName: env.SUPER_ADMIN_FULL_NAME ?? "Platform Super Admin"
  };
}

export function getOllamaConfig() {
  return {
    baseUrl: (env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434").replace(/\/$/, ""),
    model: env.OLLAMA_MODEL ?? "llama3.2:3b"
  };
}

export function hasArkeselSmsConfig(): boolean {
  return Boolean(env.ARKESEL_API_KEY);
}

export function hasPaystackConfig(): boolean {
  return Boolean(env.PAYSTACK_SECRET_KEY);
}

export function getPaystackSecretKey(): string {
  return env.PAYSTACK_SECRET_KEY ?? "";
}

export function getArkeselSmsConfig() {
  return {
    apiKey: env.ARKESEL_API_KEY ?? "",
    senderId: env.ARKESEL_SENDER_ID ?? "",
    baseUrl: (env.ARKESEL_SMS_BASE_URL ?? "https://sms.arkesel.com").replace(/\/$/, ""),
    apiMode: env.ARKESEL_API_MODE ?? "auto"
  };
}

export function hasSmtpConfig(): boolean {
  return Boolean(env.SMTP_HOST && env.SMTP_FROM);
}

export function getSmtpConfig() {
  return {
    host: env.SMTP_HOST ?? "",
    port: env.SMTP_PORT ?? 587,
    user: env.SMTP_USER ?? "",
    pass: env.SMTP_PASS ?? "",
    from: env.SMTP_FROM ?? "",
    secure: env.SMTP_SECURE ?? false
  };
}

/** Header auth (x-user-id) is for Vitest/local only — never in production. */
export function isHeaderAuthAllowed(): boolean {
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  return IS_TEST || env.ALLOW_HEADER_AUTH === true;
}
