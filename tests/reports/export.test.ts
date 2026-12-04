import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { PDFDocument } from "pdf-lib";
import { canAccessPath } from "@/lib/auth/routes";
import { workbookFor } from "@/lib/exports/excel";
import { pdfFor } from "@/lib/exports/pdf";
import type { CompanyStockRow, WarehouseOnHand } from "@/lib/inventory/presentation";
import { companyStockTotals, stockOnHandLines } from "@/lib/inventory/presentation";
import { openPurchaseOrders } from "@/lib/purchasing/open-orders";
import { reportExportPath } from "@/lib/reports/filters";
import { operationsReportDocument } from "@/lib/reports/operations-export";
import { pipelineTotals } from "@/lib/reports/pipeline";
import { stockOnHandDocument } from "@/lib/reports/stock-export";
import type { PipelineAtw, PipelineInvoice, PipelineOrder } from "@/lib/reports/pipeline";

const warehouseId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function companyRow(overrides: Partial<CompanyStockRow> = {}): CompanyStockRow {
  return {
    item_id: "item-1",
    item_name: "Copper Pipe",
    brand: "Equinox",
    model: "CP-1",
    barcode: "000123",
    item_status: "active",
    on_hand: 20,
    incoming: 7,
    reserved: 5,
    unallocated: 2,
    available: 15,
    quarantine: 0,
    ...overrides,
  };
}

function order(overrides: Partial<PipelineOrder> = {}): PipelineOrder {
  return {
    id: "so-1",
    so_number: "SO-2026-0001",
    customer_id: "cust-1",
    customer_name: "Northwind",
    order_date: "2026-03-01",
    sales_employee_id: "emp-1",
    sales_employee_name: "Ana",
    status: "open",
    total_quantity: 10,
    grand_total: 100,
    remaining_qty: 4,
    ...overrides,
  };
}

function invoice(overrides: Partial<PipelineInvoice> = {}): PipelineInvoice {
  return {
    id: "inv-1",
    invoice_number: "INV-1",
    sales_order_id: "so-1",
    customer_id: "cust-1",
    customer_name: "Northwind",
    order_date: "2026-03-02",
    sales_employee_id: "emp-1",
    sales_employee_name: "Ana",
    status: "posted",
    total_quantity: 6,
    grand_total: 60,
    remaining_qty: 2,
    ...overrides,
  };
}

function atw(overrides: Partial<PipelineAtw> = {}): PipelineAtw {
  return {
    id: "atw-1",
    atw_number: "ATW-1",
    document_type: "ATW",
    invoice_id: "inv-1",
    customer_id: "cust-1",
    customer_name: "Northwind",
    order_date: "2026-03-03",
    sales_employee_id: "emp-1",
    sales_employee_name: "Ana",
    status: "released",
    total_quantity: 3,
    grand_total: 30,
    has_active_slip: false,
    active_withdrawal_slip_id: null,
    ...overrides,
  };
}

function pdfPlainText(pdf: Buffer) {
  const bytes = Buffer.from(pdf);
  const marker = Buffer.from("stream");
  const endMarker = Buffer.from("endstream");
  let index = 0;
  let text = "";
  while (index < bytes.length) {
    const start = bytes.indexOf(marker, index);
    if (start < 0) break;
    let dataStart = start + marker.length;
    if (bytes[dataStart] === 13) dataStart += 1;
    if (bytes[dataStart] === 10) dataStart += 1;
    const end = bytes.indexOf(endMarker, dataStart);
    if (end < 0) break;
    let dataEnd = end;
    if (bytes[dataEnd - 1] === 10) dataEnd -= 1;
    if (bytes[dataEnd - 1] === 13) dataEnd -= 1;
    const slice = bytes.subarray(dataStart, dataEnd);
    try {
      text += inflateSync(slice).toString("latin1");
    } catch {
      text += slice.toString("latin1");
    }
    index = end + endMarker.length;
  }
  return text.replace(/<([0-9A-Fa-f]{2,})>/g, (_match, hex: string) => {
    if (hex.length % 2 !== 0) return "";
    let decoded = "";
    for (let cursor = 0; cursor < hex.length; cursor += 2) {
      const code = Number.parseInt(hex.slice(cursor, cursor + 2), 16);
      if (code > 0) decoded += String.fromCharCode(code);
    }
    return decoded;
  });
}

function findNumericRow(sheet: ExcelJS.Worksheet | undefined, firstCell: string) {
  if (!sheet) return 0;
  for (let number = 1; number <= sheet.rowCount; number += 1) {
    const row = sheet.getRow(number);
    if (row.getCell(1).value === firstCell && typeof row.getCell(2).value === "number") return number;
  }
  return 0;
}

