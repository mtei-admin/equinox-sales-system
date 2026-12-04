import ExcelJS from "exceljs";
import type { ExportDocument, ExportTable } from "@/lib/exports/document";

const QTY_FORMAT = "#,##0.00";

export async function workbookFor(document: ExportDocument) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Equinox";
  document.tables.forEach((table, index) => {
    const sheet = workbook.addWorksheet(sheetName(table.title, index));
    writeTable(sheet, document, table);
  });
  if (workbook.worksheets.length === 0) {
    const sheet = workbook.addWorksheet("Report");
    writeTable(sheet, document, { title: document.title, columns: [], rows: [] });
  }
  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.from(raw as unknown as Uint8Array);
}

function writeTable(sheet: ExcelJS.Worksheet, document: ExportDocument, table: ExportTable) {
  sheet.addRow([document.title]);
  sheet.getRow(1).font = { bold: true, size: 14 };
  sheet.addRow([table.title]);
  sheet.getRow(2).font = { bold: true };
  for (const filter of document.filters) {
    sheet.addRow([filter.label, filter.value]);
  }
  sheet.addRow([]);
  const header = sheet.addRow(table.columns.map((column) => column.header));
  header.font = { bold: true };
  header.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF5" } };
  });
  if (table.rows.length === 0) {
    sheet.addRow(["No rows"]);
  }
  for (const row of table.rows) {
    const excelRow = sheet.addRow(table.columns.map((column) => cellValue(row[column.key], column.numeric)));
    table.columns.forEach((column, index) => {
      if (!column.numeric) return;
      const cell = excelRow.getCell(index + 1);
      if (typeof cell.value === "number") cell.numFmt = QTY_FORMAT;
    });
  }
  const totals = table.totals === false ? null : totalRow(table);
  if (totals) {
    const excelRow = sheet.addRow(table.columns.map((column) => cellValue(totals[column.key], column.numeric)));
    excelRow.font = { bold: true };
    table.columns.forEach((column, index) => {
      if (!column.numeric) return;
      const cell = excelRow.getCell(index + 1);
      if (typeof cell.value === "number") cell.numFmt = QTY_FORMAT;
    });
  }
  sheet.views = [{ state: "frozen", ySplit: header.number }];
  sheet.columns.forEach((column, index) => {
    const headerText = table.columns[index]?.header ?? "";
    column.width = Math.min(42, Math.max(headerText.length + 2, 14));
  });
}

function cellValue(value: string | number | null | undefined, numeric: boolean | undefined) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (numeric && (value === null || value === undefined || value === "")) return null;
  return value ?? "";
}

function totalRow(table: ExportTable) {
  if (table.rows.length === 0 || !table.columns.some((column) => column.numeric)) return null;
  const totals: Record<string, string | number | null> = {};
  table.columns.forEach((column, index) => {
    if (index === 0) {
      totals[column.key] = "Total";
      return;
    }
    if (!column.numeric) {
      totals[column.key] = "";
      return;
    }
    const values = table.rows.map((row) => row[column.key]);
    if (values.some((value) => typeof value !== "number")) {
      totals[column.key] = "Unavailable";
      return;
    }
    totals[column.key] = values.reduce<number>((sum, value) => sum + (typeof value === "number" ? value : 0), 0);
  });
  return totals;
}

function sheetName(title: string, index: number) {
  const cleaned = title.replace(/[\\/*?:[\]]/g, " ").trim() || `Sheet ${index + 1}`;
  return cleaned.slice(0, 31);
}
