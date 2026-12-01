import { createTransactionInputSchema } from "@bms/shared";
import { Router, type Request } from "express";
import { requireIdempotencyKey } from "../middleware/idempotency.js";
import {
  PERMISSION_DENIED_MESSAGE,
  requireAnyPermission,
  requirePermission
} from "../middleware/requirePermission.js";
import { requireTransactionStepUp } from "../middleware/requireTransactionStepUp.js";
import { validateBody } from "../middleware/validateBody.js";
import { resolveBranchId } from "../services/branchService.js";
import { BranchAccessError, resolveRequestBranchFilter } from "../middleware/branchScope.js";
import { getBranchCounterBootstrap } from "../services/branchCounterBootstrapService.js";
import {
  listBranchCounterStatement,
  summarizeBranchCounterStatement
} from "../services/branchCounterStatementService.js";
import {
  listTransactions,
  createTransaction,
  type TransactionRequestContext
} from "../services/transactionService.js";
import { tellerPayWithdrawal } from "../services/agencyBankingService.js";
import { getSusuCollectionDetail, listSusuReversals, reverseSusuCollection } from "../services/susuReversalService.js";
import {
  allocateBranchFloat,
  approveExtraCash,
  approveTillExpense,
  closeBranchFloat,
  collectExtraCash,
  getBranchFloatSessionById,
  getMyBranchFloatSession,
  listBranchFloatSessions,
  listPendingFloatRequests,
  pushBranchFloat,
  recordTillExpense,
  requestBranchFloat,
  settleBranchFloat,
  type BranchFloatSession,
  type FloatSessionStatus
} from "../services/branchFloatService.js";
import { setRequestAuditContext } from "../services/auditService.js";
import { computeCustomerBalance } from "../services/ledgerService.js";
import {
  listTellerTillCashVariances,
  settleTellerTillCashVariance
} from "../services/tellerTillCashVarianceService.js";

export const transactionsRouter = Router();

function floatAuditSnapshot(session: BranchFloatSession | null): Record<string, unknown> | null {
  if (!session) return null;
  return {
    status: session.status,
    branchId: session.branchId,
    cashierUserId: session.cashierUserId,
    businessDate: session.businessDate,
    openingFloat: session.openingFloat,
    initialCash: session.initialCash,
    extraCash: session.extraCash,
    totalExpenses: session.totalExpenses,
    expectedClosing: session.expectedClosing,
    actualClosing: session.actualClosing,
    variance: session.variance,
    varianceNote: session.varianceNote ?? null,
    calloverConfirmedAt: session.calloverConfirmedAt ?? null,
    calloverCheckedCount: session.calloverCheckedTxIds?.length ?? 0,
    settledBy: session.settledBy ?? null,
    settledAt: session.settledAt ?? null
  };
}

function toTxContext(context: NonNullable<Request["userContext"]>): TransactionRequestContext {
  return {
    userId: context.userId,
    tenantId: context.tenantId,
    role: context.role,
    scopeType: context.scopeType,
    branchId: context.branchId,
    permissions: context.permissions
  };
}

/**
 * Susu Branch counter Pay now — works without the Banking product module.
 * Debits customer ledger and till cash for coordinator-approved field withdrawals.
 */
transactionsRouter.post(
  "/field-withdrawals/:disclosureId/pay-cash",
  requireAnyPermission("agency.withdrawals.pay", "transactions.create.withdrawal"),
  requireTransactionStepUp,
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const disclosureId = Array.isArray(req.params.disclosureId)
      ? req.params.disclosureId[0]
      : req.params.disclosureId;
    try {
      const result = await tellerPayWithdrawal(toTxContext(context), disclosureId);
      setRequestAuditContext(req, {
        entityType: "field_withdrawal_payout",
        entityId: disclosureId,
        action: "Paid field withdrawal cash from teller till",
        before: { status: "approved_pending_payout", disclosureId },
        after: {
          status: result.status,
          disclosureId: result.id,
          amount: result.withdrawalAmount ?? null
        },
        metadata: {
          customerId: result.customerId,
          fieldAgentId: result.fieldAgentId
        }
      });
      res.json(result);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Cash payout failed"
      });
    }
  }
);

