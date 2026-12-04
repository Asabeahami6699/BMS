import { requestBalanceDisclosureSchema, requestCustomerApprovalSchema } from "@bms/shared";
import { Router, type Request, type Response } from "express";
import { momoLookupRateLimit } from "../middleware/rateLimit.js";
import { requirePermission } from "../middleware/requirePermission.js";
import { validateBody } from "../middleware/validateBody.js";
import { resolveGhanaMomoAccountName } from "../services/momoLookupService.js";
import {
  listAgentBalanceDisclosures,
  listAgentWithdrawalActivity,
  markAgentWithdrawalDelivered,
  markAgentWithdrawalsDeliveredBulk,
  requestCustomerApproval,
  requestCustomerBalanceDisclosure
} from "../services/balanceDisclosureService.js";
import { submitCalloverReport } from "../services/calloverReportService.js";
import {
  addCollectionBatchLine,
  submitCollectionBatchForApproval,
  uncollectCustomerFromDraftBatch
} from "../services/collectionBatchService.js";
import { listMyCashVariances } from "../services/cashVarianceService.js";
import { resolveRequestBranchFilter } from "../middleware/branchScope.js";
import { setRequestAuditContext } from "../services/auditService.js";
import {
  getMobilizerAuditCustomerBalances,
  getMobilizerFieldAuditSummary,
  recordMobilizerFieldAudit
} from "../services/mobilizerFieldAuditService.js";
import { getMobilizerActivityReport } from "../services/mobilizerActivityService.js";
import { listZeroCollectionFieldAgentsToday } from "../services/susuRiskAlertsService.js";
import {
  getFieldAgentDashboard,
  getFieldAgentTodayCollections
} from "../services/fieldAgentService.js";

export const fieldAgentsRouter = Router();

fieldAgentsRouter.get("/me/dashboard", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  try {
    const dashboard = await getFieldAgentDashboard(
      {
        userId: context.userId,
        tenantId: context.tenantId,
        role: context.role,
        email: context.email,
        fullName: context.fullName,
        branchId: context.branchId,
        tenantName: context.tenantName
      },
      { includePayroll: context.permissions.includes("payroll.read") }
    );
    res.json(dashboard);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load agent dashboard"
    });
  }
});

fieldAgentsRouter.get("/me/collections/today", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  try {
    const collections = await getFieldAgentTodayCollections({
      userId: context.userId,
      tenantId: context.tenantId,
      role: context.role
    });
    res.json(collections);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load today's collections"
    });
  }
});

fieldAgentsRouter.get("/me/cash-variances", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  const status = req.query.status === "all" ? "all" : "open";

  try {
    const summary = await listMyCashVariances(
      { tenantId: context.tenantId, userId: context.userId },
      { status }
    );
    res.json(summary);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load cash variances"
    });
  }
});

fieldAgentsRouter.get("/me/balance-disclosures", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  try {
    res.json(await listAgentBalanceDisclosures(context.tenantId, context.userId));
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load balance disclosures"
    });
  }
});

fieldAgentsRouter.get("/me/withdrawal-activity", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  try {
    res.json(await listAgentWithdrawalActivity(context.tenantId, context.userId));
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load withdrawal activity"
    });
  }
});

fieldAgentsRouter.post("/me/withdrawals/delivered-bulk", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }
  const ids = Array.isArray(req.body?.disclosureIds)
    ? (req.body.disclosureIds as unknown[]).filter((id): id is string => typeof id === "string")
    : undefined;
  try {
    res.json(await markAgentWithdrawalsDeliveredBulk(context.tenantId, context.userId, ids));
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not confirm deliveries"
    });
  }
});

fieldAgentsRouter.post(
  "/me/withdrawals/:disclosureId/delivered",
  requirePermission("customers.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (context.role !== "field_agent") {
      res.status(403).json({ error: "Field agent access only" });
      return;
    }
    const disclosureId = Array.isArray(req.params.disclosureId)
      ? req.params.disclosureId[0]
      : req.params.disclosureId;
    try {
      res.json(await markAgentWithdrawalDelivered(context.tenantId, context.userId, disclosureId));
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Could not confirm delivery"
      });
    }
  }
);

