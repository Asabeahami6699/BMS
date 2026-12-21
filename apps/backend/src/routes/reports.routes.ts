import { Router } from "express";
import { requirePermission } from "../middleware/requirePermission.js";
import {
  getAccountCreationSummary,
  getAgentPerformance,
  getBranchBreakdown,
  getBranchPerformanceSummary
} from "../services/analyticsService.js";
import { getCoordinatorBootstrap } from "../services/coordinatorBootstrapService.js";
import { getGroupSavingsBootstrap } from "../services/groupSavingsBootstrapService.js";
import { getPerformanceBootstrap } from "../services/performanceBootstrapService.js";
import { getWithdrawalsBootstrap } from "../services/withdrawalsBootstrapService.js";
import { getReportsAnalyticsBootstrap } from "../services/reportsAnalyticsBootstrapService.js";
import { listFieldWithdrawalFulfillment } from "../services/fieldWithdrawalFulfillmentService.js";
import {
  getSusuClosingBalance,
  saveSusuClosingRecord
} from "../services/susuClosingBalanceService.js";
import {
  createBranchCapitalEntry,
  getBranchCapitalSummary,
  voidBranchCapitalEntry
} from "../services/branchCapitalService.js";

import { resolveRequestBranchFilter } from "../middleware/branchScope.js";
import { listBranches } from "../services/branchService.js";
import { setRequestAuditContext } from "../services/auditService.js";

export const reportsRouter = Router();

reportsRouter.get("/analytics-bootstrap", requirePermission("reports.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchFilter = resolveRequestBranchFilter(req);
  const fromDate = typeof req.query.fromDate === "string" ? req.query.fromDate : undefined;
  const toDate = typeof req.query.toDate === "string" ? req.query.toDate : undefined;
  try {
    res.json(
      await getReportsAnalyticsBootstrap(
        context.tenantId,
        {
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        branchFilter,
        { fromDate, toDate }
      )
    );
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load reports analytics"
    });
  }
});

reportsRouter.get("/withdrawals-bootstrap", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchFilter = resolveRequestBranchFilter(req);
  try {
    res.json(
      await getWithdrawalsBootstrap(
        context.tenantId,
        {
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId,
          userId: context.userId
        },
        { branchId: branchFilter }
      )
    );
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load withdrawals bootstrap"
    });
  }
});

reportsRouter.get("/group-savings-bootstrap", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchFilter = resolveRequestBranchFilter(req);
  try {
    res.json(
      await getGroupSavingsBootstrap(
        context.tenantId,
        {
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        branchFilter
      )
    );
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load group savings bootstrap"
    });
  }
});

reportsRouter.get("/performance-bootstrap", requirePermission("reports.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchFilter = resolveRequestBranchFilter(req);
  try {
    res.json(
      await getPerformanceBootstrap(
        context.tenantId,
        {
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        branchFilter
      )
    );
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load performance bootstrap"
    });
  }
});

reportsRouter.get("/coordinator-bootstrap", requirePermission("reports.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchFilter = resolveRequestBranchFilter(req);
  try {
    const data = await getCoordinatorBootstrap(
      context.tenantId,
      {
        role: context.role,
        scopeType: context.scopeType as "head_office" | "branch",
        branchId: context.branchId
      },
      branchFilter
    );
    res.json(data);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load coordinator bootstrap"
    });
  }
});

