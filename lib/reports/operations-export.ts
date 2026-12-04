import { filterValue, type ExportDocument } from "@/lib/exports/document";
import { openPurchaseOrders } from "@/lib/purchasing/open-orders";
import type { ReportFilters } from "@/lib/reports/filters";
import {
  atwAwaitingWithdrawal,
  pipelineTotals,
  remainingInvoices,
  remainingSalesOrders,
  type PipelineAtw,
  type PipelineInvoice,
  type PipelineOrder,
} from "@/lib/reports/pipeline";

export function operationsReportDocument(input: {
  filters: ReportFilters;
  customerName: string;
  employeeName: string;
  orders: PipelineOrder[];
  invoices: PipelineInvoice[];
  atw: PipelineAtw[];
  purchaseOrders: { po_number: string; supplier_name: string; status: string; grand_total: number }[];
}): ExportDocument {
  const orders = remainingSalesOrders(input.orders);
  const invoices = remainingInvoices(input.invoices);
  const awaiting = atwAwaitingWithdrawal(input.atw);
  const openOrders = openPurchaseOrders(input.purchaseOrders);
  const totals = pipelineTotals(input.orders, input.invoices, input.atw);
  return {
    title: "Reports",
    filters: [
      { label: "From date", value: filterValue(input.filters.date_from, "Any") },
      { label: "To date", value: filterValue(input.filters.date_to, "Any") },
      { label: "Customer", value: filterValue(input.customerName, "All customers") },
      { label: "Sales employee", value: filterValue(input.employeeName, "All employees") },
      { label: "Document number", value: filterValue(input.filters.number, "Any") },
      { label: "Status", value: input.filters.status === "all" ? "All statuses" : input.filters.status },
      { label: "Open purchase orders", value: "All open purchase orders. Sales filters do not apply to this list." },
    ],
    tables: [
      {
        title: "Summary",
        totals: false,
        columns: [
          { key: "label", header: "Figure" },
          { key: "count", header: "Count", numeric: true },
          { key: "quantity", header: "Quantity", numeric: true },
        ],
        rows: [
          { label: "Remaining sales orders", count: totals.remaining_so_count, quantity: totals.remaining_so_qty },
          { label: "Remaining posted invoices", count: totals.remaining_invoice_count, quantity: totals.remaining_invoice_qty },
          { label: "ATW/DR awaiting slip", count: totals.awaiting_withdrawal_count, quantity: "" },
        ],
      },
      {
        title: "Sales orders with remaining quantity",
        columns: [
          { key: "number", header: "Number" },
          { key: "customer", header: "Customer" },
          { key: "date", header: "Date" },
          { key: "status", header: "Status" },
          { key: "quantity", header: "Remaining qty", numeric: true },
          { key: "total", header: "Total", numeric: true },
        ],
        rows: orders.map((order) => ({
          number: order.so_number,
          customer: order.customer_name,
          date: order.order_date,
          status: order.status,
          quantity: order.remaining_qty,
          total: order.grand_total,
        })),
      },
      {
        title: "Posted invoices with remaining quantity",
        columns: [
          { key: "number", header: "Number" },
          { key: "customer", header: "Customer" },
          { key: "date", header: "Date" },
          { key: "status", header: "Status" },
          { key: "quantity", header: "Remaining qty", numeric: true },
          { key: "total", header: "Total", numeric: true },
        ],
        rows: invoices.map((invoice) => ({
          number: invoice.invoice_number,
          customer: invoice.customer_name,
          date: invoice.order_date,
          status: invoice.status,
          quantity: invoice.remaining_qty,
          total: invoice.grand_total,
        })),
      },
      {
        title: "Open purchase orders",
        columns: [
          { key: "number", header: "PO number" },
          { key: "supplier", header: "Supplier" },
          { key: "status", header: "Status" },
          { key: "total", header: "Amount", numeric: true },
        ],
        rows: openOrders.map((order) => ({
          number: order.po_number,
          supplier: order.supplier_name,
          status: order.status,
          total: order.grand_total,
        })),
      },
      {
        title: "ATW DR awaiting withdrawal slip",
        columns: [
          { key: "number", header: "Number" },
          { key: "type", header: "Type" },
          { key: "customer", header: "Customer" },
          { key: "date", header: "Date" },
          { key: "status", header: "Status" },
          { key: "quantity", header: "Quantity", numeric: true },
          { key: "total", header: "Total", numeric: true },
        ],
        rows: awaiting.map((doc) => ({
          number: doc.atw_number,
          type: doc.document_type,
          customer: doc.customer_name,
          date: doc.order_date,
          status: doc.status,
          quantity: doc.total_quantity,
          total: doc.grand_total,
        })),
      },
    ],
  };
}