async function handleCustomerRequest(req: Request, res: Response): Promise<void> {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  const requestType = req.body?.type === "withdrawal" ? "withdrawal" : "balance";
  if (
    requestType === "withdrawal" &&
    !context.permissions.includes("field_agent.withdrawals.request")
  ) {
    res.status(403).json({
      error: "Field agent withdrawal requests are disabled by your company admin."
    });
    return;
  }
  if (
    requestType === "balance" &&
    !context.permissions.includes("field_agent.balance.request")
  ) {
    res.status(403).json({
      error: "Customer balance disclosure requests are disabled by your company admin."
    });
    return;
  }

  const customerId = Array.isArray(req.params.customerId)
    ? req.params.customerId[0]
    : req.params.customerId;

  try {
    const disclosure = await requestCustomerApproval(
      context.tenantId,
      context.userId,
      customerId,
      req.body
    );
    res.status(201).json(disclosure);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to submit request"
    });
  }
}

fieldAgentsRouter.post(
  "/me/customers/:customerId/customer-request",
  requirePermission("customers.read"),
  validateBody(requestCustomerApprovalSchema),
  handleCustomerRequest
);

fieldAgentsRouter.post(
  "/me/customers/:customerId/balance-request",
  requirePermission("customers.read"),
  validateBody(requestBalanceDisclosureSchema),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (context.role !== "field_agent") {
      res.status(403).json({ error: "Field agent access only" });
      return;
    }
    if (!context.permissions.includes("field_agent.balance.request")) {
      res.status(403).json({
        error: "Customer balance disclosure requests are disabled by your company admin."
      });
      return;
    }
    const customerId = Array.isArray(req.params.customerId)
      ? req.params.customerId[0]
      : req.params.customerId;
    try {
      const disclosure = await requestCustomerBalanceDisclosure(
        context.tenantId,
        context.userId,
        customerId,
        { type: "balance", reason: req.body.reason }
      );
      res.status(201).json(disclosure);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to request balance"
      });
    }
  }
);

fieldAgentsRouter.post("/me/collection-batches/lines", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  try {
    const collections = await addCollectionBatchLine(
      {
        tenantId: context.tenantId,
        userId: context.userId,
        role: context.role,
        branchId: context.branchId
      },
      req.body
    );
    res.status(201).json(collections);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to record collection"
    });
  }
});

fieldAgentsRouter.delete(
  "/me/collection-batches/customers/:customerId",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (context.role !== "field_agent") {
      res.status(403).json({ error: "Field agent access only" });
      return;
    }

    const customerId = Array.isArray(req.params.customerId)
      ? req.params.customerId[0]
      : req.params.customerId;
    try {
      const collections = await uncollectCustomerFromDraftBatch(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          branchId: context.branchId
        },
        customerId
      );
      res.json(collections);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to uncollect customer"
      });
    }
  }
);

fieldAgentsRouter.post(
  "/me/collection-batches/submit-for-approval",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (context.role !== "field_agent") {
      res.status(403).json({ error: "Field agent access only" });
      return;
    }

    try {
      const result = await submitCollectionBatchForApproval(
        {
          tenantId: context.tenantId,
          userId: context.userId,
          role: context.role,
          branchId: context.branchId
        },
        req.body
      );
      res.status(201).json(result);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to submit for approval"
      });
    }
  }
);

fieldAgentsRouter.post("/me/callover/report", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (context.role !== "field_agent") {
    res.status(403).json({ error: "Field agent access only" });
    return;
  }

  try {
    const result = await submitCalloverReport(context.tenantId, context.userId, req.body, {
      notifyOnDifferences: true
    });
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to submit call-over report"
    });
  }
});

fieldAgentsRouter.get(
  "/zero-collection-today",
  requirePermission("customers.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (context.role === "field_agent") {
      res.status(403).json({ error: "Office access only" });
      return;
    }
    const branchId = resolveRequestBranchFilter(req);
    const businessDate =
      typeof req.query.businessDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.businessDate)
        ? req.query.businessDate
        : undefined;
    try {
      const rows = await listZeroCollectionFieldAgentsToday(context.tenantId, {
        branchId,
        businessDate
      });
      res.json(rows);
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : "Failed to load zero-collection agent alerts"
      });
    }
  }
);