function csvSafeCell(value: string | number): string {
  const raw = String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function toCsv(headers: string[], rows: Array<Array<string | number>>): string {
  const headerLine = headers.join(",");
  const body = rows
    .map((row) =>
      row
        .map(csvSafeCell)
        .join(",")
    )
    .join("\n");
  return `${headerLine}\n${body}`;
}

reportsRouter.get("/summary", requirePermission("reports.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchIdFilter = resolveRequestBranchFilter(req);
  try {
    const summary = await getBranchPerformanceSummary(context.tenantId, {
      role: context.role,
      scopeType: context.scopeType,
      branchId: context.branchId,
      filterBranchId: branchIdFilter
    });
    res.json(summary);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Failed to build summary report" });
  }
});

reportsRouter.get("/agents", requirePermission("reports.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchIdFilter = resolveRequestBranchFilter(req);
  try {
    const result = await getAgentPerformance(context.tenantId, {
      role: context.role,
      scopeType: context.scopeType,
      branchId: context.branchId,
      filterBranchId: branchIdFilter
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Failed to build agent report" });
  }
});

reportsRouter.get("/branches", requirePermission("reports.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchIdFilter = resolveRequestBranchFilter(req);
  try {
    const result = await getBranchBreakdown(context.tenantId, {
      role: context.role,
      scopeType: context.scopeType,
      branchId: context.branchId,
      filterBranchId: branchIdFilter
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Failed to build branch report" });
  }
});

reportsRouter.get("/export.csv", requirePermission("reports.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchIdFilter = resolveRequestBranchFilter(req);
  const fromDate = typeof req.query.fromDate === "string" ? req.query.fromDate : undefined;
  const toDate = typeof req.query.toDate === "string" ? req.query.toDate : undefined;
  const period = typeof req.query.period === "string" ? req.query.period : undefined;
  const scope = {
    role: context.role,
    scopeType: context.scopeType,
    branchId: context.branchId,
    filterBranchId: branchIdFilter,
    fromDate,
    toDate
  };
  try {
    const [summary, agents, branches, branchDirectory, accountCreations] = await Promise.all([
      getBranchPerformanceSummary(context.tenantId, scope),
      getAgentPerformance(context.tenantId, scope),
      getBranchBreakdown(context.tenantId, scope),
      listBranches(context.tenantId).catch(() => []),
      getAccountCreationSummary(context.tenantId, scope)
    ]);
    const createdByBranch = new Map(
      accountCreations.byBranch.map((row) => [row.branchId, row.accountsCreated])
    );
    const branchRows = branches.map((branch) => ({
      ...branch,
      accountsCreated: createdByBranch.get(branch.branchId) ?? 0
    }));
    for (const row of accountCreations.byBranch) {
      if (!branchRows.some((branch) => branch.branchId === row.branchId)) {
        branchRows.push({
          branchId: row.branchId,
          totalAmount: 0,
          transactionCount: 0,
          depositAmount: 0,
          withdrawalAmount: 0,
          dailySusuAmount: 0,
          accountsCreated: row.accountsCreated
        });
      }
    }
    const branchNameById = new Map(
      branchDirectory.map((branch) => [branch.id, `${branch.name} (${branch.code})`])
    );

    const csv = toCsv(
      [
        "section",
        "key",
        "value",
        "branch",
        "agent_id",
        "transactions",
        "deposits",
        "withdrawals",
        "daily_susu",
        "accounts_created"
      ],
      [
        ["period", "label", period ?? "", "", "", "", "", "", "", ""],
        ["period", "fromDate", fromDate ?? "", "", "", "", "", "", "", ""],
        ["period", "toDate", toDate ?? "", "", "", "", "", "", "", ""],
        ["period", "branchId", branchIdFilter ?? "", "", "", "", "", "", "", ""],
        ["summary", "totalTransactions", summary.totalTransactions, "", "", "", "", "", "", ""],
        ["summary", "totalDeposits", summary.totalDeposits, "", "", "", "", "", "", ""],
        ["summary", "totalWithdrawals", summary.totalWithdrawals, "", "", "", "", "", "", ""],
        ["summary", "totalDailySusu", summary.totalDailySusu, "", "", "", "", "", "", ""],
        ["summary", "accountsCreated", accountCreations.total, "", "", "", "", "", "", accountCreations.total],
        ...branchRows.map((b) => [
          "branch",
          "totalAmount",
          b.totalAmount,
          branchNameById.get(b.branchId) ?? "",
          "",
          b.transactionCount,
          b.depositAmount,
          b.withdrawalAmount,
          b.dailySusuAmount,
          b.accountsCreated
        ]),
        ...agents.map((a) => [
          "agent",
          "totalCollections",
          a.totalCollections,
          "",
          a.fieldAgentId,
          a.dailySusuCount + a.depositCount + a.withdrawalCount,
          "",
          "",
          "",
          ""
        ])
      ]
    );

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    const stamp = [period, fromDate, toDate].filter(Boolean).join("-") || "reports";
    res.setHeader("Content-Disposition", `attachment; filename=branch-activity-${stamp}.csv`);
    res.status(200).send(csv);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Failed to export reports CSV" });
  }
});

reportsRouter.get(
  "/field-withdrawal-fulfillment",
  requirePermission("agency.withdrawals.approve"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const branchFilter = resolveRequestBranchFilter(req);
    const businessDate =
      typeof req.query.date === "string" ? req.query.date : undefined;
    const fieldAgentId =
      typeof req.query.fieldAgentId === "string" ? req.query.fieldAgentId : undefined;

    try {
      res.json(
        await listFieldWithdrawalFulfillment(
          context.tenantId,
          {
            role: context.role,
            scopeType: context.scopeType as "head_office" | "branch",
            branchId: context.branchId,
            filterBranchId: branchFilter
          },
          { businessDate, fieldAgentId, branchId: branchFilter }
        )
      );
    } catch (error) {
      res.status(500).json({
        error:
          error instanceof Error ? error.message : "Failed to load field withdrawal fulfillment"
      });
    }
  }
);

reportsRouter.get("/susu-closing-balance", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchId = typeof req.query.branchId === "string" ? req.query.branchId : "";
  const businessDate =
    typeof req.query.date === "string" ? req.query.date : new Date().toISOString().slice(0, 10);

  try {
    res.json(
      await getSusuClosingBalance(
        context.tenantId,
        {
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        branchId,
        businessDate
      )
    );
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load susu closing balance"
    });
  }
});

reportsRouter.put("/susu-closing-balance", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const body = req.body as {
    branchId?: string;
    businessDate?: string;
    openingVault?: number;
    cashToBank?: number;
    cashFromBank?: number;
    closingVaultCounted?: number | null;
    initialCash?: number;
    susuExpenses?: number;
    notes?: string;
  };

  if (!body.branchId || !body.businessDate) {
    res.status(400).json({ error: "branchId and businessDate are required" });
    return;
  }

  try {
    const before = await getSusuClosingBalance(
      context.tenantId,
      {
        role: context.role,
        scopeType: context.scopeType as "head_office" | "branch",
        branchId: context.branchId
      },
      body.branchId,
      body.businessDate
    ).catch(() => null);
    const saved = await saveSusuClosingRecord(
      context.tenantId,
      {
        role: context.role,
        scopeType: context.scopeType as "head_office" | "branch",
        branchId: context.branchId,
        userId: context.userId
      },
      {
        branchId: body.branchId,
        businessDate: body.businessDate,
        openingVault: Number(body.openingVault ?? body.initialCash ?? 0),
        cashToBank: Number(body.cashToBank ?? 0),
        cashFromBank: Number(body.cashFromBank ?? 0),
        closingVaultCounted:
          body.closingVaultCounted === null || body.closingVaultCounted === undefined
            ? null
            : Number(body.closingVaultCounted),
        initialCash:
          body.initialCash != null ? Number(body.initialCash) : undefined,
        susuExpenses: Number(body.susuExpenses ?? 0),
        notes: body.notes
      }
    );
    setRequestAuditContext(req, {
      entityType: "susu_closing",
      entityId: `${body.branchId}:${body.businessDate}`,
      action: "Saved branch vault EOD closing balance",
      before: before
        ? {
            openingVault: before.openingVault,
            cashToBank: before.cashToBank,
            cashFromBank: before.cashFromBank,
            susuExpenses: before.susuExpenses,
            closingVaultCounted: before.closingVaultCounted,
            vaultCountVariance: before.vaultCountVariance
          }
        : null,
      after: {
        openingVault: saved.openingVault,
        cashToBank: saved.cashToBank,
        cashFromBank: saved.cashFromBank,
        susuExpenses: saved.susuExpenses,
        closingVaultCounted: saved.closingVaultCounted,
        vaultCountVariance: saved.vaultCountVariance,
        expectedClosingVault: saved.expectedClosingVault
      },
      metadata: {
        branchId: body.branchId,
        businessDate: body.businessDate,
        notes: body.notes ?? null
      }
    });
    res.json(saved);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to save susu closing record"
    });
  }
});

