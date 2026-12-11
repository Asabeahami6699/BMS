import { normalizeHomeSusuPhone } from "@bms/shared";

export type HomeSusuPhoneHint = {
  kind: "short" | "match" | "new";
  text: string;
  fullName?: string;
};

export function homeSusuPhoneDigits(raw: string): string {
  return raw.replace(/\D/g, "");
}

/** Local 10-digit (024…) or 12-digit 233… — letters and symbols never stored. */
export function sanitizeHomeSusuPhoneInput(raw: string): string {
  const digits = homeSusuPhoneDigits(raw);
  if (digits.startsWith("233")) {
    return digits.slice(0, 12);
  }
  return digits.slice(0, 10);
}

export function homeSusuPhoneReady(raw: string): boolean {
  const digits = homeSusuPhoneDigits(raw);
  if (digits.startsWith("233")) {
    return digits.length === 12;
  }
  return digits.length === 10;
}

export function homeSusuPhoneHint(
  raw: string,
  people: Array<{ fullName: string; phone: string }>
): HomeSusuPhoneHint | null {
  const digits = homeSusuPhoneDigits(raw);
  if (!digits) {
    return null;
  }
  if (!homeSusuPhoneReady(raw)) {
    return { kind: "short", text: "Need 10 digits" };
  }
  const key = normalizeHomeSusuPhone(raw);
  const match = people.find((row) => normalizeHomeSusuPhone(row.phone) === key);
  if (match) {
    return { kind: "match", text: match.fullName, fullName: match.fullName };
  }
  return { kind: "new", text: "New number" };
}
