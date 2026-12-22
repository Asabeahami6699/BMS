import { describe, expect, it } from "vitest";
import {
  arkeselUsageCostGhs,
  countSmsUnits,
  getArkeselSmsPlan
} from "@bms/shared";

describe("Arkesel SMS usage", () => {
  it("counts a short GSM message as one unit and a long one as extra units", () => {
    expect(countSmsUnits("Deposit of GHS 20.00 received.")).toBe(1);
    expect(countSmsUnits("A".repeat(160))).toBe(1);
    expect(countSmsUnits("A".repeat(161))).toBe(2);
  });

  it("counts a Unicode message with the shorter Arkesel page size", () => {
    expect(countSmsUnits("Payment received 👍")).toBe(1);
    expect(countSmsUnits(`${"👍".repeat(71)}`)).toBe(2);
  });

  it("prices used units from the selected Arkesel bundle", () => {
    const plan = getArkeselSmsPlan("expire-20");
    expect(plan?.messages).toBe(696);
    expect(arkeselUsageCostGhs(696, plan!)).toBe(20);
    expect(arkeselUsageCostGhs(348, plan!)).toBe(10);
  });
});
