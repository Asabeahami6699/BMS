import { randomUUID } from "node:crypto";
import { getArkeselSmsConfig, hasArkeselSmsConfig } from "../config/env.js";

export type ArkeselTransport = "v1" | "v2";

export type ArkeselSendResult = {
  messageId?: string;
  status?: string;
  transport: ArkeselTransport;
  verified?: boolean;
  fallbackReason?: string;
  raw: unknown;
};

export type ArkeselDeliveryReportEntry = {
  state: "delivered" | "submitted" | "failed" | "missing";
  providerStatus?: string;
  detail?: string;
};

export class ArkeselSmsError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
    readonly body?: unknown
  ) {
    super(message);
    this.name = "ArkeselSmsError";
  }
}

const V2_VERIFY_DELAY_MS = 1_200;
const V2_CIRCUIT_BREAKER_MS = 10 * 60_000;

/** When Arkesel v2 silently drops a message (404 right after 200), route via v1 for 10 min. */
let v2DegradedUntil = 0;

export function resetArkeselCircuitBreakerForTests(): void {
  v2DegradedUntil = 0;
}

export function toArkeselDigits(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (/^0\d{9}$/.test(digits)) {
    return `233${digits.slice(1)}`;
  }
  return digits || phone.trim();
}

function extractMessageId(body: unknown): string | undefined {
  if (!body || typeof body !== "object") {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  const data = record.data;
  if (Array.isArray(data)) {
    for (const item of data) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>).id === "string"
      ) {
        return (item as Record<string, unknown>).id as string;
      }
    }
    return undefined;
  }
  if (data && typeof data === "object" && typeof (data as Record<string, unknown>).id === "string") {
    return (data as Record<string, unknown>).id as string;
  }
  return typeof record.id === "string" ? record.id : undefined;
}

function isPermanentClientError(message: string): boolean {
  return /not allowed to use this sender|invalid sender|no valid number|insufficient|balance|authentication|invalid api/i.test(
    message
  );
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function sendViaArkeselV2(input: {
  baseUrl: string;
  apiKey: string;
  sender: string;
  to: string;
  content: string;
}): Promise<ArkeselSendResult> {
  const response = await fetch(`${input.baseUrl}/api/v2/sms/send`, {
    method: "POST",
    headers: {
      "api-key": input.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      sender: input.sender,
      message: input.content,
      recipients: [toArkeselDigits(input.to)]
    }),
    signal: AbortSignal.timeout(15_000)
  });

  const body = await parseJsonSafe(response);
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
  const status = record ? String(record.status ?? "") : "";
  if (!response.ok || status.toLowerCase() === "error") {
    const detail =
      record && typeof record.message === "string"
        ? record.message
        : `Arkesel v2 SMS failed (${response.status})`;
    throw new ArkeselSmsError(detail, response.status, body);
  }

  return {
    messageId: extractMessageId(body),
    status: status || "success",
    transport: "v2",
    raw: body
  };
}

