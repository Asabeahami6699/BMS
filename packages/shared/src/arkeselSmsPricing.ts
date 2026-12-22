/** Arkesel SMS bundles. Unit price is the bundle price divided by the messages it buys. */

export type ArkeselSmsPlan = {
  id: string;
  label: string;
  amountGhs: number;
  messages: number;
  /** Expiring bundles last 3 months after purchase. */
  expires: boolean;
};

export const ARKESEL_SMS_PLANS: ArkeselSmsPlan[] = [
  { id: "expire-20", label: "GHS 20 - 696 Messages (Expires)", amountGhs: 20, messages: 696, expires: true },
  { id: "expire-50", label: "GHS 50 - 1,812 Messages (Expires)", amountGhs: 50, messages: 1812, expires: true },
  { id: "expire-100", label: "GHS 100 - 3,781 Messages (Expires)", amountGhs: 100, messages: 3781, expires: true },
  { id: "expire-200", label: "GHS 200 - 7,905 Messages (Expires)", amountGhs: 200, messages: 7905, expires: true },
  { id: "expire-500", label: "GHS 500 - 20,704 Messages (Expires)", amountGhs: 500, messages: 20704, expires: true },
  { id: "expire-1000", label: "GHS 1,000 - 43,478 Messages (Expires)", amountGhs: 1000, messages: 43478, expires: true },
  { id: "expire-2000", label: "GHS 2,000 - 99,533 Messages (Expires)", amountGhs: 2000, messages: 99533, expires: true },
  { id: "expire-5000", label: "GHS 5,000 - 228,311 Messages (Expires)", amountGhs: 5000, messages: 228311, expires: true },
  { id: "open-20", label: "GHS 20 - 645 Messages (No Expiry)", amountGhs: 20, messages: 645, expires: false },
  { id: "open-50", label: "GHS 50 - 1,667 Messages (No Expiry)", amountGhs: 50, messages: 1667, expires: false },
  { id: "open-100", label: "GHS 100 - 3,448 Messages (No Expiry)", amountGhs: 100, messages: 3448, expires: false },
  { id: "open-200", label: "GHS 200 - 7,143 Messages (No Expiry)", amountGhs: 200, messages: 7143, expires: false },
  { id: "open-500", label: "GHS 500 - 18,519 Messages (No Expiry)", amountGhs: 500, messages: 18519, expires: false },
  { id: "open-1000", label: "GHS 1,000 - 38,462 Messages (No Expiry)", amountGhs: 1000, messages: 38462, expires: false },
  { id: "open-2000", label: "GHS 2,000 - 80,000 Messages (No Expiry)", amountGhs: 2000, messages: 80000, expires: false },
  { id: "open-5000", label: "GHS 5,000 - 200,000 Messages (No Expiry)", amountGhs: 5000, messages: 200000, expires: false }
];

const PLAN_BY_ID = new Map(ARKESEL_SMS_PLANS.map((plan) => [plan.id, plan]));

export function getArkeselSmsPlan(planId: string | null | undefined): ArkeselSmsPlan | null {
  if (!planId) {
    return null;
  }
  return PLAN_BY_ID.get(planId) ?? null;
}

export function arkeselUnitPriceGhs(plan: ArkeselSmsPlan): number {
  return plan.amountGhs / plan.messages;
}

/** Charge for used SMS units at the selected Arkesel bundle rate, rounded to pesewas. */
export function arkeselUsageCostGhs(units: number, plan: ArkeselSmsPlan): number {
  if (!(units > 0)) {
    return 0;
  }
  return Math.round(units * arkeselUnitPriceGhs(plan) * 100) / 100;
}

export function arkeselBundleExpiresAt(purchasedAt: string, plan: ArkeselSmsPlan): string | null {
  if (!plan.expires) {
    return null;
  }
  const start = new Date(purchasedAt);
  if (Number.isNaN(start.getTime())) {
    return null;
  }
  const expires = new Date(start.getTime());
  expires.setUTCMonth(expires.getUTCMonth() + 3);
  return expires.toISOString();
}

const GSM_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà".split(
    ""
  )
);
const GSM_EXTENDED = new Set(["\f", "^", "{", "}", "\\", "[", "~", "]", "|", "€"]);

/**
 * Arkesel bills per SMS unit. A short GSM message is 1 unit; longer or Unicode
 * messages split into extra units.
 */
export function countSmsUnits(message: string): number {
  const text = message ?? "";
  if (!text) {
    return 1;
  }

  let septets = 0;
  let unicode = false;
  for (const char of text) {
    if (GSM_EXTENDED.has(char)) {
      septets += 2;
    } else if (GSM_BASIC.has(char)) {
      septets += 1;
    } else {
      unicode = true;
      break;
    }
  }

  if (unicode) {
    const length = [...text].length;
    if (length <= 70) {
      return 1;
    }
    return Math.ceil(length / 67);
  }

  if (septets <= 160) {
    return 1;
  }
  return Math.ceil(septets / 153);
}
