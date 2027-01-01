import { describe, expect, it } from "vitest";
import {
  COMPLIMENTARY_ONE_YEAR_PLAN_ID,
  COMPLIMENTARY_SIX_MONTH_PLAN_ID,
  FREE_SUBSCRIPTION_PLAN_ID,
  addSubscriptionPlanPeriod,
  formatSubscriptionPlanPeriod,
  isComplimentarySubscriptionPlan,
  isFreeSubscriptionPlan,
  subscriptionPlanPeriodMonths
} from "@bms/shared";

describe("Complimentary subscription grants", () => {
  it("keeps the public free month separate from super-admin complimentary grants", () => {
    expect(
      isFreeSubscriptionPlan({
        id: FREE_SUBSCRIPTION_PLAN_ID,
        packageTier: "free",
        priceGhs: 0,
        setupFeeGhs: 0
      })
    ).toBe(true);
    expect(
      isComplimentarySubscriptionPlan({
        id: COMPLIMENTARY_SIX_MONTH_PLAN_ID,
        packageTier: "complimentary",
        adminOnly: true
      })
    ).toBe(true);
    expect(
      isFreeSubscriptionPlan({
        id: COMPLIMENTARY_SIX_MONTH_PLAN_ID,
        packageTier: "complimentary",
        priceGhs: 0,
        setupFeeGhs: 0,
        adminOnly: true
      })
    ).toBe(false);
    expect(
      isFreeSubscriptionPlan({
        id: COMPLIMENTARY_ONE_YEAR_PLAN_ID,
        packageTier: "complimentary",
        priceGhs: 0,
        setupFeeGhs: 0,
        adminOnly: true
      })
    ).toBe(false);
  });

  it("runs complimentary grants for 6 months or 1 year", () => {
    expect(
      subscriptionPlanPeriodMonths({
        id: COMPLIMENTARY_SIX_MONTH_PLAN_ID,
        interval: "month",
        periodMonths: 6
      })
    ).toBe(6);
    expect(
      subscriptionPlanPeriodMonths({
        id: COMPLIMENTARY_ONE_YEAR_PLAN_ID,
        interval: "year",
        periodMonths: 12
      })
    ).toBe(12);
    expect(
      addSubscriptionPlanPeriod("2027-01-01", {
        id: COMPLIMENTARY_SIX_MONTH_PLAN_ID,
        interval: "month",
        periodMonths: 6
      })
    ).toBe("2027-07-01");
    expect(
      addSubscriptionPlanPeriod("2027-01-01", {
        id: COMPLIMENTARY_ONE_YEAR_PLAN_ID,
        interval: "year",
        periodMonths: 12
      })
    ).toBe("2028-01-01");
    expect(
      formatSubscriptionPlanPeriod({
        id: COMPLIMENTARY_SIX_MONTH_PLAN_ID,
        interval: "month",
        periodMonths: 6
      })
    ).toBe("6 months");
  });
});