function findRow(sheet: ExcelJS.Worksheet | undefined, firstCell: string) {
  if (!sheet) return 0;
  for (let number = 1; number <= sheet.rowCount; number += 1) {
    if (sheet.getRow(number).getCell(1).value === firstCell) return number;
  }
  return 0;
}

describe("stock on hand export", () => {
  const company = [
    companyRow(),
    companyRow({ item_id: "item-2", item_name: "Valve", on_hand: 4, incoming: 1, reserved: 1, unallocated: 0, available: 3 }),
  ];
  const onHand: WarehouseOnHand[] = [
    { warehouse_id: warehouseId, warehouse_name: "DAVAO", item_id: "item-1", on_hand: 8, reserved: 3, available: 5 },
    { warehouse_id: warehouseId, warehouse_name: "DAVAO", item_id: "item-2", on_hand: 1, reserved: 0, available: 1 },
  ];

  it("uses warehouse figures and keeps incoming company-wide", () => {
    const lines = stockOnHandLines(company, warehouseId, onHand, {
      ok: true,
      rows: [{ warehouse_id: warehouseId, item_id: "item-1", on_hold: 2 }],
    });
    const document = stockOnHandDocument({ warehouseName: "DAVAO", company, lines });
    const items = document.tables[1];
    expect(document.filters).toEqual([{ label: "Warehouse", value: "DAVAO" }]);
    expect(items?.rows[0]).toMatchObject({
      on_hand: 8,
      committed: 3,
      available: 5,
      on_hold: 2,
      incoming: 7,
    });
    expect(items?.columns.find((column) => column.key === "incoming")?.header).toBe("Incoming (company-wide)");
    const card = companyStockTotals(company);
    expect(document.tables[0]?.rows[0]).toMatchObject(card);
    const incomingTotal = lines.reduce((sum, line) => sum + line.incoming, 0);
    expect(incomingTotal).toBe(card.incoming);
  });

  it("preserves Unavailable when stock on hold cannot be loaded", () => {
    const lines = stockOnHandLines(company, warehouseId, onHand, { ok: false });
    const document = stockOnHandDocument({ warehouseName: "DAVAO", company, lines });
    expect(document.tables[1]?.rows.every((row) => row.on_hold === "Unavailable")).toBe(true);
  });

  it("exports an empty item list and numeric Excel cells", async () => {
    const lines = stockOnHandLines([], null, [], { ok: true, rows: [] });
    const document = stockOnHandDocument({ warehouseName: null, company: [], lines });
    expect(document.filters[0]?.value).toBe("All warehouses");
    expect(document.tables[1]?.rows).toEqual([]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await workbookFor(document)) as unknown as ExcelJS.Buffer);
    const summary = workbook.getWorksheet("All warehouses");
    expect(summary?.getRow(1).getCell(1).value).toBe("Stock on hand");
    const dataRow = findNumericRow(summary, "All warehouses");
    const onHandCell = summary?.getRow(dataRow).getCell(2);
    expect(onHandCell?.value).toBe(0);
    expect(typeof onHandCell?.value).toBe("number");
    const items = workbook.getWorksheet("Items");
    expect(items?.getSheetValues().flat().map(String)).toContain("No rows");
  });

  it("writes Unavailable and warehouse quantities as the Excel values", async () => {
    const lines = stockOnHandLines(company, warehouseId, onHand, { ok: false });
    const document = stockOnHandDocument({ warehouseName: "DAVAO", company, lines });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await workbookFor(document)) as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("DAVAO");
    const headerNumber = findRow(sheet, "Item");
    const header = sheet?.getRow(headerNumber);
    const headers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((index) => header?.getCell(index).value);
    expect(headers).toContain("Committed");
    expect(headers).toContain("Incoming (company-wide)");
    const data = sheet?.getRow(headerNumber + 1);
    const onHandIndex = headers.indexOf("On hand") + 1;
    const holdIndex = headers.indexOf("Stock on hold") + 1;
    const incomingIndex = headers.indexOf("Incoming (company-wide)") + 1;
    expect(data?.getCell(onHandIndex).value).toBe(8);
    expect(typeof data?.getCell(onHandIndex).value).toBe("number");
    expect(data?.getCell(incomingIndex).value).toBe(7);
    expect(data?.getCell(holdIndex).value).toBe("Unavailable");
  });

  it("keeps a long PDF readable on later pages", async () => {
    const many = Array.from({ length: 70 }, (_, index) => companyRow({
      item_id: `item-${index}`,
      item_name: `Catalog item ${index} with a long description for wrapping`,
      on_hand: index + 1,
      incoming: 1,
    }));
    const lines = stockOnHandLines(many, null, [], { ok: true, rows: [] });
    const pdf = await pdfFor(stockOnHandDocument({ warehouseName: null, company: many, lines }));
    const parsed = await PDFDocument.load(pdf);
    expect(parsed.getPageCount()).toBeGreaterThan(1);
    const text = pdfPlainText(pdf);
    expect(text).toContain("Stock on hand");
    expect(text).toContain("All warehouses");
    expect(text).toContain("Incoming (company-wide)");
    expect(text).toContain("Page ");
  });
});