transactionsRouter.get("/branch-counter-bootstrap", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchIdParam = typeof req.query.branchId === "string" ? req.query.branchId : "";
  const dateParam =
    typeof req.query.date === "string" && req.query.date.length > 0
      ? req.query.date
      : new Date().toISOString().slice(0, 10);

  const scopedBranch = resolveRequestBranchFilter(req);
  const branchRef =
    context.scopeType === "head_office"
      ? branchIdParam && branchIdParam !== "all"
        ? branchIdParam
        : scopedBranch ?? ""
      : context.branchId || branchIdParam;

  try {
    const resolvedBranchId = branchRef
      ? await resolveBranchId(context.tenantId, branchRef)
      : undefined;
    const data = await getBranchCounterBootstrap(context.tenantId, {
      branchId: resolvedBranchId || undefined,
      date: dateParam,
      cashierUserId: context.userId,
      includePending: context.role === "admin" || context.role === "coordinator",
      minimal: req.query.minimal === "true" || req.query.minimal === "1",
      hot: req.query.hot === "true" || req.query.hot === "1"
    });
    res.json(data);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load branch counter data"
    });
  }
});

transactionsRouter.post(
  "/",
  requirePermission("transactions.read"),
  requireIdempotencyKey,
  requireTransactionStepUp,
  validateBody(createTransactionInputSchema),
  async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const type = req.body?.type;
  const canPost =
    (type === "daily_susu" && context.permissions.includes("transactions.create.daily_susu")) ||
    (type === "deposit" &&
      (context.permissions.includes("transactions.create.deposit") ||
        context.permissions.includes("agency.deposits.record"))) ||
    (type === "withdrawal" && context.permissions.includes("transactions.create.withdrawal"));

  if (!canPost) {
    res.status(403).json({ error: PERMISSION_DENIED_MESSAGE });
    return;
  }

  try {
    const customerId = typeof req.body?.customerId === "string" ? req.body.customerId : "";
    const balanceBefore = customerId
      ? await computeCustomerBalance(context.tenantId, customerId).catch(() => null)
      : null;
    const transaction = await createTransaction(context, req.body);
    const balanceAfter = customerId
      ? await computeCustomerBalance(context.tenantId, customerId).catch(() => null)
      : null;
    setRequestAuditContext(req, {
      entityType: "transaction",
      entityId: transaction.id,
      action:
        transaction.type === "withdrawal"
          ? "Posted customer withdrawal"
          : transaction.type === "daily_susu"
            ? "Posted daily Susu collection"
            : "Posted customer deposit",
      before:
        balanceBefore != null
          ? { customerId: transaction.customerId, balance: balanceBefore }
          : null,
      after: {
        transactionId: transaction.id,
        customerId: transaction.customerId,
        type: transaction.type,
        amount: transaction.amount,
        balance: balanceAfter,
        transactionBranchId: transaction.transactionBranchId,
        homeBranchId: transaction.homeBranchId
      },
      metadata: {
        customerIdentityVerified: Boolean(req.body?.customerIdentityVerified),
        notes: transaction.notes ?? null
      }
    });
    res.status(201).json(transaction);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Invalid transaction" });
  }
  }
);

transactionsRouter.get("/branch-counter-statement", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchIdParam = typeof req.query.branchId === "string" ? req.query.branchId : "";
  const dateParam =
    typeof req.query.date === "string" && req.query.date.length > 0
      ? req.query.date
      : new Date().toISOString().slice(0, 10);

  const branchId =
    context.scopeType === "head_office"
      ? branchIdParam || context.branchId || ""
      : context.branchId || branchIdParam;

  if (!branchId) {
    res.status(400).json({ error: "Select a branch for the daily statement" });
    return;
  }

  try {
    const lines = await listBranchCounterStatement(context.tenantId, branchId, dateParam);
    res.json({
      lines,
      summary: summarizeBranchCounterStatement(lines, dateParam, branchId)
    });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load branch counter statement"
    });
  }
});

transactionsRouter.get("/branch-float/me", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const branchId = typeof req.query.branchId === "string" ? req.query.branchId : undefined;
  const businessDate = typeof req.query.date === "string" ? req.query.date : undefined;
  try {
    const session = await getMyBranchFloatSession(
      {
        tenantId: context.tenantId,
        userId: context.userId,
        role: context.role,
        scopeType: context.scopeType as "head_office" | "branch",
        branchId: context.branchId
      },
      { branchId, businessDate }
    );
    res.json({ session });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load float session"
    });
  }
});

transactionsRouter.post("/branch-float/request", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const session = await requestBranchFloat(
      {
        tenantId: context.tenantId,
        userId: context.userId,
        role: context.role,
        scopeType: context.scopeType as "head_office" | "branch",
        branchId: context.branchId
      },
      {
        branchId: String(req.body?.branchId ?? ""),
        requestedAmount: Number(req.body?.requestedAmount ?? 0),
        requestedInitialCash:
          req.body?.requestedInitialCash != null
            ? Number(req.body.requestedInitialCash)
            : undefined,
        note: typeof req.body?.note === "string" ? req.body.note : undefined,
        businessDate: typeof req.body?.businessDate === "string" ? req.body.businessDate : undefined
      }
    );
    res.status(201).json({ session });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to request float"
    });
  }
});

