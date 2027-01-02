import { Router } from "express";
import {
  customerAccountLoginStartSchema,
  customerAccountMomoLookupSchema,
  customerAccountOtpRequestSchema,
  customerAccountOtpVerifySchema,
  customerAccountPinChangeSchema,
  customerAccountPinLoginSchema,
  customerAccountPinRecoverLoginSchema,
  customerAccountPinRecoverSchema,
  customerAccountPinRecoverStartSchema,
  customerAccountPinSetupSchema,
  customerAccountPinUnlockSchema,
  customerAccountSecuritySetupSchema,
  customerAccountSelectSchema,
  customerAccountSwitchSchema,
  customerAccountLoanRequestSchema,
  customerAccountWithdrawalCancelSchema,
  customerAccountWithdrawalRequestSchema
} from "@bms/shared";
import {
  getCustomerAccountHome,
  getCustomerAccountPassbook,
  getCustomerAccountPublicStatus,
  getCustomerAccountStatement,
  loginCustomerAccountWithPin,
  logoutCustomerAccount,
  recoverCustomerAccountPinLogin,
  requestCustomerAccountOtp,
  resolveCustomerAccountSession,
  selectCustomerAccount,
  startCustomerAccountLogin,
  startCustomerAccountPinRecovery,
  switchCustomerAccount,
  verifyCustomerAccountOtp
} from "../services/customerAccountService.js";
import {
  changeCustomerAccountPin,
  getCustomerAccountRecoveryQuestion,
  lockCustomerAccountBalance,
  recoverCustomerAccountPin,
  setupCustomerAccountPin,
  setupCustomerAccountSecurityQuestion,
  unlockCustomerAccountPin
} from "../services/customerAccountPinService.js";
import {
  cancelCustomerAccountWithdrawal,
  listCustomerAccountNotifications,
  listCustomerAccountWithdrawals,
  lookupCustomerAccountMomo,
  markCustomerAccountNotificationsRead,
  requestCustomerAccountWithdrawal
} from "../services/customerAccountWithdrawalService.js";
import {
  getCustomerAccountLoanPortal,
  requestCustomerAccountLoan
} from "../services/customerAccountLoanService.js";

export const customerAccountRouter = Router();

function bearerToken(header: string | undefined): string | undefined {
  if (!header?.startsWith("Bearer ")) {
    return undefined;
  }
  return header.slice("Bearer ".length).trim();
}

customerAccountRouter.get("/status", async (req, res) => {
  const subdomain = typeof req.query.subdomain === "string" ? req.query.subdomain : "";
  try {
    res.json(await getCustomerAccountPublicStatus(subdomain));
  } catch (error) {
    res.status(404).json({
      error: error instanceof Error ? error.message : "This company address is not set up yet."
    });
  }
});

customerAccountRouter.post("/login/start", async (req, res) => {
  const parsed = customerAccountLoginStartSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  try {
    res.json(await startCustomerAccountLogin(parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not start sign-in"
    });
  }
});

customerAccountRouter.post("/login/pin", async (req, res) => {
  const parsed = customerAccountPinLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid PIN" });
    return;
  }
  try {
    res.json(await loginCustomerAccountWithPin(parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not sign in"
    });
  }
});

customerAccountRouter.post("/login/recover/start", async (req, res) => {
  const parsed = customerAccountPinRecoverStartSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  try {
    res.json(await startCustomerAccountPinRecovery(parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not start PIN recovery"
    });
  }
});

customerAccountRouter.post("/login/recover", async (req, res) => {
  const parsed = customerAccountPinRecoverLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid PIN recovery" });
    return;
  }
  try {
    res.json(await recoverCustomerAccountPinLogin(parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not reset PIN"
    });
  }
});

customerAccountRouter.post("/otp/request", async (req, res) => {
  const parsed = customerAccountOtpRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  try {
    res.json(await requestCustomerAccountOtp(parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not send sign-in code"
    });
  }
});

customerAccountRouter.post("/otp/verify", async (req, res) => {
  const parsed = customerAccountOtpVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  try {
    res.json(await verifyCustomerAccountOtp(parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not verify sign-in code"
    });
  }
});

customerAccountRouter.post("/select", async (req, res) => {
  const parsed = customerAccountSelectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  try {
    res.json(await selectCustomerAccount(parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not open that account"
    });
  }
});

customerAccountRouter.post("/switch", async (req, res) => {
  const session = await resolveCustomerAccountSession(bearerToken(req.header("authorization")));
  if (!session) {
    res.status(401).json({ error: "Sign in to view this account." });
    return;
  }
  const parsed = customerAccountSwitchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid request" });
    return;
  }
  try {
    res.json(await switchCustomerAccount(session, parsed.data.customerId));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not switch account"
    });
  }
});

customerAccountRouter.post("/logout", async (req, res) => {
  await logoutCustomerAccount(bearerToken(req.header("authorization")));
  res.json({ ok: true });
});