describe("operations report export", () => {
  const filters = {
    date_from: "2026-03-01",
    date_to: "2026-03-31",
    customer_id: "cust-1",
    sales_employee_id: "emp-1",
    number: "SO-2026",
    status: "open" as const,
  };
  const orders = [order(), order({ id: "so-2", so_number: "SO-2026-0002", status: "cancelled", remaining_qty: 9 })];
  const invoices = [invoice(), invoice({ id: "inv-2", invoice_number: "INV-2", status: "draft", remaining_qty: 5 })];
  const docs = [atw(), atw({ id: "atw-2", atw_number: "ATW-2", has_active_slip: true })];
  const purchaseOrders = [
    ...Array.from({ length: 30 }, (_, index) => ({
      po_number: `PO-${index + 1}`,
      supplier_name: "Supplier",
      status: "approved",
      grand_total: 10,
    })),
    { po_number: "PO-CLOSED", supplier_name: "Supplier", status: "closed", grand_total: 99 },
  ];

  it("matches the screen totals and keeps every open purchase order", () => {
    const document = operationsReportDocument({
      filters,
      customerName: "Northwind",
      employeeName: "Ana",
      orders,
      invoices,
      atw: docs,
      purchaseOrders,
    });
    const totals = pipelineTotals(orders, invoices, docs);
    expect(document.title).toBe("Reports");
    expect(document.filters.map((filter) => filter.value)).toEqual([
      "2026-03-01",
      "2026-03-31",
      "Northwind",
      "Ana",
      "SO-2026",
      "open",
      "All open purchase orders. Sales filters do not apply to this list.",
    ]);
    expect(document.tables[0]?.rows[0]).toMatchObject({
      count: totals.remaining_so_count,
      quantity: totals.remaining_so_qty,
    });
    expect(document.tables[1]?.rows).toEqual([
      expect.objectContaining({ number: "SO-2026-0001", quantity: 4 }),
    ]);
    expect(document.tables[2]?.rows).toEqual([
      expect.objectContaining({ number: "INV-1", quantity: 2 }),
    ]);
    expect(document.tables[3]?.rows).toHaveLength(30);
    expect(document.tables[3]?.rows.some((row) => row.number === "PO-CLOSED")).toBe(false);
    expect(document.tables[4]?.rows).toEqual([
      expect.objectContaining({ number: "ATW-1", quantity: 3 }),
    ]);
    const quantityTotal = (document.tables[1]?.rows ?? []).reduce((sum, row) => sum + Number(row.quantity), 0);
    expect(quantityTotal).toBe(totals.remaining_so_qty);
    expect(openPurchaseOrders(purchaseOrders)).toHaveLength(30);
  });

  it("exports an empty filtered report", async () => {
    const document = operationsReportDocument({
      filters: { date_from: "", date_to: "", customer_id: "", sales_employee_id: "", number: "", status: "all" },
      customerName: "",
      employeeName: "",
      orders: [],
      invoices: [],
      atw: [],
      purchaseOrders: [],
    });
    expect(document.filters[0]?.value).toBe("Any");
    expect(document.tables[1]?.rows).toEqual([]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await workbookFor(document)) as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("Sales orders with remaining qua");
    expect(sheet?.getRow(1).getCell(1).value).toBe("Reports");
    const values = sheet?.getSheetValues().flat().map(String) ?? [];
    expect(values).toContain("No rows");
  });

  it("puts the active filters on the download link", () => {
    expect(reportExportPath(filters, "xlsx")).toBe(
      "/reports/export?date_from=2026-03-01&date_to=2026-03-31&customer_id=cust-1&sales_employee_id=emp-1&number=SO-2026&status=open&format=xlsx",
    );
  });
});

describe("export permissions", () => {
  it("keeps stock downloads on inventory access and report downloads on report access", () => {
    for (const role of ["admin", "sales", "warehouse", "accounting"] as const) {
      expect(canAccessPath(role, "/inventory/export")).toBe(true);
    }
    expect(canAccessPath("admin", "/reports/export")).toBe(true);
    expect(canAccessPath("accounting", "/reports/export")).toBe(true);
    expect(canAccessPath("sales", "/reports/export")).toBe(false);
    expect(canAccessPath("warehouse", "/reports/export")).toBe(false);
  });
});
