import {
  createTenantUserBaseSchema,
  resetUserPasswordSchema,
  updateTenantUserSchema,
  withBranchAssignmentRefine
} from "@bms/shared";

import { Router } from "express";
import { assertBranchAccess, BranchAccessError, resolveRequestBranchFilter } from "../middleware/branchScope.js";
import { setRequestAuditContext, writeAuditLog } from "../services/auditService.js";

import { z } from "zod";

import { getSupabaseAdminClient } from "../config/supabaseClient.js";

import { requireAnyPermission, requirePermission } from "../middleware/requirePermission.js";

import {

  createAuthUser,

  deleteTenantUser,

  getTenantUser,

  getTenantUserPasswordReference,

  listTenantFieldAgents,

  resetTenantUserPassword,

  updateTenantUser

} from "../services/authService.js";
import { requireTransactionPinResetForUser } from "../services/transactionPinService.js";

import { getAgentsBootstrap } from "../services/agentsBootstrapService.js";
import { getCoordinatorsBootstrap } from "../services/coordinatorsBootstrapService.js";
import { listCoordinatorRoster } from "../services/coordinatorRosterService.js";

import { listUsersByTenant } from "../services/authStore.js";
import { listBranches } from "../services/branchService.js";
import { fetchUserNameMap } from "../services/userNameResolver.js";



export const usersRouter = Router();



const createUserSchema = withBranchAssignmentRefine(
  createTenantUserBaseSchema.extend({
    userId: z.string().min(1).optional()
  })
);