transactionsRouter.post(
  "/branch-float/:sessionId/allocate",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    try {
      const before = await getBranchFloatSessionById(context.tenantId, sessionId).catch(() => null);
      const session = await allocateBranchFloat(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        sessionId,
        {
          openingFloat: Number(req.body?.openingFloat ?? 0),
          initialCash:
            req.body?.initialCash != null ? Number(req.body.initialCash) : undefined
        }
      );
      setRequestAuditContext(req, {
        entityType: "branch_float",
        entityId: session.id,
        action: before?.status === "open" ? "Approved extra float for till" : "Opened teller till float",
        before: floatAuditSnapshot(before),
        after: floatAuditSnapshot(session)
      });
      res.json({ session });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to allocate float"
      });
    }
  }
);

transactionsRouter.post("/branch-float/push", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const session = await pushBranchFloat(
      {
        tenantId: context.tenantId,
        userId: context.userId,
        role: context.role,
        scopeType: context.scopeType as "head_office" | "branch",
        branchId: context.branchId
      },
      {
        branchId: String(req.body?.branchId ?? ""),
        cashierUserId: String(req.body?.cashierUserId ?? ""),
        openingFloat: Number(req.body?.openingFloat ?? 0),
        initialCash:
          req.body?.initialCash != null ? Number(req.body.initialCash) : undefined,
        businessDate: typeof req.body?.businessDate === "string" ? req.body.businessDate : undefined
      }
    );
    res.status(201).json({ session });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to push float"
    });
  }
});

transactionsRouter.get("/branch-float/sessions", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "admin" && context.role !== "coordinator") {
    res.status(403).json({ error: PERMISSION_DENIED_MESSAGE });
    return;
  }
  const businessDate = typeof req.query.date === "string" ? req.query.date : undefined;
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const includePriorOpen =
    req.query.includePriorOpen === "true" || req.query.includePriorOpen === "1";
  try {
    res.json({
      sessions: await listBranchFloatSessions(context.tenantId, {
        businessDate,
        status: status as FloatSessionStatus | undefined,
        includePriorOpen
      })
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to list float sessions"
    });
  }
});

transactionsRouter.get("/branch-float/pending", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "admin" && context.role !== "coordinator") {
    res.status(403).json({ error: PERMISSION_DENIED_MESSAGE });
    return;
  }
  try {
    res.json({ sessions: await listPendingFloatRequests(context.tenantId) });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to list pending floats"
    });
  }
});

transactionsRouter.post(
  "/branch-float/:sessionId/close",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    try {
      const before = await getBranchFloatSessionById(context.tenantId, sessionId).catch(() => null);
      const session = await closeBranchFloat(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        sessionId,
        {
          actualClosing: Number(req.body?.actualClosing ?? 0),
          varianceNote: typeof req.body?.varianceNote === "string" ? req.body.varianceNote : undefined,
          calloverCheckedTxIds: Array.isArray(req.body?.calloverCheckedTxIds)
            ? req.body.calloverCheckedTxIds.filter((id: unknown): id is string => typeof id === "string")
            : undefined,
          calloverConfirmed: req.body?.calloverConfirmed === true
        }
      );
      setRequestAuditContext(req, {
        entityType: "branch_float",
        entityId: session.id,
        action: "Closed teller till after call-over",
        before: floatAuditSnapshot(before),
        after: floatAuditSnapshot(session)
      });
      res.json({ session });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to close float"
      });
    }
  }
);

transactionsRouter.post(
  "/branch-float/:sessionId/settle",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    try {
      const before = await getBranchFloatSessionById(context.tenantId, sessionId).catch(() => null);
      const session = await settleBranchFloat(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        sessionId
      );
      setRequestAuditContext(req, {
        entityType: "branch_float",
        entityId: session.id,
        action: "Settled closed teller till",
        before: floatAuditSnapshot(before),
        after: floatAuditSnapshot(session)
      });
      res.json({ session });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to settle float"
      });
    }
  }
);

transactionsRouter.post(
  "/branch-float/:sessionId/extra-cash",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    try {
      const session = await collectExtraCash(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        sessionId,
        {
          amount: Number(req.body?.amount ?? 0),
          note: typeof req.body?.note === "string" ? req.body.note : undefined
        }
      );
      res.json({ session });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to collect extra cash"
      });
    }
  }
);

transactionsRouter.post(
  "/branch-float/:sessionId/extra-cash/approve",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    try {
      const session = await approveExtraCash(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        sessionId,
        {
          amount: req.body?.amount != null ? Number(req.body.amount) : undefined
        }
      );
      res.json({ session });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to approve extra cash"
      });
    }
  }
);

