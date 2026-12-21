import type { Permission, SusuNavVisibilityRow, TenantAddon, TenantProductModule } from "@bms/shared";
import {
  BANKING_NAV_SUBGROUPS,
  hasAnyPermission,
  hasTenantModule,
  isBuiltinRole,
  isHomeSusuCollectorWorkspace,
  isHomeSusuOnlyTenant,
  HOME_SUSU_NAV_VISIBILITY,
  INVESTMENTS_NAV_VISIBILITY,
  LOANS_NAV_VISIBILITY,
  MODULE_LABELS,
  SUSU_NAV_VISIBILITY,
  TREASURY_NAV_VISIBILITY,
  BANKING_NAV_VISIBILITY,
  UNIVERSAL_OPS_LABEL,
  UNIVERSAL_OPS_NAV
} from "@bms/shared";
import type { AppRole } from "../app/api";
export type DashboardNavLink = {
  kind: "link";
  to: string;
  label: string;
};

export type DashboardNavChildLink = {
  kind: "link";
  to: string;
  label: string;
};

export type DashboardNavSubgroup = {
  kind: "subgroup";
  id: string;
  label: string;
  children: Array<{ to: string; label: string }>;
};

export type DashboardNavChild = DashboardNavChildLink | DashboardNavSubgroup;

export type DashboardNavGroup = {
  kind: "group";
  id: string;
  label: string;
  children: DashboardNavChild[];
  /** Child links align with the group trigger (no extra indent). */
  flatChildren?: boolean;
};

export type DashboardNavItem = DashboardNavLink | DashboardNavGroup;

type NavChildDef = {
  to: string;
  label: string;
  roleCheck: (role: AppRole | string) => boolean;
  anyPermissions?: Permission[];
};

function filterChildren(
  children: NavChildDef[],
  role: AppRole | string,
  permissions: Permission[] | undefined
): Array<{ to: string; label: string }> {
  return children
    .filter((child) => {
      if (isBuiltinRole(role) && !child.roleCheck(role)) {
        return false;
      }
      if (child.anyPermissions?.length) {
        return hasAnyPermission(permissions, child.anyPermissions);
      }
      return isBuiltinRole(role) ? child.roleCheck(role) : true;
    })
    .map(({ to, label }) => ({ to, label }));
}

const SUSU_OVERVIEW_CHILD: NavChildDef = {
  to: "susu/overview",
  label: "Overview",
  roleCheck: (r) =>
    !isBuiltinRole(r) ||
    r === "admin" ||
    r === "coordinator" ||
    r === "accountant" ||
    r === "auditor" ||
    r === "teller",
  anyPermissions: ["customers.read", "reports.read"]
};

const OVERAGES_SHORTAGES_NAV_CHILD: NavChildDef = {
  to: "susu/overages-shortages",
  label: "Overages/Shortages",
  roleCheck: (r) => !isBuiltinRole(r) || r === "admin" || r === "coordinator",
  anyPermissions: ["transactions.read", "transactions.create.daily_susu", "customers.read"]
};