async function requireCustomerSession(
  req: import("express").Request,
  res: import("express").Response
) {
  const session = await resolveCustomerAccountSession(bearerToken(req.header("authorization")));
  if (!session) {
    res.status(401).json({ error: "Sign in to view this account." });
    return null;
  }
  return session;
}

customerAccountRouter.post("/pin/setup", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountPinSetupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid PIN" });
    return;
  }
  try {
    await setupCustomerAccountPin(
      session,
      parsed.data.pin,
      parsed.data.confirmPin,
      parsed.data.securityQuestion,
      parsed.data.securityAnswer
    );
    res.json(await getCustomerAccountHome(await resolveCustomerAccountSession(bearerToken(req.header("authorization"))) ?? session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not save PIN"
    });
  }
});

customerAccountRouter.post("/pin/security", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountSecuritySetupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid security question" });
    return;
  }
  try {
    await setupCustomerAccountSecurityQuestion(
      session,
      parsed.data.securityQuestion,
      parsed.data.securityAnswer
    );
    res.json(await getCustomerAccountHome(await resolveCustomerAccountSession(bearerToken(req.header("authorization"))) ?? session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not save security question"
    });
  }
});

customerAccountRouter.post("/pin/unlock", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountPinUnlockSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid PIN" });
    return;
  }
  try {
    await unlockCustomerAccountPin(session, parsed.data.pin, parsed.data.scope);
    const refreshed = await resolveCustomerAccountSession(bearerToken(req.header("authorization")));
    res.json(await getCustomerAccountHome(refreshed ?? session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not unlock account"
    });
  }
});

customerAccountRouter.post("/pin/lock-balance", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    await lockCustomerAccountBalance(session);
    const refreshed = await resolveCustomerAccountSession(bearerToken(req.header("authorization")));
    res.json(await getCustomerAccountHome(refreshed ?? session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not hide balance"
    });
  }
});

customerAccountRouter.post("/pin/change", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountPinChangeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid PIN" });
    return;
  }
  try {
    await changeCustomerAccountPin(
      session,
      parsed.data.currentPin,
      parsed.data.pin,
      parsed.data.confirmPin
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not change PIN"
    });
  }
});

customerAccountRouter.post("/pin/recover/start", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    res.json(await getCustomerAccountRecoveryQuestion(session.tenantId, session.customerId, session.phone));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not start PIN recovery"
    });
  }
});

customerAccountRouter.post("/pin/recover", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountPinRecoverSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid PIN recovery" });
    return;
  }
  try {
    await recoverCustomerAccountPin(
      session.tenantId,
      session.customerId,
      session.phone,
      parsed.data.securityAnswer,
      parsed.data.pin,
      parsed.data.confirmPin
    );
    const refreshed = await resolveCustomerAccountSession(bearerToken(req.header("authorization")));
    res.json(await getCustomerAccountHome(refreshed ?? session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not reset PIN"
    });
  }
});

customerAccountRouter.get("/me", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    res.json(await getCustomerAccountHome(session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not load account"
    });
  }
});

customerAccountRouter.get("/statement", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    res.json(await getCustomerAccountStatement(session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not load statement"
    });
  }
});

customerAccountRouter.get("/passbook", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    res.json(await getCustomerAccountPassbook(session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not load passbook"
    });
  }
});

customerAccountRouter.get("/withdrawals", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    res.json(await listCustomerAccountWithdrawals(session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not load withdrawals"
    });
  }
});

customerAccountRouter.post("/withdrawals", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountWithdrawalRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid withdrawal" });
    return;
  }
  try {
    res.json(await requestCustomerAccountWithdrawal(session, parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not submit withdrawal"
    });
  }
});

customerAccountRouter.post("/withdrawals/:id/cancel", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountWithdrawalCancelSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Enter your PIN" });
    return;
  }
  try {
    res.json(await cancelCustomerAccountWithdrawal(session, req.params.id, parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not cancel withdrawal"
    });
  }
});

customerAccountRouter.post("/momo-lookup", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountMomoLookupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid MoMo lookup" });
    return;
  }
  try {
    res.json(await lookupCustomerAccountMomo(session, parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not look up that MoMo account"
    });
  }
});

customerAccountRouter.get("/loans", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    res.json(await getCustomerAccountLoanPortal(session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not load loan requests"
    });
  }
});

customerAccountRouter.post("/loans", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const parsed = customerAccountLoanRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid loan request" });
    return;
  }
  try {
    res.status(201).json(await requestCustomerAccountLoan(session, parsed.data));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not send loan request"
    });
  }
});

customerAccountRouter.get("/notifications", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  try {
    res.json(await listCustomerAccountNotifications(session));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not load notifications"
    });
  }
});

customerAccountRouter.post("/notifications/read", async (req, res) => {
  const session = await requireCustomerSession(req, res);
  if (!session) {
    return;
  }
  const notificationId =
    typeof req.body?.id === "string" && req.body.id.trim() ? req.body.id.trim() : undefined;
  try {
    res.json(await markCustomerAccountNotificationsRead(session, notificationId));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not update notifications"
    });
  }
});