transactionsRouter.post(
  "/branch-float/:sessionId/expense",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    try {
      const session = await recordTillExpense(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        sessionId,
        {
          amount: Number(req.body?.amount ?? 0),
          note: typeof req.body?.note === "string" ? req.body.note : undefined
        }
      );
      res.json({ session });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to record expense"
      });
    }
  }
);

transactionsRouter.post(
  "/branch-float/:sessionId/expense/approve",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = Array.isArray(req.params.sessionId) ? req.params.sessionId[0] : req.params.sessionId;
    try {
      const session = await approveTillExpense(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        sessionId,
        {
          amount: req.body?.amount != null ? Number(req.body.amount) : undefined
        }
      );
      res.json({ session });
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to approve expense"
      });
    }
  }
);

transactionsRouter.get("/till-cash-variances", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "admin" && context.role !== "coordinator") {
    res.status(403).json({ error: PERMISSION_DENIED_MESSAGE });
    return;
  }
  try {
    const cases = await listTellerTillCashVariances(
      {
        tenantId: context.tenantId,
        userId: context.userId,
        role: context.role,
        branchId: context.branchId
      },
      {
        status: (typeof req.query.status === "string" ? req.query.status : "open") as "open" | "all",
        cashierUserId:
          typeof req.query.cashierUserId === "string" ? req.query.cashierUserId : undefined,
        varianceType:
          req.query.varianceType === "shortage" || req.query.varianceType === "overage"
            ? req.query.varianceType
            : undefined,
        fromDate: typeof req.query.fromDate === "string" ? req.query.fromDate : undefined,
        toDate: typeof req.query.toDate === "string" ? req.query.toDate : undefined
      }
    );
    res.json(cases);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to list till cash variances"
    });
  }
});

transactionsRouter.post(
  "/till-cash-variances/:varianceId/settle",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const varianceId = Array.isArray(req.params.varianceId)
      ? req.params.varianceId[0]
      : req.params.varianceId;
    try {
      const updated = await settleTellerTillCashVariance(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          branchId: context.branchId
        },
        varianceId,
        {
          amount: Number(req.body?.amount ?? 0),
          method: req.body?.method,
          notes: typeof req.body?.notes === "string" ? req.body.notes : undefined
        }
      );
      res.json(updated);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to settle till variance"
      });
    }
  }
);

function reversalErrorStatus(error: unknown): number {
  if (error instanceof BranchAccessError) {
    return 403;
  }
  if (error instanceof Error && /only an? admin/i.test(error.message)) {
    return 403;
  }
  return 400;
}

transactionsRouter.get("/susu-reversals", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const branchId = resolveRequestBranchFilter(req);
    res.json(await listSusuReversals(context, branchId));
  } catch (error) {
    res.status(reversalErrorStatus(error)).json({
      error: error instanceof Error ? error.message : "Failed to load susu reversals"
    });
  }
});

transactionsRouter.get("/:transactionId/susu-collection", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const transactionId = String(req.params.transactionId);
    res.json(await getSusuCollectionDetail(context, transactionId));
  } catch (error) {
    res.status(reversalErrorStatus(error)).json({
      error: error instanceof Error ? error.message : "Failed to load susu collection"
    });
  }
});

transactionsRouter.post(
  "/:transactionId/reverse",
  requirePermission("transactions.reverse.daily_susu"),
  requireIdempotencyKey,
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    try {
      const transactionId = String(req.params.transactionId);
      const beforeDetail = await getSusuCollectionDetail(context, transactionId).catch(() => null);
      const detail = await reverseSusuCollection(context, transactionId, req.body);
      setRequestAuditContext(req, {
        entityType: "susu_reversal",
        entityId: detail.reversalTransactionId ?? transactionId,
        action: "Reversed Susu collection",
        before: beforeDetail
          ? {
              status: beforeDetail.status,
              transactionId: beforeDetail.transactionId,
              customerId: beforeDetail.customerId,
              customerName: beforeDetail.customerName,
              amount: beforeDetail.amount
            }
          : { status: "posted", transactionId },
        after: {
          status: detail.status,
          transactionId: detail.transactionId,
          reversalTransactionId: detail.reversalTransactionId ?? null,
          reversalReference: detail.reversalReference ?? null,
          reversalReason: detail.reversalReason ?? null,
          reversedAt: detail.reversedAt ?? null,
          amount: detail.amount
        },
        metadata: {
          customerId: detail.customerId,
          customerName: detail.customerName
        }
      });
      res.status(201).json(detail);
    } catch (error) {
      res.status(reversalErrorStatus(error)).json({
        error: error instanceof Error ? error.message : "Failed to reverse susu collection"
      });
    }
  }
);

transactionsRouter.get("/", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    res.json(
      await listTransactions(context.tenantId, {
        branchId: resolveRequestBranchFilter(req)
      })
    );
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Failed to fetch transactions" });
  }
});
