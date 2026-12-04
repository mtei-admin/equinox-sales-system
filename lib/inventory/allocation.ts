function roundQty(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export type AllocationLine = {
  id: string;
  warehouse: string;
  quantity: number;
  status: "draft" | "released" | "cancelled";
};

export type AllocationSlip = {
  id: string;
  allocationId: string;
  warehouse: string;
  quantity: number;
  status: "draft" | "issued" | "cancelled";
};

export type CommitmentLedger = {
  soStatus: "draft" | "open" | "closed" | "cancelled";
  soQuantity: number;
  allocations: AllocationLine[];
  slips: AllocationSlip[];
  onHand: Record<string, number>;
};

function issuedQty(slips: AllocationSlip[], allocationId: string) {
  return slips
    .filter((slip) => slip.allocationId === allocationId && slip.status === "issued")
    .reduce((sum, slip) => sum + slip.quantity, 0);
}

function soCommits(status: CommitmentLedger["soStatus"]) {
  return status === "open" || status === "closed";
}

export function companyCommitted(ledger: CommitmentLedger) {
  if (!soCommits(ledger.soStatus)) return 0;
  const issued = ledger.slips
    .filter((slip) => slip.status === "issued")
    .reduce((sum, slip) => sum + slip.quantity, 0);
  return roundQty(ledger.soQuantity - issued);
}

export function warehouseCommitted(ledger: CommitmentLedger, warehouse: string) {
  if (!soCommits(ledger.soStatus)) return 0;
  return roundQty(
    ledger.allocations
      .filter((line) => line.warehouse === warehouse && (line.status === "draft" || line.status === "released"))
      .reduce((sum, line) => sum + (line.quantity - issuedQty(ledger.slips, line.id)), 0),
  );
}

export function unallocatedCommitted(ledger: CommitmentLedger) {
  const warehouses = new Set(ledger.allocations.map((line) => line.warehouse));
  const allocated = [...warehouses].reduce((sum, warehouse) => sum + warehouseCommitted(ledger, warehouse), 0);
  return roundQty(companyCommitted(ledger) - allocated);
}

export function warehouseOnHand(ledger: CommitmentLedger, warehouse: string) {
  return roundQty(ledger.onHand[warehouse] ?? 0);
}

export function issueSlip(ledger: CommitmentLedger, slipId: string): CommitmentLedger {
  const slip = ledger.slips.find((row) => row.id === slipId);
  if (!slip || slip.status !== "draft") {
    throw new Error("Only a draft withdrawal slip can be issued");
  }
  const allocation = ledger.allocations.find((line) => line.id === slip.allocationId);
  if (!allocation || allocation.warehouse !== slip.warehouse) {
    throw new Error("Withdrawal slip warehouse must match the ATW/DR line warehouse");
  }
  const remaining = allocation.quantity - issuedQty(ledger.slips, allocation.id);
  if (slip.quantity > remaining) {
    throw new Error("Withdrawal quantity exceeds the warehouse allocation");
  }
  const onHand = warehouseOnHand(ledger, slip.warehouse);
  if (slip.quantity > onHand) {
    throw new Error("On-hand quantity is less than withdrawal");
  }
  return {
    ...ledger,
    onHand: { ...ledger.onHand, [slip.warehouse]: roundQty(onHand - slip.quantity) },
    slips: ledger.slips.map((row) => (row.id === slipId ? { ...row, status: "issued" } : row)),
  };
}

export function cancelIssuedSlip(ledger: CommitmentLedger, slipId: string): CommitmentLedger {
  const slip = ledger.slips.find((row) => row.id === slipId);
  if (!slip || slip.status === "cancelled") {
    throw new Error("Withdrawal slip cannot be cancelled");
  }
  const onHand = warehouseOnHand(ledger, slip.warehouse);
  return {
    ...ledger,
    onHand:
      slip.status === "issued"
        ? { ...ledger.onHand, [slip.warehouse]: roundQty(onHand + slip.quantity) }
        : ledger.onHand,
    slips: ledger.slips.map((row) => (row.id === slipId ? { ...row, status: "cancelled" } : row)),
  };
}
