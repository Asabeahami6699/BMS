import { Router } from "express";
import { z } from "zod";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { normalizeIpAddress } from "../middleware/auditLog.js";
import { requirePermission } from "../middleware/requirePermission.js";
import { listAuditLogs, verifyAuditLogChain } from "../services/auditService.js";
import { listUsersByTenant } from "../services/authStore.js";
import { listBranches } from "../services/branchService.js";
import { userDisplayName } from "../services/userNameResolver.js";

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  entityType: z.string().trim().min(1).max(80).optional(),
  entityId: z.string().trim().min(1).max(120).optional()
});

type ActorDirectoryEntry = {
  fullName: string;
  email?: string;
  branchId?: string;
  scopeType?: string;
};

const HEAD_OFFICE_ROLES = new Set(["super_admin", "admin", "accountant", "auditor"]);

async function loadTenantActorDirectory(tenantId: string): Promise<Map<string, ActorDirectoryEntry>> {
  const map = new Map<string, ActorDirectoryEntry>();
  const supabase = getSupabaseAdminClient();
  if (supabase) {
    const { data, error } = await supabase
      .from("users")
      .select("id, full_name, email, branch_id, scope_type")
      .eq("tenant_id", tenantId);
    if (!error && Array.isArray(data)) {
      for (const row of data) {
        const id = String(row.id ?? "").trim();
        if (!id) continue;
        const email =
          typeof row.email === "string" && row.email.trim() ? row.email.trim() : undefined;
        map.set(id, {
          fullName: userDisplayName(
            typeof row.full_name === "string" ? row.full_name : null,
            email ?? null,
            id
          ),
          email,
          branchId: row.branch_id ? String(row.branch_id) : undefined,
          scopeType: typeof row.scope_type === "string" ? row.scope_type : undefined
        });
      }
      return map;
    }
  }

  for (const user of listUsersByTenant(tenantId)) {
    map.set(user.id, {
      fullName: userDisplayName(user.fullName, user.email, user.id),
      email: user.email || undefined,
      branchId: user.branchId,
      scopeType: user.scopeType
    });
  }
  return map;
}

export const auditRouter = Router();

auditRouter.get("/", requirePermission("audit.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query", details: parsed.error.flatten() });
    return;
  }

  try {
    const [logs, actors, branches] = await Promise.all([
      listAuditLogs(context.tenantId, parsed.data),
      loadTenantActorDirectory(context.tenantId).catch(() => new Map<string, ActorDirectoryEntry>()),
      listBranches(context.tenantId).catch(() => [])
    ]);

    const branchById = new Map(branches.map((b) => [b.id, `${b.name} (${b.code})`]));

    const enriched = logs.map((row) => {
      const actor = row.actorUserId ? actors.get(row.actorUserId) : undefined;
      const effectiveBranchId = row.branchId || actor?.branchId;
      let branchName: string | undefined;
      if (effectiveBranchId) {
        branchName = branchById.get(effectiveBranchId);
      }
      if (!branchName) {
        if (
          actor?.scopeType === "head_office" ||
          (row.actorRole && HEAD_OFFICE_ROLES.has(row.actorRole.toLowerCase()))
        ) {
          branchName = "Head office";
        }
      }

      const normalizedIp = normalizeIpAddress(row.ipAddress);

      return {
        ...row,
        actorName: actor?.fullName,
        actorEmail: actor?.email,
        branchId: effectiveBranchId,
        branchName,
        ipAddress: normalizedIp ?? row.ipAddress
      };
    });

    res.json(enriched);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load audit logs"
    });
  }
});

auditRouter.get("/verify", requirePermission("audit.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    const verification = await verifyAuditLogChain(context.tenantId);
    res.json(verification);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to verify audit log integrity"
    });
  }
});