function csvSafeCell(value: unknown): string {
  const raw = String(value ?? "");
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

async function toUsersCsv(
  tenantId: string,
  rows: Array<{
    userId: string;
    email: string;
    fullName?: string;
    role: string;
    scopeType: string;
    branchId?: string;
    status: string;
  }>
): Promise<string> {
  const branches = await listBranches(tenantId).catch(() => []);
  const branchLabels = new Map(branches.map((branch) => [branch.id, `${branch.name} (${branch.code})`]));
  const headers = ["user_id", "email", "full_name", "role", "scope_type", "branch", "status"];

  const body = rows

    .map((row) =>

      [
        row.userId,
        row.email,
        row.fullName ?? "",
        row.role,
        row.scopeType,
        row.branchId ? (branchLabels.get(row.branchId) ?? "") : "",
        row.status
      ]

        .map(csvSafeCell)

        .join(",")

    )

    .join("\n");

  return `${headers.join(",")}\n${body}`;

}



function mapListUser(user: {

  userId: string;

  email: string;

  fullName?: string;

  role: string;

  scopeType: string;

  branchId?: string;

  tellerType?: 1 | 2 | 3 | 4;

  tenantId: string;

  status: "active" | "inactive";

  createdBy: string;

  createdByName?: string;

  createdAt?: string;

}) {

  return user;

}

async function enrichUsersWithCreatorNames<
  T extends { createdBy: string; createdByName?: string }
>(tenantId: string, users: T[]): Promise<T[]> {
  const creatorIds = users
    .map((user) => user.createdBy)
    .filter((id) => id && id !== "system");
  const nameMap = await fetchUserNameMap(tenantId, creatorIds);
  return users.map((user) => ({
    ...user,
    createdByName:
      user.createdBy === "system"
        ? "System"
        : nameMap.get(user.createdBy) ?? user.createdByName ?? user.createdBy
  }));
}



usersRouter.post("/", requirePermission("users.create"), async (req, res) => {

  const context = req.userContext;

  if (!context) {

    res.status(401).json({ error: "Unauthorized" });

    return;

  }



  if (context.role === "super_admin") {

    res.status(403).json({ error: "Create company users from the tenant admin dashboard" });

    return;

  }



  const parsed = createUserSchema.safeParse(req.body);

  if (!parsed.success) {

    res.status(400).json({ error: "Invalid user payload", details: parsed.error.flatten() });

    return;

  }



  if (parsed.data.role === "super_admin") {

    res.status(400).json({ error: "Cannot assign super_admin to tenant users" });

    return;

  }



  try {

    const created = await createAuthUser({

      userId: parsed.data.userId,

      email: parsed.data.email,

      password: parsed.data.password,

      role: parsed.data.role,

      scopeType: parsed.data.scopeType,

      branchId: parsed.data.branchId,

      tellerType: parsed.data.tellerType ?? null,

      fullName: parsed.data.fullName,

      tenantId: context.tenantId,

      createdBy: context.userId

    });



    const record = await getTenantUser(context.tenantId, created.userId);
    const payload =
      record ?? {
        userId: created.userId,
        email: created.email ?? parsed.data.email,
        fullName: created.fullName,
        role: created.role,
        scopeType: created.scopeType,
        branchId: created.branchId,
        tenantId: created.tenantId,
        status: "active" as const,
        createdBy: context.userId
      };
    setRequestAuditContext(req, {
      entityType: "staff_user",
      entityId: payload.userId,
      action: `Created staff account (${payload.fullName || payload.email} · ${payload.role})`,
      before: null,
      after: {
        email: payload.email,
        fullName: payload.fullName ?? null,
        role: payload.role,
        scopeType: payload.scopeType,
        branchId: payload.branchId ?? null,
        status: payload.status
      },
      metadata: {
        highRisk: true,
        securityCategory: "staff_account_create"
      }
    });
    res.status(201).json(payload);

  } catch (error) {

    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to create user" });

  }

});



usersRouter.get("/", requirePermission("users.read"), async (req, res) => {

  const tenantId = req.userContext?.tenantId;

  if (!tenantId || tenantId === "platform") {

    res.status(401).json({ error: "Unauthorized" });

    return;

  }



  const supabase = getSupabaseAdminClient();

  if (supabase) {

    const { data, error } = await supabase

      .from("users")

      .select("id, email, role, scope_type, branch_id, teller_type, tenant_id, created_by, full_name, status, created_at")

      .eq("tenant_id", tenantId)

      .order("created_at", { ascending: false });

    if (error) {

      res.status(500).json({ error: `Failed to fetch users: ${error.message}` });

      return;

    }



    const rows = (data ?? []).map((user) =>
      mapListUser({
        userId: user.id,
        email: user.email ?? "",
        fullName: user.full_name ?? undefined,
        role: user.role,
        scopeType: user.scope_type,
        branchId: user.branch_id ?? undefined,
        tellerType:
          user.teller_type != null ? (Number(user.teller_type) as 1 | 2 | 3 | 4) : undefined,
        tenantId: user.tenant_id,
        createdBy: user.created_by ?? "system",
        status: user.status === "inactive" ? "inactive" : "active",
        createdAt: user.created_at ?? undefined
      })
    );

    res.json(await enrichUsersWithCreatorNames(tenantId, rows));
    return;
  }

  const rows = listUsersByTenant(tenantId).map((user) =>
    mapListUser({
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      scopeType: user.scopeType,
      branchId: user.branchId,
      tellerType: user.tellerType,
      tenantId,
      createdBy: user.createdBy ?? "system",
      status: user.status ?? "active",
      createdAt: user.createdAt
    })
  );

  res.json(await enrichUsersWithCreatorNames(tenantId, rows));
});



usersRouter.get("/field-agents", requirePermission("customers.read"), async (req, res) => {

  const tenantId = req.userContext?.tenantId;

  if (!tenantId || tenantId === "platform") {

    res.status(401).json({ error: "Unauthorized" });

    return;

  }



  try {

    res.json(await listTenantFieldAgents(tenantId));

  } catch (error) {

    res.status(500).json({ error: error instanceof Error ? error.message : "Failed to list field agents" });

  }

});

usersRouter.get("/agents-bootstrap", requireAnyPermission("customers.read", "users.read"), async (req, res) => {
  const context = req.userContext;
  if (!context?.tenantId || context.tenantId === "platform") {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const branchFilter = resolveRequestBranchFilter(req);
  try {
    const data = await getAgentsBootstrap(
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
      error: error instanceof Error ? error.message : "Failed to load agents bootstrap"
    });
  }
});

usersRouter.get("/coordinators/bootstrap", requirePermission("users.read"), async (req, res) => {
  const tenantId = req.userContext?.tenantId;
  if (!tenantId || tenantId === "platform") {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    res.json(await getCoordinatorsBootstrap(tenantId));
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load coordinators bootstrap"
    });
  }
});