function buildSusuChildren(susuNav?: SusuNavVisibilityRow[]): NavChildDef[] {
  const fromApi = susuNav?.length ? susuNav : [];
  const byPath = new Map(fromApi.map((row) => [row.navPath, row]));
  // Always include catalog defaults so new Susu pages appear without a re-save of nav config.
  for (const row of SUSU_NAV_VISIBILITY) {
    if (!byPath.has(row.navPath)) {
      byPath.set(row.navPath, row);
    }
  }
  // Hard guarantee Overages/Shortages is present even if @bms/shared dist is stale.
  if (!byPath.has(OVERAGES_SHORTAGES_NAV_CHILD.to)) {
    byPath.set(OVERAGES_SHORTAGES_NAV_CHILD.to, {
      navPath: OVERAGES_SHORTAGES_NAV_CHILD.to,
      label: OVERAGES_SHORTAGES_NAV_CHILD.label,
      description: "Agent cash overages and shortages.",
      roles: ["admin", "coordinator"],
      anyPermissions: OVERAGES_SHORTAGES_NAV_CHILD.anyPermissions ?? ["transactions.read"]
    });
  }
  // Hard guarantee Susu cycle fees (institutional commission) for every Susu tenant.
  const CYCLE_FEES_PATH = "susu/cycle-commission";
  if (!byPath.has(CYCLE_FEES_PATH)) {
    byPath.set(CYCLE_FEES_PATH, {
      navPath: CYCLE_FEES_PATH,
      label: "Susu cycle fees",
      description:
        "Customer Susu contribution cycles and institutional commission (first-day, maturity, or withdrawal).",
      roles: ["admin", "accountant", "coordinator"],
      anyPermissions: ["commission_policy.read", "income.read", "income.read.daily"]
    });
  }
  const SUSU_INCOME_PATH = "susu/income";
  if (!byPath.has(SUSU_INCOME_PATH)) {
    byPath.set(SUSU_INCOME_PATH, {
      navPath: SUSU_INCOME_PATH,
      label: "Susu income",
      description:
        "Company fee income by branch for this tenant only — Susu cycle fees and savings opening fees.",
      roles: ["admin", "accountant", "coordinator"],
      anyPermissions: ["income.read", "income.read.daily"]
    });
  }
  const ACCOUNT_STATEMENTS_PATH = "susu/account-statements";
  if (!byPath.has(ACCOUNT_STATEMENTS_PATH)) {
    byPath.set(ACCOUNT_STATEMENTS_PATH, {
      navPath: ACCOUNT_STATEMENTS_PATH,
      label: "Account statements",
      description:
        "Search customers to view account ledger, Susu passbook, print statement, or export CSV.",
      roles: ["admin", "coordinator", "teller", "accountant", "auditor", "customer_service"],
      anyPermissions: ["customers.read", "transactions.read"]
    });
  }
  const TELLER_CALLOVER_PATH = "susu/teller-callover";
  if (!byPath.has(TELLER_CALLOVER_PATH)) {
    byPath.set(TELLER_CALLOVER_PATH, {
      navPath: TELLER_CALLOVER_PATH,
      label: "Teller call-over",
      description:
        "Check daily branch counter deposits and withdrawals before closing the till.",
      roles: ["admin", "coordinator", "teller"],
      anyPermissions: ["transactions.read"]
    });
  }
  const CUSTOMER_FORMS_PATH = "susu/customer-forms";
  if (!byPath.has(CUSTOMER_FORMS_PATH)) {
    byPath.set(CUSTOMER_FORMS_PATH, {
      navPath: CUSTOMER_FORMS_PATH,
      label: "Customer forms",
      description: "Scan or photograph filled customer forms, then download or print them.",
      roles: ["admin", "coordinator"],
      anyPermissions: ["customers.read"]
    });
  }
  const FIELD_AUDIT_PATH = "susu/field-audit";
  if (!byPath.has(FIELD_AUDIT_PATH)) {
    byPath.set(FIELD_AUDIT_PATH, {
      navPath: FIELD_AUDIT_PATH,
      label: "Field audit",
      description:
        "Coordinator workspace for joint mobilizer field audits: customer balances, passbook checks, dormant flags, printable audit sheets, and audit history.",
      roles: ["admin", "coordinator", "auditor"],
      anyPermissions: ["customers.read"]
    });
  }
  const order = [
    ...SUSU_NAV_VISIBILITY.map((r) => r.navPath),
    ...(byPath.has(FIELD_AUDIT_PATH) &&
    !SUSU_NAV_VISIBILITY.some((r) => r.navPath === FIELD_AUDIT_PATH)
      ? [FIELD_AUDIT_PATH]
      : []),
    ...(byPath.has(ACCOUNT_STATEMENTS_PATH) &&
    !SUSU_NAV_VISIBILITY.some((r) => r.navPath === ACCOUNT_STATEMENTS_PATH)
      ? [ACCOUNT_STATEMENTS_PATH]
      : []),
    ...(byPath.has(OVERAGES_SHORTAGES_NAV_CHILD.to) &&
    !SUSU_NAV_VISIBILITY.some((r) => r.navPath === OVERAGES_SHORTAGES_NAV_CHILD.to)
      ? [OVERAGES_SHORTAGES_NAV_CHILD.to]
      : []),
    ...(byPath.has(TELLER_CALLOVER_PATH) &&
    !SUSU_NAV_VISIBILITY.some((r) => r.navPath === TELLER_CALLOVER_PATH)
      ? [TELLER_CALLOVER_PATH]
      : []),
    ...(byPath.has(CYCLE_FEES_PATH) &&
    !SUSU_NAV_VISIBILITY.some((r) => r.navPath === CYCLE_FEES_PATH)
      ? [CYCLE_FEES_PATH]
      : []),
    ...(byPath.has(SUSU_INCOME_PATH) &&
    !SUSU_NAV_VISIBILITY.some((r) => r.navPath === SUSU_INCOME_PATH)
      ? [SUSU_INCOME_PATH]
      : []),
    ...(byPath.has(CUSTOMER_FORMS_PATH) &&
    !SUSU_NAV_VISIBILITY.some((r) => r.navPath === CUSTOMER_FORMS_PATH)
      ? [CUSTOMER_FORMS_PATH]
      : [])
  ];
  const rows = [...new Set(order)]
    .map((path) => byPath.get(path))
    .filter((row): row is SusuNavVisibilityRow => Boolean(row));
  return rows.map((row) => {
    if (row.navPath === OVERAGES_SHORTAGES_NAV_CHILD.to) {
      return OVERAGES_SHORTAGES_NAV_CHILD;
    }
    if (row.navPath === CYCLE_FEES_PATH) {
      return {
        to: row.navPath,
        label: row.label || "Susu cycle fees",
        roleCheck: (r) =>
          !isBuiltinRole(r) ||
          r === "admin" ||
          r === "accountant" ||
          r === "coordinator" ||
          row.roles.includes(r as AppRole),
        anyPermissions: [
          ...new Set<Permission>([
            ...(row.anyPermissions ?? []),
            "commission_policy.read",
            "income.read",
            "income.read.daily"
          ])
        ]
      };
    }
    if (row.navPath === SUSU_INCOME_PATH) {
      return {
        to: row.navPath,
        label: row.label || "Susu income",
        roleCheck: (r) =>
          !isBuiltinRole(r) ||
          r === "admin" ||
          r === "accountant" ||
          r === "coordinator" ||
          row.roles.includes(r as AppRole),
        anyPermissions: [
          ...new Set<Permission>([...(row.anyPermissions ?? []), "income.read", "income.read.daily"])
        ]
      };
    }
    if (row.navPath === "susu/agents") {
      return {
        to: row.navPath,
        label: row.label || "Agents",
        roleCheck: (r) =>
          !isBuiltinRole(r) ||
          r === "admin" ||
          r === "coordinator" ||
          r === "auditor" ||
          r === "accountant" ||
          row.roles.includes(r as AppRole),
        anyPermissions: [
          ...new Set<Permission>([
            ...(row.anyPermissions ?? []),
            "customers.read",
            "users.read",
            "transactions.read"
          ])
        ]
      };
    }
    return {
      to: row.navPath,
      label: row.label,
      roleCheck: (r) => !isBuiltinRole(r) || row.roles.includes(r as AppRole),
      anyPermissions: row.anyPermissions
    };
  });
}

