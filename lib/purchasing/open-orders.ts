export const OPEN_PURCHASE_ORDER_STATUSES = [
  "for_approval",
  "approved",
  "partially_shipped",
  "fully_shipped",
  "partially_received",
] as const;

export function openPurchaseOrders<T extends { status: string }>(rows: T[]) {
  const open = new Set<string>(OPEN_PURCHASE_ORDER_STATUSES);
  return rows.filter((row) => open.has(row.status));
}
