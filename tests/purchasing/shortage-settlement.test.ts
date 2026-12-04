import { describe, expect, it } from "vitest";
import { receivingReportSchema, shortageSettlementSchema } from "@/lib/validation/schemas";

const id = "11111111-1111-4111-8111-111111111111";
const lineId = "22222222-2222-4222-8222-222222222222";

describe("shortage settlement", () => {
  it("requires an explicit confirmed quantity", () => {
    expect(shortageSettlementSchema.safeParse({
      id,
      quantity: "",
      remarks: "credit",
      confirm: "yes",
    }).success).toBe(false);
    expect(shortageSettlementSchema.safeParse({
      id,
      quantity: "6",
      remarks: "credit",
      confirm: "",
    }).success).toBe(false);
    const parsed = shortageSettlementSchema.safeParse({
      id,
      quantity: "6",
      remarks: "credit for 6",
      confirm: "yes",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.quantity).toBe(6);
  });
});

describe("receiving report warehouse", () => {
  const report = {
    bill_of_lading_id: id,
    receiving_date: "2026-12-01",
    lines: [{ bol_item_id: lineId, good_qty: 60, damaged_qty: 0 }],
  };

  it("requires exactly one warehouse", () => {
    expect(receivingReportSchema.safeParse(report).success).toBe(false);
    expect(receivingReportSchema.safeParse({ ...report, warehouse_id: "" }).success).toBe(false);
    expect(receivingReportSchema.safeParse({ ...report, warehouse_id: id }).success).toBe(true);
  });
});