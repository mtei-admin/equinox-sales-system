import { describe, expect, it } from "vitest";
import { receivingLineSchema } from "@/lib/validation/schemas";

const line = {
  bol_item_id: "11111111-1111-4111-8111-111111111111",
  good_qty: 20,
  damaged_qty: 2,
  remarks: "damaged",
};

describe("damaged receiving units", () => {
  it("requires one serial for each damaged unit", () => {
    const parsed = receivingLineSchema.safeParse({
      ...line,
      units: [{ identifier: "A-1" }, { identifier: "A-2" }],
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a shortage of serials and a repeated serial", () => {
    expect(receivingLineSchema.safeParse({ ...line, units: [{ identifier: "A-1" }] }).success).toBe(false);
    expect(receivingLineSchema.safeParse({
      ...line,
      units: [{ identifier: "A-1" }, { identifier: "a-1" }],
    }).success).toBe(false);
    expect(receivingLineSchema.safeParse({ ...line, damaged_qty: 1.5, units: [{ identifier: "A-1" }] }).success).toBe(false);
  });
});
