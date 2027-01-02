import { z } from "zod";

export const smsBroadcastTopicSchema = z.enum([
  "emergency",
  "christmas",
  "new_year",
  "republic_day",
  "company_anniversary"
]);

export type SmsBroadcastTopic = z.infer<typeof smsBroadcastTopicSchema>;

export const SMS_BROADCAST_TOPICS: Array<{ id: SmsBroadcastTopic; label: string }> = [
  { id: "emergency", label: "Emergency" },
  { id: "christmas", label: "Christmas" },
  { id: "new_year", label: "New Year" },
  { id: "republic_day", label: "Republic Day" },
  { id: "company_anniversary", label: "Company anniversary" }
];

export const SMS_BROADCAST_MAX_LENGTH = 320;
export const SMS_BROADCAST_NAME_TOKEN = "{name}";
export const SMS_BROADCAST_NAME_FALLBACK = "Customer";

export function smsBroadcastTopicLabel(topic: SmsBroadcastTopic): string {
  return SMS_BROADCAST_TOPICS.find((item) => item.id === topic)?.label ?? topic;
}

export function smsBroadcastFirstName(fullName?: string | null): string {
  const token = String(fullName ?? "")
    .trim()
    .split(/\s+/)[0] ?? "";
  const cleaned = token.replace(/^[^\p{L}]+|[^\p{L}'’-]+$/gu, "");
  return cleaned || SMS_BROADCAST_NAME_FALLBACK;
}

export function personalizeSmsBroadcastBody(body: string, fullName?: string | null): string {
  const personalized = body.split(SMS_BROADCAST_NAME_TOKEN).join(smsBroadcastFirstName(fullName));
  return personalized.length > SMS_BROADCAST_MAX_LENGTH
    ? personalized.slice(0, SMS_BROADCAST_MAX_LENGTH)
    : personalized;
}

export function defaultSmsBroadcastBody(topic: SmsBroadcastTopic, companyName: string): string {
  const brand = companyName.trim() || "Your company";
  if (topic === "emergency") {
    return `${brand}: ${SMS_BROADCAST_NAME_TOKEN}, EMERGENCY NOTICE. Please contact the office immediately for important information.`;
  }
  if (topic === "christmas") {
    return `${brand}: Merry Christmas, ${SMS_BROADCAST_NAME_TOKEN}. Thank you for saving with us. We wish you a peaceful festive season.`;
  }
  if (topic === "new_year") {
    return `${brand}: Happy New Year, ${SMS_BROADCAST_NAME_TOKEN}. Thank you for saving with us and for your trust this year. We wish you good health, peace, and prosperity in the year ahead. We remain ready to serve you.`;
  }
  if (topic === "republic_day") {
    return `${brand}: Happy Republic Day, ${SMS_BROADCAST_NAME_TOKEN}. Thank you for being part of our community.`;
  }
  return `${brand}: ${SMS_BROADCAST_NAME_TOKEN}, today we celebrate our company anniversary. Thank you for growing with us.`;
}

export function legacyDefaultSmsBroadcastBody(topic: SmsBroadcastTopic, companyName: string): string {
  const brand = companyName.trim() || "Your company";
  if (topic === "emergency") {
    return `${brand}: EMERGENCY NOTICE. Please contact the office immediately for important information.`;
  }
  if (topic === "christmas") {
    return `${brand}: Merry Christmas. Thank you for saving with us. We wish you a peaceful festive season.`;
  }
  if (topic === "new_year") {
    return `${brand}: Happy New Year. Thank you for your trust. We wish you a prosperous year ahead.`;
  }
  if (topic === "republic_day") {
    return `${brand}: Happy Republic Day. Thank you for being part of our community.`;
  }
  return `${brand}: Today we celebrate our company anniversary. Thank you for growing with us.`;
}

export function resolveSmsBroadcastBody(
  topic: SmsBroadcastTopic,
  companyName: string,
  savedBody?: string | null
): string {
  const next = defaultSmsBroadcastBody(topic, companyName);
  const saved = savedBody?.trim();
  if (!saved || saved === legacyDefaultSmsBroadcastBody(topic, companyName)) {
    return next;
  }
  return saved;
}

export const smsBroadcastTemplateSchema = z.object({
  topic: smsBroadcastTopicSchema,
  label: z.string(),
  body: z.string().min(1).max(SMS_BROADCAST_MAX_LENGTH),
  updatedAt: z.string().optional()
});

export type SmsBroadcastTemplate = z.infer<typeof smsBroadcastTemplateSchema>;

export const updateSmsBroadcastTemplateSchema = z.object({
  topic: smsBroadcastTopicSchema,
  body: z.string().trim().min(1, "Enter the message to send").max(SMS_BROADCAST_MAX_LENGTH)
});

export type UpdateSmsBroadcastTemplateInput = z.infer<typeof updateSmsBroadcastTemplateSchema>;

export const sendSmsBroadcastSchema = z.object({
  topic: smsBroadcastTopicSchema,
  body: z.string().trim().min(1, "Enter the message to send").max(SMS_BROADCAST_MAX_LENGTH)
});

export type SendSmsBroadcastInput = z.infer<typeof sendSmsBroadcastSchema>;

export const smsBroadcastSendResultSchema = z.object({
  topic: smsBroadcastTopicSchema,
  body: z.string(),
  recipientCount: z.number().int().nonnegative(),
  sentCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative()
});

export type SmsBroadcastSendResult = z.infer<typeof smsBroadcastSendResultSchema>;

export const smsBroadcastDeskSchema = z.object({
  companyName: z.string(),
  recipientCount: z.number().int().nonnegative(),
  templates: z.array(smsBroadcastTemplateSchema),
  lastSend: smsBroadcastSendResultSchema
    .extend({
      sentAt: z.string()
    })
    .nullable()
});

export type SmsBroadcastDesk = z.infer<typeof smsBroadcastDeskSchema>;
