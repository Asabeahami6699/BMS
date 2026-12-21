import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { getSupabaseAdminClient } from "../config/supabaseClient.js";
import { collectSupabasePages } from "../lib/supabasePages.js";
import { getCustomerById } from "./customerService.js";

export const MAX_FORM_SCAN_PAGES = 8;
export const MAX_FORM_SCAN_BYTES = 220 * 1024;
const MAX_FORM_SCAN_EDGE = 1600;
const METADATA_COLUMNS =
  "id, tenant_id, customer_id, branch_id, page_number, mime_type, byte_size, width, height, captured_by_user_id, created_at";

export type CustomerFormScanMeta = {
  id: string;
  customerId: string;
  branchId?: string;
  pageNumber: number;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
  capturedByUserId?: string;
  createdAt: string;
};

export type CustomerFormScanImage = CustomerFormScanMeta & {
  jpeg: Buffer;
};

type MemoryScan = CustomerFormScanMeta & {
  tenantId: string;
  jpegBase64: string;
};

const memoryScans: MemoryScan[] = [];

function isMissingTable(message: string): boolean {
  return /customer_form_scans|does not exist|schema cache|could not find the table/i.test(message);
}

function mapMeta(row: Record<string, unknown>): CustomerFormScanMeta {
  return {
    id: String(row.id),
    customerId: String(row.customer_id),
    branchId: row.branch_id ? String(row.branch_id) : undefined,
    pageNumber: Number(row.page_number) || 1,
    mimeType: String(row.mime_type || "image/jpeg"),
    byteSize: Number(row.byte_size) || 0,
    width: row.width == null ? undefined : Number(row.width),
    height: row.height == null ? undefined : Number(row.height),
    capturedByUserId: row.captured_by_user_id ? String(row.captured_by_user_id) : undefined,
    createdAt: String(row.created_at)
  };
}

function parseImageBuffer(input: string): Buffer {
  const trimmed = input.trim();
  const dataUrl = /^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  const base64 = dataUrl ? dataUrl[1]!.replace(/\s+/g, "") : trimmed.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/=]+$/.test(base64) || base64.length < 32) {
    throw new Error("Upload a photo or scan of the filled form.");
  }
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length < 32) {
    throw new Error("Upload a photo or scan of the filled form.");
  }
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error("That image is too large. Take a closer photo of the form.");
  }
  return buffer;
}

export async function compressFormScanJpeg(input: Buffer): Promise<{
  jpeg: Buffer;
  width: number;
  height: number;
}> {
  let quality = 72;
  let jpeg = await sharp(input)
    .rotate()
    .resize({
      width: MAX_FORM_SCAN_EDGE,
      height: MAX_FORM_SCAN_EDGE,
      fit: "inside",
      withoutEnlargement: true
    })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();

  while (jpeg.length > MAX_FORM_SCAN_BYTES && quality > 42) {
    quality -= 8;
    jpeg = await sharp(input)
      .rotate()
      .resize({
        width: MAX_FORM_SCAN_EDGE,
        height: MAX_FORM_SCAN_EDGE,
        fit: "inside",
        withoutEnlargement: true
      })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
  }

  if (jpeg.length > MAX_FORM_SCAN_BYTES) {
    jpeg = await sharp(input)
      .rotate()
      .resize({
        width: 1280,
        height: 1280,
        fit: "inside",
        withoutEnlargement: true
      })
      .jpeg({ quality: 42, mozjpeg: true })
      .toBuffer();
  }

  const meta = await sharp(jpeg).metadata();
  return {
    jpeg,
    width: meta.width ?? 0,
    height: meta.height ?? 0
  };
}

function nextPageNumber(existing: CustomerFormScanMeta[]): number {
  if (existing.length === 0) {
    return 1;
  }
  return Math.max(...existing.map((row) => row.pageNumber)) + 1;
}

export async function listCustomerFormScans(
  tenantId: string,
  options?: { customerId?: string; branchId?: string }
): Promise<CustomerFormScanMeta[]> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return memoryScans
      .filter((row) => row.tenantId === tenantId)
      .filter((row) => !options?.customerId || row.customerId === options.customerId)
      .filter((row) => !options?.branchId || row.branchId === options.branchId)
      .map(({ tenantId: _tenantId, jpegBase64: _jpeg, ...meta }) => meta)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  try {
    const rows = await collectSupabasePages<Record<string, unknown>>(async (from, to) => {
      let query = supabase
        .from("customer_form_scans")
        .select(METADATA_COLUMNS)
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to);
      if (options?.customerId) {
        query = query.eq("customer_id", options.customerId);
      }
      if (options?.branchId) {
        query = query.eq("branch_id", options.branchId);
      }
      return query;
    });
    return rows.map(mapMeta);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isMissingTable(message)) {
      return [];
    }
    throw error;
  }
}

