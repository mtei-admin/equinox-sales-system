import { describe, expect, it } from "vitest";
import {
  cancelIssuedSlip,
  companyCommitted,
  issueSlip,
  unallocatedCommitted,
  warehouseCommitted,
  warehouseOnHand,
  type CommitmentLedger,
} from "@/lib/inventory/allocation";

const davao = "DAVAO";
const cebu = "CEBU";

function snapshot(ledger: CommitmentLedger) {
  return {
    company: companyCommitted(ledger),
    unallocated: unallocatedCommitted(ledger),
    davaoCommitted: warehouseCommitted(ledger, davao),
    cebuCommitted: warehouseCommitted(ledger, cebu),
    davaoOnHand: warehouseOnHand(ledger, davao),
    cebuOnHand: warehouseOnHand(ledger, cebu),
  };
}

describe("ATW line allocation and withdrawal release", () => {
  const opened: CommitmentLedger = {
    soStatus: "open",
    soQuantity: 10,
    allocations: [],
    slips: [],
    onHand: { DAVAO: 10, CEBU: 10 },
  };

  it("keeps an open sales order unallocated until ATW lines name a warehouse", () => {
    expect(snapshot(opened)).toEqual({
      company: 10,
      unallocated: 10,
      davaoCommitted: 0,
      cebuCommitted: 0,
      davaoOnHand: 10,
      cebuOnHand: 10,
    });
  });

  it("allocates 6 to DAVAO and 4 to CEBU without changing on hand", () => {
    const allocated: CommitmentLedger = {
      ...opened,
      allocations: [
        { id: "davao-line", warehouse: davao, quantity: 6, status: "released" },
        { id: "cebu-line", warehouse: cebu, quantity: 4, status: "released" },
      ],
    };
    expect(snapshot(allocated)).toEqual({
      company: 10,
      unallocated: 0,
      davaoCommitted: 6,
      cebuCommitted: 4,
      davaoOnHand: 10,
      cebuOnHand: 10,
    });
    expect(snapshot(allocated).davaoCommitted + snapshot(allocated).cebuCommitted + snapshot(allocated).unallocated).toBe(10);
  });

  it("releases 2 from DAVAO once on issue, leaves CEBU unchanged, and restores both on cancel", () => {
    const draft: CommitmentLedger = {
      ...opened,
      allocations: [
        { id: "davao-line", warehouse: davao, quantity: 6, status: "released" },
        { id: "cebu-line", warehouse: cebu, quantity: 4, status: "released" },
      ],
      slips: [{ id: "ws-2", allocationId: "davao-line", warehouse: davao, quantity: 2, status: "draft" }],
    };
    expect(snapshot(draft).davaoCommitted).toBe(6);
    expect(snapshot(draft).davaoOnHand).toBe(10);

    const issued = issueSlip(draft, "ws-2");
    expect(snapshot(issued)).toEqual({
      company: 8,
      unallocated: 0,
      davaoCommitted: 4,
      cebuCommitted: 4,
      davaoOnHand: 8,
      cebuOnHand: 10,
    });

    expect(() => issueSlip(issued, "ws-2")).toThrow(/draft withdrawal slip/);
    expect(snapshot(issued).davaoOnHand).toBe(8);
    expect(snapshot(issued).company).toBe(8);

    const cancelled = cancelIssuedSlip(issued, "ws-2");
    expect(snapshot(cancelled)).toEqual({
      company: 10,
      unallocated: 0,
      davaoCommitted: 6,
      cebuCommitted: 4,
      davaoOnHand: 10,
      cebuOnHand: 10,
    });
    expect(() => cancelIssuedSlip(cancelled, "ws-2")).toThrow(/cannot be cancelled/);
    expect(snapshot(cancelled).davaoOnHand).toBe(10);
  });
});