fieldAgentsRouter.get(
  "/momo/resolve",
  requirePermission("customers.read"),
  momoLookupRateLimit,
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const phone = typeof req.query.phone === "string" ? req.query.phone : "";
    const network = typeof req.query.network === "string" ? req.query.network : undefined;

    try {
      const result = await resolveGhanaMomoAccountName({ phone, network });
      res.json(result);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to verify MoMo number"
      });
    }
  }
);

fieldAgentsRouter.get(
  "/mobilizer-activity",
  requirePermission("customers.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (
      context.role !== "admin" &&
      context.role !== "coordinator" &&
      context.role !== "auditor" &&
      context.role !== "accountant" &&
      context.role !== "super_admin"
    ) {
      res.status(403).json({
        error: "Admin, coordinator, auditor, or accountant access required"
      });
      return;
    }

    const branchId = resolveRequestBranchFilter(req);
    try {
      const report = await getMobilizerActivityReport(
        context.tenantId,
        {
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        {
          period: typeof req.query.period === "string" ? req.query.period : undefined,
          date: typeof req.query.date === "string" ? req.query.date : undefined,
          from: typeof req.query.from === "string" ? req.query.from : undefined,
          to: typeof req.query.to === "string" ? req.query.to : undefined,
          branchId,
          agentId: typeof req.query.agentId === "string" ? req.query.agentId : undefined,
          activityType:
            typeof req.query.activityType === "string" ? req.query.activityType : undefined,
          limit: typeof req.query.limit === "string" ? Number(req.query.limit) : undefined
        }
      );
      res.json(report);
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error ? error.message : "Failed to load mobilizer activity report"
      });
    }
  }
);

fieldAgentsRouter.get(
  "/mobilizer-audits",
  requirePermission("customers.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (
      context.role !== "coordinator" &&
      context.role !== "admin" &&
      context.role !== "auditor" &&
      context.role !== "super_admin"
    ) {
      res.status(403).json({ error: "Coordinator, admin, or auditor access required" });
      return;
    }

    const branchId = resolveRequestBranchFilter(req);
    try {
      const summary = await getMobilizerFieldAuditSummary(
        context.tenantId,
        {
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        branchId
      );
      res.json(summary);
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : "Failed to load mobilizer field audits"
      });
    }
  }
);

fieldAgentsRouter.post(
  "/mobilizer-audits",
  requirePermission("customers.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (
      context.role !== "coordinator" &&
      context.role !== "admin" &&
      context.role !== "auditor" &&
      context.role !== "super_admin"
    ) {
      res.status(403).json({ error: "Only coordinators, admins, or auditors can log field audits" });
      return;
    }

    try {
      const result = await recordMobilizerFieldAudit(
        context.tenantId,
        {
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        req.body
      );
      setRequestAuditContext(req, {
        entityType: "mobilizer_field_audit",
        entityId: result.record.id,
        action: result.record.discrepancyFound
          ? `Logged mobilizer field audit with DISCREPANCY (${result.record.agentName})`
          : `Logged mobilizer field audit (${result.record.agentName})`,
        before: null,
        after: {
          agentUserId: result.record.agentUserId,
          agentName: result.record.agentName,
          auditDate: result.record.auditDate,
          customersVerified: result.record.customersVerified,
          passbooksChecked: result.record.passbooksChecked,
          discrepancyFound: result.record.discrepancyFound,
          notes: result.record.notes
        },
        metadata: {
          highRisk: result.record.discrepancyFound,
          securityCategory: "mobilizer_field_audit"
        }
      });
      res.status(201).json(result);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to save mobilizer field audit"
      });
    }
  }
);

fieldAgentsRouter.get(
  "/mobilizer-audits/:agentUserId/balances",
  requirePermission("customers.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context || context.tenantId === "platform") {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    if (
      context.role !== "coordinator" &&
      context.role !== "admin" &&
      context.role !== "auditor" &&
      context.role !== "super_admin"
    ) {
      res.status(403).json({ error: "Coordinator, admin, or auditor access required" });
      return;
    }

    const agentUserId = String(req.params.agentUserId ?? "").trim();
    const branchId = resolveRequestBranchFilter(req);
    try {
      const payload = await getMobilizerAuditCustomerBalances(
        context.tenantId,
        {
          userId: context.userId,
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        agentUserId,
        branchId
      );
      res.json(payload);
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error ? error.message : "Failed to load mobilizer customer balances"
      });
    }
  }
);
