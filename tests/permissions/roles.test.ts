import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, can, canAccessModule, permissionsFor, type Permission } from "@/lib/permissions/policies";
import { ALL_ROLES } from "@/lib/permissions/roles";
import type { UserRole } from "@/types/database";
import type { ModuleKey } from "@/types";

const WRITES: Permission[] = [
  "users.manage",
  "customers.write",
  "items.write",
  "quotations.write",
  "sales-orders.write",
  "invoices.write",
  "atw-dr.write",
  "withdrawal-slips.write",
  "inventory.write",
  "suppliers.write",
  "purchase-orders.write",
  "bills-of-lading.write",
  "receiving-reports.write",
  "warehouses.write",
  "variances.write",
  "imports.manage",
];

const EXPECTED: Record<UserRole, Permission[]> = {
  admin: [...ALL_PERMISSIONS],
  sales: [
    "customers.read",
    "customers.write",
    "items.read",
    "items.write",
    "purchase-orders.read",
    "bills-of-lading.read",
    "quotations.read",
    "quotations.write",
    "sales-orders.read",
    "sales-orders.write",
    "invoices.read",
    "invoices.write",
    "atw-dr.read",
    "atw-dr.write",
    "inventory.read",
  ],
  warehouse: [
    "atw-dr.read",
    "withdrawal-slips.read",
    "withdrawal-slips.write",
    "receiving-reports.read",
    "receiving-reports.write",
    "variances.read",
    "variances.write",
    "inventory.read",
    "inventory.write",
  ],
  accounting: [
    "purchase-orders.read",
    "bills-of-lading.read",
    "receiving-reports.read",
    "variances.read",
    "quotations.read",
    "sales-orders.read",
    "invoices.read",
    "atw-dr.read",
    "withdrawal-slips.read",
    "inventory.read",
    "reports.read",
  ],
};

describe("role permission matrix", () => {
  it.each(ALL_ROLES)("%s matches the approved permission set", (role) => {
    expect([...permissionsFor(role)].sort()).toEqual([...EXPECTED[role]].sort());
    for (const permission of ALL_PERMISSIONS) {
      expect(can(role, permission)).toBe(EXPECTED[role].includes(permission));
    }
  });

  it("admin can do every action including users.manage", () => {
    expect(WRITES.every((permission) => can("admin", permission))).toBe(true);
    expect(canAccessModule("admin", "users")).toBe(true);
  });

  it("sales writes customers, items, SO, invoice, and ATW but not other master data", () => {
    expect(can("sales", "customers.read")).toBe(true);
    expect(can("sales", "customers.write")).toBe(true);
    expect(can("sales", "items.read")).toBe(true);
    expect(can("sales", "items.write")).toBe(true);
    expect(canAccessModule("sales", "customers")).toBe(true);
    expect(canAccessModule("sales", "items")).toBe(true);
    expect(can("sales", "sales-orders.write")).toBe(true);
    expect(can("sales", "invoices.write")).toBe(true);
    expect(can("sales", "atw-dr.write")).toBe(true);
    expect(can("sales", "suppliers.read")).toBe(false);
    expect(can("sales", "suppliers.write")).toBe(false);
    expect(can("sales", "warehouses.read")).toBe(false);
    expect(can("sales", "warehouses.write")).toBe(false);
    expect(canAccessModule("sales", "suppliers")).toBe(false);
    expect(canAccessModule("sales", "warehouses")).toBe(false);
    expect(can("sales", "purchase-orders.read")).toBe(true);
    expect(can("sales", "purchase-orders.write")).toBe(false);
    expect(can("sales", "bills-of-lading.write")).toBe(false);
    expect(can("sales", "reports.read")).toBe(false);
    expect(can("sales", "withdrawal-slips.write")).toBe(false);
    expect(can("sales", "users.manage")).toBe(false);
    expect(can("sales", "imports.manage")).toBe(false);
    expect(canAccessModule("sales", "users")).toBe(false);
    expect(can("sales", "inventory.read")).toBe(true);
    expect(can("sales", "inventory.write")).toBe(false);
  });

  it("warehouse writes withdrawal slips only", () => {
    expect(can("warehouse", "withdrawal-slips.write")).toBe(true);
    expect(can("warehouse", "sales-orders.write")).toBe(false);
    expect(can("warehouse", "invoices.write")).toBe(false);
    expect(can("warehouse", "atw-dr.write")).toBe(false);
    expect(can("warehouse", "bills-of-lading.write")).toBe(false);
    expect(can("warehouse", "variances.write")).toBe(true);
    expect(canAccessModule("warehouse", "customers")).toBe(false);
    expect(can("warehouse", "items.write")).toBe(false);
    expect(can("warehouse", "users.manage")).toBe(false);
    expect(canAccessModule("warehouse", "users")).toBe(false);
    expect(canAccessModule("warehouse", "withdrawal-slips")).toBe(true);
    expect(can("warehouse", "inventory.write")).toBe(true);
    expect(canAccessModule("warehouse", "inventory")).toBe(true);
  });

  it("accounting is view-only and cannot open Users admin", () => {
    expect(WRITES.every((permission) => can("accounting", permission) === false)).toBe(true);
    expect(canAccessModule("accounting", "users")).toBe(false);
    expect(canAccessModule("accounting", "customers")).toBe(false);
    expect(canAccessModule("accounting", "reports")).toBe(true);
    expect(canAccessModule("accounting", "sales-orders")).toBe(true);
  });

  it("every authenticated role can open dashboard", () => {
    const dashboard: ModuleKey = "dashboard";
    for (const role of ALL_ROLES) {
      expect(canAccessModule(role, dashboard)).toBe(true);
    }
  });
});