usersRouter.get("/coordinators/roster", requirePermission("users.read"), async (req, res) => {
  const tenantId = req.userContext?.tenantId;
  if (!tenantId || tenantId === "platform") {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    res.json(await listCoordinatorRoster(tenantId));
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load coordinator roster"
    });
  }
});

usersRouter.patch("/:userId", requirePermission("users.update"), async (req, res) => {

  const context = req.userContext;

  if (!context?.tenantId || context.tenantId === "platform") {

    res.status(401).json({ error: "Unauthorized" });

    return;

  }



  const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;

  const parsed = updateTenantUserSchema.safeParse(req.body);

  if (!parsed.success) {

    res.status(400).json({ error: "Invalid user update payload", details: parsed.error.flatten() });

    return;

  }



  try {
    const before = await getTenantUser(context.tenantId, userId).catch(() => null);
    const updated = await updateTenantUser(context.tenantId, userId, parsed.data, context.userId);
    const roleChanged = Boolean(before && before.role !== updated.role);
    const statusChanged = Boolean(before && before.status !== updated.status);
    const scopeChanged = Boolean(
      before && (before.scopeType !== updated.scopeType || before.branchId !== updated.branchId)
    );
    const targetLabel = updated.fullName || updated.email || userId;
    setRequestAuditContext(req, {
      entityType: "staff_user",
      entityId: userId,
      action: roleChanged
        ? `Changed staff role (${targetLabel}: ${before!.role} → ${updated.role})`
        : statusChanged
          ? `Changed staff status (${targetLabel}: ${before!.status} → ${updated.status})`
          : `Updated staff account (${targetLabel})`,
      before: before
        ? {
            email: before.email,
            fullName: before.fullName ?? null,
            role: before.role,
            scopeType: before.scopeType,
            branchId: before.branchId ?? null,
            status: before.status
          }
        : null,
      after: {
        email: updated.email,
        fullName: updated.fullName ?? null,
        role: updated.role,
        scopeType: updated.scopeType,
        branchId: updated.branchId ?? null,
        status: updated.status
      },
      metadata: {
        highRisk: roleChanged || statusChanged || scopeChanged,
        securityCategory: roleChanged ? "staff_role_change" : "staff_account_update",
        roleChanged,
        statusChanged,
        scopeChanged,
        previousRole: before?.role ?? null,
        newRole: updated.role
      }
    });
    res.json(updated);
  } catch (error) {

    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to update user" });

  }

});



usersRouter.get("/:userId/password-reference", requirePermission("users.update"), async (req, res) => {
  const context = req.userContext;
  if (!context?.tenantId || context.tenantId === "platform") {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  try {
    const target = await getTenantUser(context.tenantId, userId);
    if (!target) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    if (
      context.role !== "admin" &&
      context.role !== "super_admin" &&
      (target.role === "admin" || target.role === "super_admin")
    ) {
      res.status(403).json({ error: "Only administrators can view administrator credentials" });
      return;
    }
    if (context.scopeType === "branch") {
      if (target.scopeType === "head_office") {
        res.status(403).json({ error: "Branch-scoped users cannot view head-office credentials" });
        return;
      }
      assertBranchAccess(context, target.branchId);
    }

    const ref = await getTenantUserPasswordReference(context.tenantId, userId);
    void writeAuditLog({
      tenantId: context.tenantId,
      actorUserId: context.userId,
      actorRole: context.role,
      method: "GET",
      path: req.originalUrl,
      statusCode: 200,
      branchId: context.branchId,
      ipAddress: req.ip
    }).catch(() => undefined);
    res.json(ref);
  } catch (error) {
    if (error instanceof BranchAccessError) {
      res.status(403).json({ error: error.message });
      return;
    }
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to load password reference"
    });
  }
});

