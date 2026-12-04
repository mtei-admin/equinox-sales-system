import type { AtwStatus, WsStatus } from "@/types/database";

export type AtwLineForSlip = {
  id: string;
  quantity: number;
  withdrawn?: number;
  warehouse_id?: string;
};

export type WsLineQty = {
  atw_item_id: string;
  quantity: number;
};

export type ActiveSlip = {
  atw_id: string;
  status: WsStatus;
};

export function atwHasActiveWithdrawalSlip(atwId: string, slips: ActiveSlip[]) {
  return slips.some((slip) => slip.atw_id === atwId && slip.status !== "cancelled");
}

export function remainingAtwQty(line: AtwLineForSlip) {
  return Math.round((line.quantity - (line.withdrawn ?? 0) + Number.EPSILON) * 100) / 100;
}

export function assertWsQuantitiesWithinAllocation(
  atwLines: AtwLineForSlip[],
  wsLines: WsLineQty[],
  warehouseId?: string,
) {
  if (wsLines.length < 1) {
    throw new Error("At least one line is required");
  }
  for (const wsLine of wsLines) {
    const atwLine = atwLines.find((line) => line.id === wsLine.atw_item_id);
    if (!atwLine) {
      throw new Error("Withdrawal slip line does not belong to the ATW/DR");
    }
    if (warehouseId && atwLine.warehouse_id && atwLine.warehouse_id !== warehouseId) {
      throw new Error("Withdrawal slip warehouse must match the ATW/DR line warehouse");
    }
    const remaining = remainingAtwQty(atwLine);
    if (wsLine.quantity > remaining + 1e-9) {
      throw new Error(
        `Withdrawal slip quantity ${wsLine.quantity} must match the ATW/DR line or be lower`,
      );
    }
  }
}

export function assertCanCreateWithdrawalSlip(
  atwStatus: AtwStatus | string,
  atwLines: AtwLineForSlip[],
  nextLines?: WsLineQty[],
  warehouseId?: string,
) {
  if (atwStatus !== "released") {
    throw new Error("Withdrawal slip requires a released ATW/DR");
  }
  if (!atwLines.some((line) => remainingAtwQty(line) > 0)) {
    throw new Error("This ATW/DR already has a withdrawal slip");
  }
  if (nextLines && nextLines.length > 0) {
    assertWsQuantitiesWithinAllocation(atwLines, nextLines, warehouseId);
  }
}

export function assertCanUpdateWithdrawalSlip(status: WsStatus | string) {
  if (status !== "draft") {
    throw new Error("Only a draft withdrawal slip can be edited");
  }
}

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string) {
  return UUID_RE.test(value.trim());
}

export function atwLookupMatches(
  q: string,
  doc: { id: string; atw_number: string; document_type: "atw" | "dr" },
) {
  const needle = q.trim().toLowerCase();
  if (!needle) return false;
  if (doc.id.toLowerCase() === needle) return true;
  return doc.atw_number.toLowerCase().includes(needle);
}
