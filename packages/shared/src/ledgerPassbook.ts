import { z } from "zod";

/** Shortest passbook page an admin can set. */
export const LEDGER_PASSBOOK_LINES_MIN = 8;
/** Longest passbook page an admin can set. */
export const LEDGER_PASSBOOK_LINES_MAX = 40;
export const DEFAULT_LEDGER_PASSBOOK_LINES = 20;

export function clampLedgerPassbookLines(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_LEDGER_PASSBOOK_LINES;
  }
  return Math.min(
    LEDGER_PASSBOOK_LINES_MAX,
    Math.max(LEDGER_PASSBOOK_LINES_MIN, Math.round(value))
  );
}

const ledgerPassbookLinesSchema = z.preprocess((value) => {
  const amount = typeof value === "number" ? value : Number(value);
  return clampLedgerPassbookLines(amount);
}, z.number().int().min(LEDGER_PASSBOOK_LINES_MIN).max(LEDGER_PASSBOOK_LINES_MAX));

export const ledgerPassbookLayoutSchema = z.object({
  savingsLines: ledgerPassbookLinesSchema.default(DEFAULT_LEDGER_PASSBOOK_LINES),
  mebaDaakyeLines: ledgerPassbookLinesSchema.default(DEFAULT_LEDGER_PASSBOOK_LINES)
});

export type LedgerPassbookLayout = z.infer<typeof ledgerPassbookLayoutSchema>;

export const DEFAULT_LEDGER_PASSBOOK_LAYOUT: LedgerPassbookLayout = {
  savingsLines: DEFAULT_LEDGER_PASSBOOK_LINES,
  mebaDaakyeLines: DEFAULT_LEDGER_PASSBOOK_LINES
};

export function ledgerPassbookLinesForAccount(
  accountType: "savings" | "meba_daakye",
  layout: LedgerPassbookLayout | null | undefined
): number {
  const source = layout ?? DEFAULT_LEDGER_PASSBOOK_LAYOUT;
  return clampLedgerPassbookLines(
    accountType === "meba_daakye" ? source.mebaDaakyeLines : source.savingsLines
  );
}

export type LedgerPassbookEntry = {
  id: string;
  createdAt: string;
  entryType: "credit" | "debit";
  amount: number;
  balanceAfter: number;
  performedByName?: string;
  recordedByName?: string;
  reversalStatus?: "posted" | "reversed";
};

export type LedgerPassbookRow =
  | { kind: "brought_forward"; balance: number }
  | { kind: "entry"; entry: LedgerPassbookEntry; side: "deposit" | "withdrawal" }
  | { kind: "blank" };

export type LedgerPassbookPage = {
  pageNumber: number;
  rows: LedgerPassbookRow[];
  closingBalance: number | null;
};

function closingBalanceOf(rows: LedgerPassbookRow[]): number | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (!row) {
      continue;
    }
    if (row.kind === "entry") {
      return row.entry.balanceAfter;
    }
    if (row.kind === "brought_forward") {
      return row.balance;
    }
  }
  return null;
}

/**
 * Split a savings or Meba Daakye ledger into passbook pages.
 * Page 1 holds transactions only. Later pages start with balance brought forward,
 * and that line counts toward the admin's lines-per-page setting.
 */
export function buildLedgerPassbookPages(
  entries: LedgerPassbookEntry[],
  linesPerPage: number
): LedgerPassbookPage[] {
  const lines = clampLedgerPassbookLines(linesPerPage);
  const ordered = [...entries].sort((left, right) => {
    const byDate = left.createdAt.localeCompare(right.createdAt);
    return byDate !== 0 ? byDate : left.id.localeCompare(right.id);
  });

  const pages: LedgerPassbookPage[] = [];
  let index = 0;

  const pushPage = (prefix: LedgerPassbookRow | null): number | null => {
    const rows: LedgerPassbookRow[] = [];
    if (prefix) {
      rows.push(prefix);
    }
    while (rows.length < lines && index < ordered.length) {
      const entry = ordered[index]!;
      index += 1;
      rows.push({
        kind: "entry",
        entry,
        side: entry.entryType === "credit" ? "deposit" : "withdrawal"
      });
    }
    const closingBalance = closingBalanceOf(rows);
    while (rows.length < lines) {
      rows.push({ kind: "blank" });
    }
    pages.push({
      pageNumber: pages.length + 1,
      rows,
      closingBalance
    });
    return closingBalance;
  };

  let closing = pushPage(null);
  while (index < ordered.length) {
    closing = pushPage({ kind: "brought_forward", balance: closing ?? 0 });
  }
  return pages;
}
