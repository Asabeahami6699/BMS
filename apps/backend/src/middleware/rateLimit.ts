import rateLimit from "express-rate-limit";
import type { Request } from "express";

function clientKey(req: Request): string {
  const ip = req.ip ?? "unknown-ip";
  // Only include tenantId once authenticated — never trust client-supplied x-tenant-id headers.
  const tenant = req.userContext?.tenantId ?? "anon";
  return `${tenant}:${ip}`;
}

export const globalRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: clientKey,
  message: { error: "Too many requests. Try again shortly." }
});

export const loginRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 15,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = req.ip ?? "unknown-ip";
    const email =
      typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase().slice(0, 120) : "";
    return `login:${ip}:${email}`;
  },
  message: { error: "Too many failed sign-in attempts. Please wait a few minutes and try again." }
});

export const publicChatRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => `chat:${req.ip ?? "unknown-ip"}`,
  message: { error: "Too many chat requests. Please wait a moment." }
});

export const moneyMutationRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: clientKey,
  message: { error: "Too many money operations. Slow down." }
});

export const adminMutationRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: clientKey,
  message: { error: "Too many admin actions. Try again later." }
});

export const aiRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: clientKey,
  message: { error: "Too many AI requests. Try again shortly." }
});

export const customerAccountOtpRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 8,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = req.ip ?? "unknown-ip";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.replace(/\D/g, "").slice(-12) : "";
    return `customer-otp:${ip}:${phone}`;
  },
  message: { error: "Too many sign-in codes. Please wait a few minutes and try again." }
});

export const customerAccountPinRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = req.ip ?? "unknown-ip";
    const auth = typeof req.headers.authorization === "string" ? req.headers.authorization.slice(-16) : "";
    return `customer-pin:${ip}:${auth}`;
  },
  message: { error: "Too many PIN tries. Please wait a few minutes and try again." }
});

export const customerAccountMomoLookupRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = req.ip ?? "unknown-ip";
    const auth = typeof req.headers.authorization === "string" ? req.headers.authorization.slice(-16) : "";
    return `customer-momo:${ip}:${auth}`;
  },
  message: { error: "Too many MoMo lookups. Wait a moment and try again." }
});

export const customerAccountWithdrawalRateLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 12,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = req.ip ?? "unknown-ip";
    const auth = typeof req.headers.authorization === "string" ? req.headers.authorization.slice(-16) : "";
    return `customer-withdraw:${ip}:${auth}`;
  },
  message: { error: "Too many withdrawal tries. Please wait a few minutes and try again." }
});

export const momoLookupRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) =>
    `momo:${req.userContext?.userId ?? req.ip ?? "unknown"}`,
  message: { error: "Too many MoMo verification requests. Wait a moment and try again." }
});
