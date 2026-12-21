import { Router } from "express";
import { requirePermission } from "../middleware/requirePermission.js";
import { getCustomerById } from "../services/customerService.js";
import {
  deleteCustomerFormScan,
  getCustomerFormScanImage,
  listCustomerFormScans,
  saveCustomerFormScan
} from "../services/customerFormScanService.js";

export const customerFormScansRouter = Router();

const FORM_SCAN_ROLES = new Set(["admin", "super_admin", "coordinator"]);

function canManageFormScans(role: string | undefined): boolean {
  return Boolean(role && FORM_SCAN_ROLES.has(role));
}

function denyUnlessFormScanRole(
  role: string | undefined,
  res: { status: (code: number) => { json: (body: unknown) => unknown } }
): boolean {
  if (canManageFormScans(role)) {
    return false;
  }
  res.status(403).json({ error: "Only coordinators and admins can manage customer form scans." });
  return true;
}

function accessErrorStatus(status: 403 | 404 | undefined): 403 | 404 {
  return status ?? 404;
}

async function assertCustomerAccess(
  tenantId: string,
  customerId: string,
  scopeType: string,
  branchId: string | undefined
) {
  const customer = await getCustomerById(tenantId, customerId);
  if (!customer) {
    return { error: "Customer not found", status: 404 as const };
  }
  if (scopeType === "branch" && branchId && customer.homeBranchId !== branchId) {
    return { error: "Not allowed to view this customer", status: 403 as const };
  }
  return { customer };
}

customerFormScansRouter.get("/", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (denyUnlessFormScanRole(context.role, res)) {
    return;
  }

  const customerId = typeof req.query.customerId === "string" ? req.query.customerId.trim() : "";
  try {
    if (customerId) {
      const access = await assertCustomerAccess(
        context.tenantId,
        customerId,
        context.scopeType,
        context.branchId
      );
      if ("error" in access) {
        res.status(accessErrorStatus(access.status)).json({ error: access.error });
        return;
      }
    }
    const branchId = context.scopeType === "branch" ? context.branchId : undefined;
    const scans = await listCustomerFormScans(context.tenantId, {
      customerId: customerId || undefined,
      branchId
    });
    res.json({ scans });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load form scans"
    });
  }
});

customerFormScansRouter.get("/:scanId/image", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (denyUnlessFormScanRole(context.role, res)) {
    return;
  }

  try {
    const scan = await getCustomerFormScanImage(context.tenantId, String(req.params.scanId));
    if (!scan) {
      res.status(404).json({ error: "Form scan not found" });
      return;
    }
    const access = await assertCustomerAccess(
      context.tenantId,
      scan.customerId,
      context.scopeType,
      context.branchId
    );
    if ("error" in access) {
      res.status(accessErrorStatus(access.status)).json({ error: access.error });
      return;
    }
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=60");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="form-page-${scan.pageNumber}.jpg"`
    );
    res.status(200).send(scan.jpeg);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Failed to load form scan"
    });
  }
});

customerFormScansRouter.post("/", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (denyUnlessFormScanRole(context.role, res)) {
    return;
  }

  const customerId = typeof req.body?.customerId === "string" ? req.body.customerId.trim() : "";
  const imageDataUrl = typeof req.body?.imageDataUrl === "string" ? req.body.imageDataUrl : "";
  if (!customerId || !imageDataUrl) {
    res.status(400).json({ error: "Choose a customer and a form photo." });
    return;
  }

  try {
    const access = await assertCustomerAccess(
      context.tenantId,
      customerId,
      context.scopeType,
      context.branchId
    );
    if ("error" in access) {
      res.status(accessErrorStatus(access.status)).json({ error: access.error });
      return;
    }
    const scan = await saveCustomerFormScan({
      tenantId: context.tenantId,
      customerId,
      imageDataUrl,
      capturedByUserId: context.userId
    });
    res.status(201).json({ scan });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to store form scan"
    });
  }
});

customerFormScansRouter.delete("/:scanId", requirePermission("customers.read"), async (req, res) => {
  const context = req.userContext;
  if (!context) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (denyUnlessFormScanRole(context.role, res)) {
    return;
  }

  try {
    const scan = await getCustomerFormScanImage(context.tenantId, String(req.params.scanId));
    if (!scan) {
      res.status(404).json({ error: "Form scan not found" });
      return;
    }
    const access = await assertCustomerAccess(
      context.tenantId,
      scan.customerId,
      context.scopeType,
      context.branchId
    );
    if ("error" in access) {
      res.status(accessErrorStatus(access.status)).json({ error: access.error });
      return;
    }
    await deleteCustomerFormScan(context.tenantId, scan.id);
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Failed to delete form scan"
    });
  }
});
