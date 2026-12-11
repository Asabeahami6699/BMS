import { describe, expect, it } from "vitest";
import {
  buildLedgerPassbookPages,
  defaultRegistrationFormSetup,
  readRegistrationFormSetup,
  type LedgerPassbookEntry
} from "@bms/shared";

function entry(
  id: string,
  entryType: "credit" | "debit",
  amount: number,
  balanceAfter: number
): LedgerPassbookEntry {
  return {
    id,
    createdAt: `2026-01-${id.padStart(2, "0")}T10:00:00.000Z`,
    entryType,
    amount,
    balanceAfter
  };
}

describe("ledger passbook pages", () => {
  it("keeps admin line counts on form setup and clamps the range", () => {
    const parsed = readRegistrationFormSetup({
      ...defaultRegistrationFormSetup(),
      ledgerPassbook: { savingsLines: 12, mebaDaakyeLines: 99 }
    });
    expect(parsed.ledgerPassbook).toEqual({ savingsLines: 12, mebaDaakyeLines: 40 });
    expect(defaultRegistrationFormSetup().ledgerPassbook).toEqual({
      savingsLines: 20,
      mebaDaakyeLines: 20
    });
  });

  it("fills pages from the ledger and carries the balance forward", () => {
    const entries = Array.from({ length: 9 }, (_, index) => {
      const id = String(index + 1).padStart(2, "0");
      const isWithdrawal = index === 8;
      return entry(id, isWithdrawal ? "debit" : "credit", 10, isWithdrawal ? 70 : (index + 1) * 10);
    });
    const pages = buildLedgerPassbookPages(entries, 8);

    expect(pages).toHaveLength(2);
    expect(pages[0]?.rows.filter((row) => row.kind === "entry")).toHaveLength(8);
    expect(pages[0]?.rows[0]).toMatchObject({ kind: "entry", entry: { id: "01" } });
    expect(pages[0]?.closingBalance).toBe(80);
    expect(pages[1]?.rows[0]).toEqual({ kind: "brought_forward", balance: 80 });
    expect(pages[1]?.rows[1]).toMatchObject({ kind: "entry", side: "withdrawal", entry: { id: "09" } });
    expect(pages[1]?.closingBalance).toBe(70);
    expect(pages[1]?.rows.filter((row) => row.kind === "blank")).toHaveLength(6);
  });

  it("does not open a page shorter than the minimum line count", () => {
    const pages = buildLedgerPassbookPages(
      [
        entry("01", "credit", 10, 10),
        entry("02", "debit", 4, 6)
      ],
      2
    );
    expect(pages).toHaveLength(1);
    expect(pages[0]?.rows.filter((row) => row.kind === "entry")).toHaveLength(2);
    expect(pages[0]?.rows.filter((row) => row.kind === "blank")).toHaveLength(6);
  });

  it("pads a short page with blank lines", () => {
    const pages = buildLedgerPassbookPages([entry("01", "credit", 10, 10)], 8);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.rows.filter((row) => row.kind === "blank")).toHaveLength(7);
    expect(pages[0]?.rows[0]).toMatchObject({ kind: "entry", side: "deposit" });
  });
});