function buildSusuNavChildren(susuNav?: SusuNavVisibilityRow[]): NavChildDef[] {
  return [SUSU_OVERVIEW_CHILD, ...buildSusuChildren(susuNav)];
}

/** Always shown under Settings when the tenant has any subscribed product */
const SETTINGS_CHILDREN: NavChildDef[] = [
  { to: "settings/profile", label: "Company Profile", roleCheck: (r) => r === "admin" },
  { to: "settings/form-setup", label: "Form setup", roleCheck: (r) => r === "admin" },
  { to: "settings/branches", label: "Branches", roleCheck: (r) => r === "admin", anyPermissions: ["branches.read"] },
  {
    to: "settings/account-numbers",
    label: "Account numbers",
    roleCheck: (r) => r === "admin"
  },
  { to: "settings/subscription", label: "Product Subscription", roleCheck: (r) => r === "admin" },
  {
    to: "settings/users",
    label: "Users",
    roleCheck: (r) => r === "admin",
    anyPermissions: ["users.read"]
  },
  {
    to: "settings/roles",
    label: "Roles & Permissions",
    roleCheck: (r) => r === "admin",
    anyPermissions: ["roles.read"]
  },
  { to: "settings/approval-workflows", label: "Approval Workflows", roleCheck: (r) => r === "admin" },
  { to: "settings/notifications", label: "Notification Settings", roleCheck: (r) => r === "admin" },
  { to: "settings/announcements", label: "Announcements", roleCheck: (r) => r === "admin" },
  { to: "settings/system-lock", label: "System Lock", roleCheck: (r) => r === "admin" },
  {
    to: "settings/loan-qualification",
    label: "Loan qualification",
    roleCheck: (r) => r === "admin"
  },
  {
    to: "settings/audit-logs",
    label: "Audit Logs",
    roleCheck: (r) => r === "admin" || r === "auditor",
    anyPermissions: ["audit.read"]
  }
];

