import { listActiveUsers, listCustomers } from "@/lib/data/queries";
import { loadOperationsSnapshot } from "@/lib/data/reports";
import { exportFormat, exportResponse, requireExport } from "@/lib/exports/respond";
import { listWorkbenchPurchaseOrders } from "@/lib/purchasing/queries";
import { operationsReportDocument } from "@/lib/reports/operations-export";
import { parseReportFilters } from "@/lib/reports/filters";

export async function GET(request: Request) {
  const auth = await requireExport("reports.read");
  if (auth.error) return auth.error;
  const url = new URL(request.url);
  const format = exportFormat(url.searchParams.get("format"));
  if (!format) return new Response("Choose Excel or PDF", { status: 400 });
  const filters = parseReportFilters(url.searchParams);
  const [snapshot, customers, employees, purchaseOrders] = await Promise.all([
    loadOperationsSnapshot(filters),
    listCustomers({ q: "", status: "active" }),
    listActiveUsers(),
    listWorkbenchPurchaseOrders(),
  ]);
  const customer = customers.find((row) => row.id === filters.customer_id);
  const employee = employees.find((row) => row.id === filters.sales_employee_id);
  const document = operationsReportDocument({
    filters,
    customerName: customer?.name ?? "",
    employeeName: employee ? employee.full_name || employee.username : "",
    orders: snapshot.orders,
    invoices: snapshot.invoices,
    atw: snapshot.atw,
    purchaseOrders,
  });
  return exportResponse(document, format, format === "xlsx" ? "reports.xlsx" : "reports.pdf");
}
