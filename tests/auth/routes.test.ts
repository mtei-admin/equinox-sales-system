import { describe, expect, it } from "vitest";
import { accessForPath, canAccessPath, isPublicPath, safeNextPath } from "@/lib/auth/routes";
import { ALL_ROLES } from "@/lib/permissions/roles";
import type { UserRole } from "@/types/database";

const CASES: { path: string; allowed: UserRole[] }[] = [
  { path: "/dashboard", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/profile", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/users", allowed: ["admin"] },
  { path: "/users/abc", allowed: ["admin"] },
  { path: "/api/users/invite", allowed: ["admin"] },
  { path: "/api/users/reset-password", allowed: ["admin"] },
  { path: "/customers/import", allowed: ["admin"] },
  { path: "/customers/import/template", allowed: ["admin"] },
  { path: "/customers", allowed: ["admin", "sales"] },
  { path: "/customers/new", allowed: ["admin", "sales"] },
  { path: "/customers/abc/edit", allowed: ["admin", "sales"] },
  { path: "/customers/abc", allowed: ["admin", "sales"] },
  { path: "/items", allowed: ["admin", "sales"] },
  { path: "/suppliers", allowed: ["admin"] },
  { path: "/suppliers/new", allowed: ["admin"] },
  { path: "/suppliers/abc/edit", allowed: ["admin"] },
  { path: "/warehouses", allowed: ["admin"] },
  { path: "/purchase-orders", allowed: ["admin", "sales", "accounting"] },
  { path: "/purchase-orders/new", allowed: ["admin"] },
  { path: "/purchase-orders/abc/edit", allowed: ["admin"] },
  { path: "/bills-of-lading", allowed: ["admin", "sales", "accounting"] },
  { path: "/bills-of-lading/new", allowed: ["admin"] },
  { path: "/variances", allowed: ["admin", "warehouse", "accounting"] },
  { path: "/receiving-reports", allowed: ["admin", "warehouse", "accounting"] },
  { path: "/receiving-reports/new", allowed: ["admin", "warehouse"] },
  { path: "/receiving-reports/receive/abc", allowed: ["admin", "warehouse"] },
  { path: "/items/import", allowed: ["admin"] },
  { path: "/items/import/template", allowed: ["admin"] },
  { path: "/items/new", allowed: ["admin", "sales"] },
  { path: "/items/abc/edit", allowed: ["admin", "sales"] },
  { path: "/quotations", allowed: ["admin", "sales", "accounting"] },
  { path: "/quotations/new", allowed: ["admin", "sales"] },
  { path: "/quotations/abc/edit", allowed: ["admin", "sales"] },
  { path: "/quotations/abc", allowed: ["admin", "sales", "accounting"] },
  { path: "/sales-orders", allowed: ["admin", "sales", "accounting"] },
  { path: "/sales-orders/new", allowed: ["admin", "sales"] },
  { path: "/sales-orders/abc/edit", allowed: ["admin", "sales"] },
  { path: "/sales-orders/abc", allowed: ["admin", "sales", "accounting"] },
  { path: "/invoices", allowed: ["admin", "sales", "accounting"] },
  { path: "/invoices/new", allowed: ["admin", "sales"] },
  { path: "/invoices/abc", allowed: ["admin", "sales", "accounting"] },
  { path: "/invoices/abc/print", allowed: ["admin", "sales", "accounting"] },
  { path: "/atw-dr", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/atw-dr/new", allowed: ["admin", "sales"] },
  { path: "/atw-dr/abc", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/atw-dr/abc/print", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/withdrawal-slips", allowed: ["admin", "warehouse", "accounting"] },
  { path: "/withdrawal-slips/new", allowed: ["admin", "warehouse"] },
  { path: "/withdrawal-slips/abc", allowed: ["admin", "warehouse", "accounting"] },
  { path: "/withdrawal-slips/abc/print", allowed: ["admin", "warehouse", "accounting"] },
  { path: "/withdrawal-slips/abc/edit", allowed: ["admin", "warehouse"] },
  { path: "/inventory", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/inventory/export", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/inventory/print", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/inventory/reconciliation", allowed: ["admin", "warehouse"] },
  { path: "/inventory/adjustments", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/inventory/adjustments/new", allowed: ["admin", "warehouse"] },
  { path: "/inventory/adjustments/abc", allowed: ["admin", "sales", "warehouse", "accounting"] },
  { path: "/inventory/adjustments/abc/edit", allowed: ["admin", "warehouse"] },
  { path: "/reports", allowed: ["admin", "accounting"] },
  { path: "/reports/export", allowed: ["admin", "accounting"] },
];

describe("protected routes", () => {
  it("treats login and health as public", () => {
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/api/health")).toBe(true);
    expect(isPublicPath("/api/auth/sign-out")).toBe(true);
    expect(isPublicPath("/offline")).toBe(true);
    expect(isPublicPath("/sw.js")).toBe(true);
    expect(isPublicPath("/manifest.webmanifest")).toBe(true);
    expect(isPublicPath("/dashboard")).toBe(false);
    expect(accessForPath("/login")).toBe("public");
  });

  it.each(CASES)("$path allows only the approved roles", ({ path, allowed }) => {
    for (const role of ALL_ROLES) {
      expect(canAccessPath(role, path)).toBe(allowed.includes(role));
    }
  });

  it("does not let /customers match a shorter prefix of /customer", () => {
    expect(accessForPath("/customers/new")).toBe("customers.write");
    expect(accessForPath("/customers/abc")).toBe("customers.read");
    expect(accessForPath("/customers/abc/edit")).toBe("customers.write");
    expect(accessForPath("/items/abc/edit")).toBe("items.write");
    expect(accessForPath("/quotations/abc/edit")).toBe("quotations.write");
    expect(accessForPath("/sales-orders/abc/edit")).toBe("sales-orders.write");
    expect(accessForPath("/withdrawal-slips/abc/edit")).toBe("withdrawal-slips.write");
    expect(accessForPath("/users/abc")).toBe("users.manage");
  });
});

describe("safeNextPath", () => {
  it("allows in-app paths and rejects open redirects", () => {
    expect(safeNextPath("/profile")).toBe("/profile");
    expect(safeNextPath("/users")).toBe("/users");
    expect(safeNextPath(null)).toBe("/dashboard");
    expect(safeNextPath("https://evil.example")).toBe("/dashboard");
    expect(safeNextPath("//evil.example")).toBe("/dashboard");
    expect(safeNextPath("/login")).toBe("/dashboard");
  });
});