const STAFF_NAV_ROLE_CHECK = () => true;

function filterBankingNavChildLink(
  row: { navPath: string; label: string; roles: AppRole[]; anyPermissions: Permission[] },
  role: AppRole | string,
  permissions: Permission[] | undefined
): DashboardNavChildLink | null {
  if (isBuiltinRole(role) && !row.roles.includes(role as AppRole)) {
    return null;
  }
  if (!hasAnyPermission(permissions, row.anyPermissions)) {
    return null;
  }
  return { kind: "link", to: row.navPath, label: row.label };
}

function filterBankingNavChildren(
  role: AppRole | string,
  permissions: Permission[] | undefined,
  combinedTeller: boolean
): DashboardNavChild[] {
  const items: DashboardNavChild[] = [];
  for (const row of BANKING_NAV_VISIBILITY) {
    const link = filterBankingNavChildLink(row, role, permissions);
    if (link) {
      items.push(link);
    }
  }
  for (const subgroup of BANKING_NAV_SUBGROUPS) {
    const children = subgroup.children
      .map((row) => filterBankingNavChildLink(row, role, permissions))
      .filter((row): row is DashboardNavChildLink => row != null);
    if (children.length > 0) {
      if (combinedTeller && subgroup.id === "banking_teller") {
        const hasTellerCounterEntry = children.some(
          (c) => c.to === "banking/teller" || c.to === "banking/deposits"
        );
        const remaining = children.filter(
          (c) => c.to !== "banking/teller" && c.to !== "banking/deposits"
        );
        const merged: Array<{ to: string; label: string }> = [
          ...(hasTellerCounterEntry ? [{ to: "teller-counter", label: "Teller counter" }] : []),
          ...remaining.map(({ to, label }) => ({ to, label }))
        ];
        if (merged.length > 0) {
          items.push({
            kind: "subgroup",
            id: subgroup.id,
            label: subgroup.label,
            children: merged
          });
        }
        continue;
      }
      items.push({
        kind: "subgroup",
        id: subgroup.id,
        label: subgroup.label,
        children: children.map(({ to, label }) => ({ to, label }))
      });
    }
  }
  return items;
}

const LOANS_NAV_CHILDREN: NavChildDef[] = LOANS_NAV_VISIBILITY.map((row) => ({
  to: row.navPath,
  label: row.label,
  roleCheck: STAFF_NAV_ROLE_CHECK,
  anyPermissions: [...row.anyPermissions]
}));

function buildLoansChildren(): NavChildDef[] {
  return LOANS_NAV_CHILDREN;
}

const INVESTMENTS_CHILDREN: NavChildDef[] = INVESTMENTS_NAV_VISIBILITY.map((row) => ({
  to: row.navPath,
  label: row.label,
  roleCheck: STAFF_NAV_ROLE_CHECK,
  anyPermissions: [...row.anyPermissions]
}));

function buildInvestmentsChildren(): NavChildDef[] {
  return INVESTMENTS_CHILDREN;
}

const HOME_SUSU_CHILDREN: NavChildDef[] = HOME_SUSU_NAV_VISIBILITY.map((row) => ({
  to: row.navPath,
  label: row.label,
  roleCheck: STAFF_NAV_ROLE_CHECK,
  anyPermissions: [...row.anyPermissions]
}));