export async function getCustomerFormScanImage(
  tenantId: string,
  scanId: string
): Promise<CustomerFormScanImage | undefined> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const found = memoryScans.find((row) => row.tenantId === tenantId && row.id === scanId);
    if (!found) {
      return undefined;
    }
    const { tenantId: _tenantId, jpegBase64, ...meta } = found;
    return { ...meta, jpeg: Buffer.from(jpegBase64, "base64") };
  }

  const { data, error } = await supabase
    .from("customer_form_scans")
    .select(`${METADATA_COLUMNS}, image_jpeg`)
    .eq("tenant_id", tenantId)
    .eq("id", scanId)
    .maybeSingle();
  if (error) {
    if (isMissingTable(error.message)) {
      return undefined;
    }
    throw new Error(error.message);
  }
  if (!data) {
    return undefined;
  }
  const row = data as Record<string, unknown>;
  return {
    ...mapMeta(row),
    jpeg: Buffer.from(String(row.image_jpeg ?? ""), "base64")
  };
}

export async function saveCustomerFormScan(input: {
  tenantId: string;
  customerId: string;
  imageDataUrl: string;
  capturedByUserId?: string;
}): Promise<CustomerFormScanMeta> {
  const customer = await getCustomerById(input.tenantId, input.customerId);
  if (!customer) {
    throw new Error("Customer not found");
  }

  const existing = await listCustomerFormScans(input.tenantId, { customerId: input.customerId });
  if (existing.length >= MAX_FORM_SCAN_PAGES) {
    throw new Error(`This customer already has ${MAX_FORM_SCAN_PAGES} form pages stored.`);
  }

  const compressed = await compressFormScanJpeg(parseImageBuffer(input.imageDataUrl));
  const record: MemoryScan = {
    id: randomUUID(),
    tenantId: input.tenantId,
    customerId: input.customerId,
    branchId: customer.homeBranchId,
    pageNumber: nextPageNumber(existing),
    mimeType: "image/jpeg",
    byteSize: compressed.jpeg.length,
    width: compressed.width,
    height: compressed.height,
    capturedByUserId: input.capturedByUserId,
    createdAt: new Date().toISOString(),
    jpegBase64: compressed.jpeg.toString("base64")
  };

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    memoryScans.push(record);
    const { tenantId: _tenantId, jpegBase64: _jpeg, ...meta } = record;
    return meta;
  }

  const { data, error } = await supabase
    .from("customer_form_scans")
    .insert({
      id: record.id,
      tenant_id: record.tenantId,
      customer_id: record.customerId,
      branch_id: record.branchId ?? null,
      page_number: record.pageNumber,
      mime_type: record.mimeType,
      image_jpeg: record.jpegBase64,
      byte_size: record.byteSize,
      width: record.width ?? null,
      height: record.height ?? null,
      captured_by_user_id: record.capturedByUserId ?? null,
      created_at: record.createdAt
    })
    .select(METADATA_COLUMNS)
    .single();

  if (error) {
    if (isMissingTable(error.message)) {
      throw new Error("Form scan storage is not ready yet. Apply the latest database update, then try again.");
    }
    throw new Error(error.message);
  }
  return mapMeta(data as Record<string, unknown>);
}

export async function deleteCustomerFormScan(tenantId: string, scanId: string): Promise<boolean> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    const index = memoryScans.findIndex((row) => row.tenantId === tenantId && row.id === scanId);
    if (index < 0) {
      return false;
    }
    memoryScans.splice(index, 1);
    return true;
  }

  const { data, error } = await supabase
    .from("customer_form_scans")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("id", scanId)
    .select("id")
    .maybeSingle();
  if (error) {
    if (isMissingTable(error.message)) {
      throw new Error("Form scan storage is not ready yet. Apply the latest database update, then try again.");
    }
    throw new Error(error.message);
  }
  return Boolean(data);
}

export function clearMemoryCustomerFormScans(): void {
  memoryScans.length = 0;
}
