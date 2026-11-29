import { describe, expect, it } from "vitest";
import {
  accountTypeRequiresSusuBankProduct,
  bankProductsForBranchCounter,
  depositProductsForAgencyTeller,
  isSusuBankProduct,
  type TenantBankProduct,
  type TenantProductModule
} from "@bms/shared";

function makeProduct(
  overrides: Partial<TenantBankProduct> & Pick<TenantBankProduct, "id" | "code" | "name" | "bankLabel" | "direction">
): TenantBankProduct {
  return {
    tenantId: "tenant-1",
    isActive: true,
    sortOrder: 0,
    workflowFields: [],
    isCompanyBankAccount: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides
  };
}

const ALL_MODULES: TenantProductModule[] = ["susu_management", "banking"];

const SAMPLE_PRODUCTS: TenantBankProduct[] = [
  makeProduct({
    id: "p-gcb-dep",
    code: "gcb_deposit",
    name: "Deposit",
    bankLabel: "GCB Bank",
    direction: "deposit"
  }),
  makeProduct({
    id: "p-ecobank-dep",
    code: "ecobank_deposit",
    name: "Deposit",
    bankLabel: "Ecobank",
    direction: "deposit"
  }),
  makeProduct({
    id: "p-susu-dep",
    code: "susu_deposit",
    name: "Susu Deposit",
    bankLabel: "Susu",
    direction: "deposit"
  }),
  makeProduct({
    id: "p-gcb-wd",
    code: "gcb_withdrawal",
    name: "Withdrawal",
    bankLabel: "GCB Bank",
    direction: "withdrawal"
  }),
  makeProduct({
    id: "p-susu-wd",
    code: "bms_susu_withdrawal",
    name: "Cash Payout",
    bankLabel: "BMS",
    direction: "withdrawal"
  }),
  makeProduct({
    id: "p-susu-inactive",
    code: "old_susu_deposit",
    name: "Old Susu",
    bankLabel: "Susu",
    direction: "deposit",
    isActive: false
  })
];

describe("branch counter bank product filtering", () => {
  it("identifies Susu bank products across code, name, and bankLabel including underscore codes", () => {
    expect(isSusuBankProduct(SAMPLE_PRODUCTS[2]!)).toBe(true);
    expect(isSusuBankProduct(SAMPLE_PRODUCTS[4]!)).toBe(true);
    expect(isSusuBankProduct(SAMPLE_PRODUCTS[0]!)).toBe(false);
    expect(isSusuBankProduct(SAMPLE_PRODUCTS[1]!)).toBe(false);
  });

  it("requires Susu bank products for susu and savings accounts only", () => {
    expect(accountTypeRequiresSusuBankProduct("susu")).toBe(true);
    expect(accountTypeRequiresSusuBankProduct("savings")).toBe(true);
    expect(accountTypeRequiresSusuBankProduct("SAVINGS")).toBe(true);
    expect(accountTypeRequiresSusuBankProduct("group")).toBe(false);
    expect(accountTypeRequiresSusuBankProduct("meba_daakye")).toBe(false);
    expect(accountTypeRequiresSusuBankProduct(undefined)).toBe(false);
  });

  it("returns only active Susu bank products when a susu or savings account is selected", () => {
    expect(
      bankProductsForBranchCounter(SAMPLE_PRODUCTS, ALL_MODULES, "deposit", "susu").map((p) => p.id)
    ).toEqual(["p-susu-dep"]);

    expect(
      bankProductsForBranchCounter(SAMPLE_PRODUCTS, ALL_MODULES, "deposit", "savings").map((p) => p.id)
    ).toEqual(["p-susu-dep"]);

    expect(
      bankProductsForBranchCounter(SAMPLE_PRODUCTS, ALL_MODULES, "withdrawal", "susu").map((p) => p.id)
    ).toEqual(["p-susu-wd"]);

    expect(
      bankProductsForBranchCounter(SAMPLE_PRODUCTS, ALL_MODULES, "withdrawal", "savings").map((p) => p.id)
    ).toEqual(["p-susu-wd"]);
  });

  it("keeps all subscribed products for non-susu/non-savings accounts", () => {
    expect(
      bankProductsForBranchCounter(SAMPLE_PRODUCTS, ALL_MODULES, "deposit", "group").map((p) => p.id)
    ).toEqual(["p-gcb-dep", "p-ecobank-dep", "p-susu-dep"]);

    expect(
      bankProductsForBranchCounter(SAMPLE_PRODUCTS, ALL_MODULES, "withdrawal", "meba_daakye").map((p) => p.id)
    ).toEqual(["p-gcb-wd", "p-susu-wd"]);
  });

  it("routes agency teller deposit products cleanly for combined Susu + Banking tenants", () => {
    // Savings tab / savings account resolves to Susu deposit product instead of empty list
    expect(
      depositProductsForAgencyTeller({
        products: SAMPLE_PRODUCTS,
        modules: ALL_MODULES,
        captureMode: "banks",
        customerSearchTab: "savings",
        customerAccountType: "savings"
      }).map((p) => p.id)
    ).toEqual(["p-susu-dep"]);

    // Susu tab / susu account resolves to Susu deposit product
    expect(
      depositProductsForAgencyTeller({
        products: SAMPLE_PRODUCTS,
        modules: ALL_MODULES,
        captureMode: "banks",
        customerSearchTab: "susu",
        customerAccountType: "susu"
      }).map((p) => p.id)
    ).toEqual(["p-susu-dep"]);

    // Manual partner bank walk-in excludes Susu and shows only partner bank deposit products
    expect(
      depositProductsForAgencyTeller({
        products: SAMPLE_PRODUCTS,
        modules: ALL_MODULES,
        captureMode: "manual",
        customerSearchTab: "all"
      }).map((p) => p.id)
    ).toEqual(["p-gcb-dep", "p-ecobank-dep"]);

    // Linked partner bank account lookup excludes Susu and shows only partner bank deposit products
    expect(
      depositProductsForAgencyTeller({
        products: SAMPLE_PRODUCTS,
        modules: ALL_MODULES,
        captureMode: "banks",
        customerSearchTab: "all",
        customerAccountType: "savings",
        isPartnerBankAccount: true
      }).map((p) => p.id)
    ).toEqual(["p-gcb-dep", "p-ecobank-dep"]);

    // Single-module Banking tenant stays unchanged (partner bank products only)
    expect(
      depositProductsForAgencyTeller({
        products: SAMPLE_PRODUCTS,
        modules: ["banking"],
        captureMode: "banks",
        customerSearchTab: "all"
      }).map((p) => p.id)
    ).toEqual(["p-gcb-dep", "p-ecobank-dep"]);
  });
});