function buildHomeSusuChildren(): NavChildDef[] {
  return HOME_SUSU_CHILDREN;
}

/** Compact workspace for Home Susu–only tenants (no Universal Ops or banking settings). */
const HOME_SUSU_ONLY_CHILDREN: NavChildDef[] = [
  {
    to: "home-susu",
    label: "Groups",
    roleCheck: (r) => r === "admin",
    anyPermissions: ["home_susu.read"]
  },
  {
    to: "home-susu/collect",
    label: "Collect",
    roleCheck: STAFF_NAV_ROLE_CHECK,
    anyPermissions: ["home_susu.read"]
  },
  {
    to: "home-susu/members",
    label: "Member",
    roleCheck: STAFF_NAV_ROLE_CHECK,
    anyPermissions: ["home_susu.read"]
  },
  {
    to: "home-susu/alerts",
    label: "Alert",
    roleCheck: STAFF_NAV_ROLE_CHECK,
    anyPermissions: ["home_susu.read"]
  },
  {
    to: "settings/notifications",
    label: "SMS settings",
    roleCheck: (r) => r === "admin"
  },
  {
    to: "settings/users",
    label: "Users",
    roleCheck: (r) => r === "admin",
    anyPermissions: ["users.read"]
  },
  {
    to: "settings/profile",
    label: "Company",
    roleCheck: (r) => r === "admin"
  },
  {
    to: "settings/subscription",
    label: "Subscription",
    roleCheck: (r) => r === "admin"
  },
  {
    to: "settings/branches",
    label: "Branches",
    roleCheck: (r) => r === "admin",
    anyPermissions: ["branches.read"]
  }
];

const TREASURY_CHILDREN: NavChildDef[] = TREASURY_NAV_VISIBILITY.map((row) => ({
  to: row.navPath,
  label: row.label,
  roleCheck: STAFF_NAV_ROLE_CHECK,
  anyPermissions: [...row.anyPermissions]
}));

function buildGroup(
  id: string,
  label: string,
  children: NavChildDef[],
  role: AppRole | string,
  permissions: Permission[] | undefined,
  modules: TenantProductModule[] | undefined,
  requiredModule?: TenantProductModule,
  options?: { flatChildren?: boolean }
): DashboardNavGroup | null {
  if (requiredModule && !hasTenantModule(modules, requiredModule)) {
    return null;
  }
  const filtered = filterChildren(children, role, permissions);
  if (filtered.length === 0) {
    return null;
  }
  return {
    kind: "group",
    id,
    label,
    flatChildren: options?.flatChildren,
    children: filtered.map((child) => ({ kind: "link" as const, ...child }))
  };
}

function hasAnyProduct(modules: TenantProductModule[] | undefined): boolean {
  return (modules?.length ?? 0) > 0;
}

