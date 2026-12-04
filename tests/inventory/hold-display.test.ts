import { describe, expect, it } from "vitest";
import { stockOnHoldValue } from "@/lib/inventory/presentation";

describe("stock on hold display", () => {
  it("shows zero only after a successful query", () => {
    expect(stockOnHoldValue(true, 0)).toBe(0);
    expect(stockOnHoldValue(true, undefined)).toBe(0);
    expect(stockOnHoldValue(true, 5)).toBe(5);
  });

  it("stays unavailable when the query fails", () => {
    expect(stockOnHoldValue(false, undefined)).toBeNull();
    expect(stockOnHoldValue(false, 0)).toBeNull();
  });
});