usersRouter.post("/:userId/reset-password", requirePermission("users.update"), async (req, res) => {

  const context = req.userContext;

  if (!context?.tenantId || context.tenantId === "platform") {

    res.status(401).json({ error: "Unauthorized" });

    return;

  }



  const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;

  const parsed = resetUserPasswordSchema.safeParse(req.body);

  if (!parsed.success) {

    res.status(400).json({ error: "Invalid password payload", details: parsed.error.flatten() });

    return;

  }



  try {

    await resetTenantUserPassword(context.tenantId, userId, parsed.data);

    res.json({ ok: true });

  } catch (error) {

    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to reset password" });

  }

});



usersRouter.post("/:userId/transaction-pin/reset", requirePermission("users.update"), async (req, res) => {
  const context = req.userContext;
  if (!context?.tenantId || context.tenantId === "platform") {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  try {
    await requireTransactionPinResetForUser(
      context.tenantId,
      userId,
      context.userId,
      context.role
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to require transaction PIN reset"
    });
  }
});



usersRouter.delete("/:userId", requirePermission("users.delete"), async (req, res) => {

  const context = req.userContext;

  if (!context?.tenantId || context.tenantId === "platform") {

    res.status(401).json({ error: "Unauthorized" });

    return;

  }



  const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;



  try {
    const before = await getTenantUser(context.tenantId, userId).catch(() => null);
    await deleteTenantUser(context.tenantId, userId, context.userId);
    setRequestAuditContext(req, {
      entityType: "staff_user",
      entityId: userId,
      action: `Deleted staff account (${before?.fullName || before?.email || userId})`,
      before: before
        ? {
            email: before.email,
            fullName: before.fullName ?? null,
            role: before.role,
            scopeType: before.scopeType,
            branchId: before.branchId ?? null,
            status: before.status
          }
        : null,
      after: null,
      metadata: {
        highRisk: true,
        securityCategory: "staff_account_delete"
      }
    });
    res.status(204).send();
  } catch (error) {

    res.status(400).json({ error: error instanceof Error ? error.message : "Failed to delete user" });

  }

});



usersRouter.get("/export.csv", requirePermission("users.read"), async (req, res) => {

  const tenantId = req.userContext?.tenantId;

  if (!tenantId || tenantId === "platform") {

    res.status(401).json({ error: "Unauthorized" });

    return;

  }



  const supabase = getSupabaseAdminClient();

  if (supabase) {

    const { data, error } = await supabase

      .from("users")

      .select("id, email, role, scope_type, branch_id, full_name, status")

      .eq("tenant_id", tenantId);

    if (error) {

      res.status(500).json({ error: `Failed to export users: ${error.message}` });

      return;

    }



    const csv = await toUsersCsv(tenantId, 

      (data ?? []).map((user) => ({

        userId: user.id,

        email: user.email ?? "",

        fullName: user.full_name ?? undefined,

        role: user.role,

        scopeType: user.scope_type,

        branchId: user.branch_id ?? undefined,

        status: user.status === "inactive" ? "inactive" : "active"

      }))

    );

    res.setHeader("Content-Type", "text/csv; charset=utf-8");

    res.setHeader("Content-Disposition", "attachment; filename=users.csv");

    res.status(200).send(csv);

    return;

  }



  const csv = await toUsersCsv(tenantId, 

    listUsersByTenant(tenantId).map((user) => ({

      userId: user.id,

      email: user.email,

      fullName: user.fullName,

      role: user.role,

      scopeType: user.scopeType,

      branchId: user.branchId,

      status: user.status ?? "active"

    }))

  );

  res.setHeader("Content-Type", "text/csv; charset=utf-8");

  res.setHeader("Content-Disposition", "attachment; filename=users.csv");

  res.status(200).send(csv);

});