export function buildTenantNav(
  role: AppRole | string,
  subscribedModules: TenantProductModule[] | undefined,
  _subscribedAddons: TenantAddon[] | undefined,
  reportsAnalytics: boolean | undefined,
  permissions?: Permission[],
  susuNavVisibility?: SusuNavVisibilityRow[]
): DashboardNavItem[] {
  if (
    isHomeSusuOnlyTenant(subscribedModules) ||
    (role === "field_agent" && isHomeSusuCollectorWorkspace(subscribedModules))
  ) {
    const home = buildGroup(
      "home_susu",
      MODULE_LABELS.home_susu,
      HOME_SUSU_ONLY_CHILDREN,
      role,
      permissions,
      subscribedModules,
      "home_susu",
      { flatChildren: true }
    );
    return home ? [home] : [];
  }

  const items: DashboardNavItem[] = [{ kind: "link", to: "dashboard", label: "Dashboard" }];

  if (hasAnyProduct(subscribedModules)) {
    items.push({
      kind: "group",
      id: "universal_operations",
      label: UNIVERSAL_OPS_LABEL,
      flatChildren: true,
      children: UNIVERSAL_OPS_NAV.map((row) => ({
        kind: "link" as const,
        to: row.navPath,
        label: row.label
      }))
    });
  }

  const hasCombinedTeller =
    hasTenantModule(subscribedModules, "susu_management") &&
    hasTenantModule(subscribedModules, "banking");

  const susuNavChildren = buildSusuNavChildren(susuNavVisibility).map((child) =>
    hasCombinedTeller && child.to === "susu/collections"
      ? { ...child, to: "teller-counter", label: "Teller counter" }
      : child
  );

  const susu = buildGroup(
    "susu_management",
    MODULE_LABELS.susu_management,
    susuNavChildren,
    role,
    permissions,
    subscribedModules,
    "susu_management"
  );
  if (susu) {
    items.push(susu);
  }

  const banking = (() => {
    if (!hasTenantModule(subscribedModules, "banking")) {
      return null;
    }
    const children = filterBankingNavChildren(role, permissions, hasCombinedTeller);
    if (children.length === 0) {
      return null;
    }
    return {
      kind: "group" as const,
      id: "banking",
      label: MODULE_LABELS.banking,
      children
    };
  })();
  if (banking) {
    items.push(banking);
  }

  const loans = buildGroup(
    "loans_credit",
    MODULE_LABELS.loans_credit,
    buildLoansChildren(),
    role,
    permissions,
    subscribedModules,
    "loans_credit"
  );
  if (loans) {
    items.push(loans);
  }

  const investments = buildGroup(
    "investment_management",
    MODULE_LABELS.investment_management,
    buildInvestmentsChildren(),
    role,
    permissions,
    subscribedModules,
    "investment_management"
  );
  if (investments) {
    items.push(investments);
  }

  const homeSusu = buildGroup(
    "home_susu",
    MODULE_LABELS.home_susu,
    buildHomeSusuChildren(),
    role,
    permissions,
    subscribedModules,
    "home_susu"
  );
  if (homeSusu) {
    items.push(homeSusu);
  }

  const treasury = buildGroup(
    "treasury",
    MODULE_LABELS.treasury,
    TREASURY_CHILDREN,
    role,
    permissions,
    subscribedModules,
    "treasury"
  );
  if (treasury) {
    items.push(treasury);
  }

  // Susu income lives under Susu management. Keep a top-level Institutional income
  // link only for multi-product tenants (banking / treasury / loans).
  const canSeeIncome =
    hasAnyPermission(permissions, ["income.read", "income.read.daily"]) ||
    role === "admin" ||
    role === "coordinator";
  const hasSusu = hasTenantModule(subscribedModules, "susu_management");
  const multiProduct =
    hasTenantModule(subscribedModules, "banking") ||
    hasTenantModule(subscribedModules, "treasury") ||
    hasTenantModule(subscribedModules, "loans_credit");
  if (hasAnyProduct(subscribedModules) && canSeeIncome && (!hasSusu || multiProduct)) {
    items.push({
      kind: "link",
      to: "income",
      label: "Institutional income"
    });
  }

  if (reportsAnalytics !== false && hasAnyProduct(subscribedModules)) {
    const canReports = hasAnyPermission(permissions, ["reports.read"]);
    if (canReports) {
      items.push({ kind: "link", to: "reports", label: "Reports & Analytics" });
    }
  }

  if (hasAnyProduct(subscribedModules)) {
    const settingsChildren = filterChildren(SETTINGS_CHILDREN, role, permissions);
    if (settingsChildren.length > 0) {
      items.push({
        kind: "group",
        id: "settings",
        label: "Settings",
        children: settingsChildren.map((child) => ({ kind: "link" as const, ...child }))
      });
    }
  }

  if (
    hasAnyProduct(subscribedModules) &&
    hasAnyPermission(permissions, ["workspace.manual.read"])
  ) {
    items.push({ kind: "link", to: "help/manual", label: "Site manual" });
  }

  return items;
}

export function routeRequiresModule(path: string): TenantProductModule | undefined {
  if (path.includes("/susu/")) {
    return "susu_management";
  }
  if (path.includes("/banking")) {
    return "banking";
  }
  if (path.includes("/loans")) {
    return "loans_credit";
  }
  if (path.includes("/treasury")) {
    return "treasury";
  }
  if (path.includes("/investments")) {
    return "investment_management";
  }
  if (path.includes("/home-susu")) {
    return "home_susu";
  }
  return undefined;
}
