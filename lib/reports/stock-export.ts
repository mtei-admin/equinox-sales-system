import type { ExportDocument } from "@/lib/exports/document";
import {
  companyStockTotals,
  type CompanyStockRow,
  type StockLine,
} from "@/lib/inventory/presentation";

const HOLD = "Stock on hold";
const INCOMING = "Incoming (company-wide)";

export function stockOnHandDocument(input: {
  warehouseName: string | null;
  company: CompanyStockRow[];
  lines: StockLine[];
}): ExportDocument {
  const warehouse = input.warehouseName;
  const totals = companyStockTotals(input.company);
  const itemColumns = warehouse
    ? [
        { key: "item", header: "Item" },
        { key: "brand", header: "Brand" },
        { key: "model", header: "Model" },
        { key: "barcode", header: "Barcode" },
        { key: "on_hand", header: "On hand", numeric: true },
        { key: "committed", header: "Committed", numeric: true },
        { key: "available", header: "Available", numeric: true },
        { key: "on_hold", header: HOLD, numeric: true },
        { key: "incoming", header: INCOMING, numeric: true },
        { key: "status", header: "Status" },
      ]
    : [
        { key: "item", header: "Item" },
        { key: "brand", header: "Brand" },
        { key: "model", header: "Model" },
        { key: "barcode", header: "Barcode" },
        { key: "on_hand", header: "On hand", numeric: true },
        { key: "incoming", header: INCOMING, numeric: true },
        { key: "committed", header: "Committed", numeric: true },
        { key: "unallocated", header: "Unallocated", numeric: true },
        { key: "available", header: "Available", numeric: true },
        { key: "on_hold", header: HOLD, numeric: true },
        { key: "status", header: "Status" },
      ];
  return {
    title: "Stock on hand",
    filters: [{ label: "Warehouse", value: warehouse ?? "All warehouses" }],
    tables: [
      {
        title: "All warehouses",
        columns: [
          { key: "label", header: "Scope" },
          { key: "on_hand", header: "On hand", numeric: true },
          { key: "incoming", header: INCOMING, numeric: true },
          { key: "committed", header: "Committed", numeric: true },
          { key: "unallocated", header: "Unallocated", numeric: true },
          { key: "available", header: "Available", numeric: true },
        ],
        rows: [
          {
            label: "All warehouses",
            on_hand: totals.on_hand,
            incoming: totals.incoming,
            committed: totals.committed,
            unallocated: totals.unallocated,
            available: totals.available,
          },
        ],
      },
      {
        title: warehouse ? warehouse : "Items",
        columns: itemColumns,
        rows: input.lines.map((line) => ({
          item: line.item_name,
          brand: line.brand ?? "",
          model: line.model ?? "",
          barcode: line.barcode ?? "",
          on_hand: line.on_hand,
          incoming: line.incoming,
          committed: line.committed,
          unallocated: line.unallocated,
          available: line.available,
          on_hold: line.on_hold === null ? "Unavailable" : line.on_hold,
          status: line.item_status,
        })),
      },
    ],
  };
}