reportsRouter.get("/branch-capital", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchId = typeof req.query.branchId === "string" ? req.query.branchId : undefined;
  const businessDate = typeof req.query.date === "string" ? req.query.date : undefined;

  try {
    res.json(
      await getBranchCapitalSummary(
        context.tenantId,
        {
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId
        },
        { branchId, businessDate }
      )
    );
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load business capital summary"
    });
  }
});

reportsRouter.post("/branch-capital", requirePermission("transactions.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const created = await createBranchCapitalEntry(
      context.tenantId,
      {
        role: context.role,
        scopeType: context.scopeType as "head_office" | "branch",
        branchId: context.branchId,
        userId: context.userId
      },
      req.body
    );
    setRequestAuditContext(req, {
      entityType: "branch_capital",
      entityId: created.id,
      action:
        created.entryType === "drawing"
          ? `Recorded Owner Drawing (GHS ${created.amount.toFixed(2)})`
          : `Added Business Capital (GHS ${created.amount.toFixed(2)})`,
      before: null,
      after: {
        entryType: created.entryType,
        amount: created.amount,
        branchId: created.branchId,
        businessDate: created.businessDate,
        source: created.source ?? null,
        reference: created.reference ?? null,
        notes: created.notes ?? null
      },
      metadata: {
        highRisk: created.entryType === "drawing",
        securityCategory: created.entryType === "drawing" ? "owner_drawing" : "business_capital"
      }
    });
    res.status(201).json(created);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to record business capital entry"
    });
  }
});

reportsRouter.post(
  "/branch-capital/:entryId/void",
  requirePermission("transactions.read"),
  async (req, res) => {
    const context = req.userContext;
    if (!context) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      const voided = await voidBranchCapitalEntry(
        context.tenantId,
        {
          role: context.role,
          scopeType: context.scopeType as "head_office" | "branch",
          branchId: context.branchId,
          userId: context.userId
        },
        String(req.params.entryId),
        req.body
      );
      setRequestAuditContext(req, {
        entityType: "branch_capital",
        entityId: voided.id,
        action: `Voided capital entry (${voided.entryType} · GHS ${voided.amount.toFixed(2)})`,
        before: {
          entryType: voided.entryType,
          amount: voided.amount,
          branchId: voided.branchId,
          businessDate: voided.businessDate,
          voidedAt: null
        },
        after: {
          entryType: voided.entryType,
          amount: voided.amount,
          branchId: voided.branchId,
          businessDate: voided.businessDate,
          voidedAt: voided.voidedAt ?? null,
          voidReason: voided.voidReason ?? null
        },
        metadata: {
          highRisk: true,
          securityCategory: "capital_void",
          reason: voided.voidReason ?? null
        }
      });
      res.json(voided);
    } catch (error) {
      res.status(400).json({
        error: error instanceof Error ? error.message : "Failed to void business capital entry"
      });
    }
  }
);