async function sendViaArkeselV1(input: {
  baseUrl: string;
  apiKey: string;
  sender: string;
  to: string;
  content: string;
  fallbackReason?: string;
}): Promise<ArkeselSendResult> {
  const params = new URLSearchParams({
    action: "send-sms",
    api_key: input.apiKey,
    to: toArkeselDigits(input.to),
    from: input.sender,
    sms: input.content,
    response: "json"
  });

  const response = await fetch(`${input.baseUrl}/sms/api?${params.toString()}`, {
    method: "GET",
    headers: {
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(15_000)
  });

  const body = await parseJsonSafe(response);
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
  const code = record ? String(record.code ?? "").toLowerCase() : "";
  const status = record ? String(record.status ?? "").toLowerCase() : "";
  const ok = response.ok && (code === "ok" || code === "200" || status === "success");

  if (!ok) {
    const detail =
      record && typeof record.message === "string"
        ? record.message
        : typeof body === "string" && body.trim()
          ? body.trim()
          : `Arkesel v1 SMS failed (${response.status})`;
    throw new ArkeselSmsError(detail, response.status, body);
  }

  const rawId =
    extractMessageId(body) ??
    (record && typeof record.message_id === "string" ? record.message_id : undefined);

  return {
    messageId: rawId ? `v1:${rawId}` : `v1:${randomUUID()}`,
    status: input.fallbackReason ? "sent_v1_fallback" : "sent_v1",
    transport: "v1",
    verified: true,
    fallbackReason: input.fallbackReason,
    raw: body
  };
}

async function verifyArkeselV2MessageExists(input: {
  baseUrl: string;
  apiKey: string;
  messageId: string;
}): Promise<"confirmed" | "missing" | "unknown"> {
  try {
    const response = await fetch(
      `${input.baseUrl}/api/v2/sms/${encodeURIComponent(input.messageId)}`,
      {
        method: "GET",
        headers: {
          "api-key": input.apiKey,
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(8_000)
      }
    );
    const body = await parseJsonSafe(response);
    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : undefined;
    const msg = record && typeof record.message === "string" ? record.message : "";

    if (response.status === 404 || /no record found|does not exist/i.test(msg)) {
      return "missing";
    }
    if (response.ok && record && String(record.status ?? "").toLowerCase() === "success") {
      return "confirmed";
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

export async function sendArkeselSms(input: {
  to: string;
  content: string;
  from?: string;
  /** Override wait before checking if v2 actually persisted the message (useful in tests). */
  verifyDelayMs?: number;
}): Promise<ArkeselSendResult> {
  if (!hasArkeselSmsConfig()) {
    throw new ArkeselSmsError(
      "Arkesel SMS is not configured. Set ARKESEL_API_KEY in apps/backend/.env"
    );
  }

  const config = getArkeselSmsConfig();
  const sender = (input.from?.trim() || config.senderId).slice(0, 11);
  if (!sender) {
    throw new ArkeselSmsError(
      "Set a Sender ID under Settings → Notification Settings. That name is what customers see on the SMS."
    );
  }

  const common = {
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    sender,
    to: input.to,
    content: input.content
  };

  // Explicit v1 mode
  if (config.apiMode === "v1") {
    return sendViaArkeselV1(common);
  }

  // Explicit v2 mode (no v1 fallback)
  if (config.apiMode === "v2") {
    return sendViaArkeselV2(common);
  }

  // Auto mode: if v2 recently dropped a message, route straight to v1 to avoid wasting credits
  if (Date.now() < v2DegradedUntil) {
    return sendViaArkeselV1({
      ...common,
      fallbackReason: "Arkesel v2 circuit-breaker active (using v1 queue)"
    });
  }

  let v2Result: ArkeselSendResult;
  try {
    v2Result = await sendViaArkeselV2(common);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Arkesel v2 failed";
    if (isPermanentClientError(message)) {
      throw err;
    }
    console.warn(`[sms] Arkesel v2 error (${message}) — falling back to Arkesel v1`);
    return sendViaArkeselV1({
      ...common,
      fallbackReason: `Arkesel v2 error: ${message}`
    });
  }

  if (!v2Result.messageId) {
    console.warn("[sms] Arkesel v2 returned no message ID — falling back to Arkesel v1");
    v2DegradedUntil = Date.now() + V2_CIRCUIT_BREAKER_MS;
    return sendViaArkeselV1({
      ...common,
      fallbackReason: "Arkesel v2 returned no message ID"
    });
  }

  const verifyDelay = input.verifyDelayMs ?? V2_VERIFY_DELAY_MS;
  if (verifyDelay > 0) {
    await sleep(verifyDelay);
  }

  const check = await verifyArkeselV2MessageExists({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    messageId: v2Result.messageId
  });

  if (check === "missing") {
    v2DegradedUntil = Date.now() + V2_CIRCUIT_BREAKER_MS;
    console.warn(
      `[sms] Arkesel v2 silently dropped message ${v2Result.messageId} (404 No record found) — switching to Arkesel v1 for 10 min and resending via v1`
    );
    return sendViaArkeselV1({
      ...common,
      fallbackReason: `Arkesel v2 dropped message ${v2Result.messageId} (404)`
    });
  }

  return {
    ...v2Result,
    verified: check === "confirmed"
  };
}

/**
 * Batch delivery verification via Arkesel v2 `/api/v2/sms/message-reports`.
 * Skips synthetic `v1:` IDs (v1 endpoint does not expose v2 message-report UUIDs).
 */
export async function fetchArkeselDeliveryReports(
  messageIds: string[]
): Promise<Map<string, ArkeselDeliveryReportEntry>> {
  const result = new Map<string, ArkeselDeliveryReportEntry>();
  if (!hasArkeselSmsConfig()) {
    return result;
  }

  const v2Ids = [...new Set(messageIds.filter((id) => Boolean(id) && !id.startsWith("v1:")))];
  if (v2Ids.length === 0) {
    return result;
  }

  const config = getArkeselSmsConfig();
  const CHUNK_SIZE = 50;

  for (let offset = 0; offset < v2Ids.length; offset += CHUNK_SIZE) {
    const chunk = v2Ids.slice(offset, offset + CHUNK_SIZE);
    try {
      const response = await fetch(`${config.baseUrl}/api/v2/sms/message-reports`, {
        method: "POST",
        headers: {
          "api-key": config.apiKey,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ msg_ids: chunk }),
        signal: AbortSignal.timeout(6_000)
      });

      if (!response.ok) {
        continue;
      }

      const body = await parseJsonSafe(response);
      if (!body || typeof body !== "object") {
        continue;
      }
      const data = (body as Record<string, unknown>).data;
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        continue;
      }

      for (const [id, rawEntry] of Object.entries(data as Record<string, unknown>)) {
        if (!rawEntry || typeof rawEntry !== "object") {
          continue;
        }
        const entry = rawEntry as Record<string, unknown>;
        const entryStatus = String(entry.status ?? "").toLowerCase();
        const entryResponse = String(entry.response ?? "");

        if (entryStatus === "error" && /does not exist|no record/i.test(entryResponse)) {
          result.set(id, {
            state: "missing",
            detail: "Dropped by Arkesel gateway (message does not exist)"
          });
          continue;
        }

        const msgStatus = String(entry.message_status ?? "").toUpperCase();
        if (msgStatus === "DELIVERED") {
          result.set(id, { state: "delivered", providerStatus: msgStatus });
        } else if (
          msgStatus === "NOT_DELIVERED" ||
          msgStatus === "FAILED" ||
          msgStatus === "REJECTED" ||
          msgStatus === "EXPIRED" ||
          msgStatus === "UNDELIVERED"
        ) {
          result.set(id, {
            state: "failed",
            providerStatus: msgStatus,
            detail: `Carrier delivery failed (${msgStatus})`
          });
        } else if (msgStatus) {
          result.set(id, { state: "submitted", providerStatus: msgStatus });
        }
      }
    } catch (err) {
      console.warn(
        "[sms] Arkesel delivery report lookup failed:",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return result;
}
