import { listCompanyStock, listWarehouseHold, listWarehouseOnHand, listWarehouses } from "@/lib/data/queries";
import { exportFormat, exportResponse, requireExport } from "@/lib/exports/respond";
import { stockOnHandLines } from "@/lib/inventory/presentation";
import { stockOnHandDocument } from "@/lib/reports/stock-export";

export async function GET(request: Request) {
  const auth = await requireExport("inventory.read");
  if (auth.error) return auth.error;
  const url = new URL(request.url);
  const format = exportFormat(url.searchParams.get("format"));
  if (!format) return new Response("Choose Excel or PDF", { status: 400 });
  const selected = url.searchParams.get("warehouse") || "all";
  const [company, warehouses, onHand, hold] = await Promise.all([
    listCompanyStock(),
    listWarehouses(),
    listWarehouseOnHand(),
    listWarehouseHold(),
  ]);
  const warehouse = warehouses.find((row) => row.id === selected) ?? null;
  const lines = stockOnHandLines(company, warehouse?.id ?? null, onHand, hold);
  const document = stockOnHandDocument({
    warehouseName: warehouse?.name ?? null,
    company,
    lines,
  });
  return exportResponse(document, format, format === "xlsx" ? "stock-on-hand.xlsx" : "stock-on-hand.pdf");
}
