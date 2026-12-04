import ExcelJS from "exceljs";
import {
  CUSTOMER_COLUMNS,
  CUSTOMER_INSTRUCTIONS,
  FORBIDDEN_IMPORT_COLUMNS,
  ITEM_COLUMNS,
  ITEM_INSTRUCTIONS,
  IMPORT_CLEAR,
} from "@/lib/imports/columns";
import type { CellInput, ImportKind, ParsedRow } from "@/lib/imports/preview";

const TEXT_COLUMNS = new Set(["id", "tin_number", "contact_numbers", "serial_no", "barcode"]);
const MAX_ROWS = 1000;

export async function workbookBuffer(kind: ImportKind) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Equinox";
  const columns = kind === "customer" ? CUSTOMER_COLUMNS : ITEM_COLUMNS;
  const sheet = workbook.addWorksheet(kind === "customer" ? "Customers" : "Items");
  sheet.addRow([...columns]);
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  columns.forEach((column, index) => {
    const width = column === "id" ? 40 : 24;
    sheet.getColumn(index + 1).width = width;
    if (!TEXT_COLUMNS.has(column)) return;
    for (let rowNumber = 2; rowNumber <= MAX_ROWS + 1; rowNumber += 1) {
      sheet.getCell(rowNumber, index + 1).numFmt = "@";
    }
  });
  const notes = workbook.addWorksheet("Instructions");
  notes.getColumn(1).width = 120;
  const lines = kind === "customer" ? CUSTOMER_INSTRUCTIONS : ITEM_INSTRUCTIONS;
  lines.forEach((line) => notes.addRow([line]));
  const raw = await workbook.xlsx.writeBuffer();
  return Buffer.from(raw);
}

export async function parseWorkbook(kind: ImportKind, data: ArrayBuffer | Buffer): Promise<{ rows: ParsedRow[] } | { error: string }> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(data as unknown as ExcelJS.Buffer);
  } catch {
    return { error: "The file is not a readable Excel workbook" };
  }
  const expected = kind === "customer" ? "Customers" : "Items";
  const sheet = workbook.getWorksheet(expected) ?? workbook.worksheets[0];
  if (!sheet) return { error: "The workbook has no worksheet" };
  const header = sheet.getRow(1);
  const labels: string[] = [];
  header.eachCell({ includeEmpty: false }, (cell, column) => {
    labels[column] = String(cell.text ?? "").trim();
  });
  const present = labels.filter(Boolean);
  if (present.length === 0) return { error: "The first row must contain the column headings" };
  const allowed = new Set<string>(kind === "customer" ? CUSTOMER_COLUMNS : ITEM_COLUMNS);
  const forbidden = present.filter((label) => FORBIDDEN_IMPORT_COLUMNS.includes(label.toLowerCase() as (typeof FORBIDDEN_IMPORT_COLUMNS)[number]));
  if (forbidden.length > 0) {
    return { error: `${forbidden.join(", ")} cannot be imported. Stock quantities, inventory serials, and warehouse balances stay on the inventory workflows.` };
  }
  const unknown = present.filter((label) => !allowed.has(label));
  if (unknown.length > 0) return { error: `Unknown column ${unknown.join(", ")}. Use the template headings.` };
  if (!present.includes("id") || !present.includes("name")) {
    return { error: "The workbook must include the id and name columns from the template" };
  }
  const columns = new Map<number, string>();
  labels.forEach((label, index) => {
    if (label) columns.set(index, label);
  });

  const rows: ParsedRow[] = [];
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const excelRow = sheet.getRow(rowNumber);
    const cells: Record<string, CellInput> = {};
    let any = false;
    for (const [columnNumber, key] of columns) {
      const parsed = readCell(excelRow.getCell(columnNumber), TEXT_COLUMNS.has(key));
      if (parsed.state !== "blank") any = true;
      cells[key] = parsed;
    }
    if (!any) continue;
    rows.push({ row: rowNumber, cells });
    if (rows.length > MAX_ROWS) return { error: `A workbook can contain at most ${MAX_ROWS} data rows` };
  }
  return { rows };
}

function readCell(cell: ExcelJS.Cell, forceText: boolean): CellInput {
  const value = cell.value;
  if (value === null || value === undefined || value === "") return { state: "blank" };
  if (typeof value === "number") {
    return forceText
      ? { state: "invalid", message: "Enter this value as text so leading zeros are preserved" }
      : { state: "text", value: String(value) };
  }
  if (typeof value === "boolean") return { state: "invalid", message: "Enter text in this cell" };
  if (value instanceof Date) return { state: "invalid", message: "Enter text in this cell" };
  if (typeof value === "object" && value && "richText" in value) {
    const text = value.richText.map((part) => part.text).join("").trim();
    return textValue(text);
  }
  if (typeof value === "object" && value && "result" in value) {
    const result = value.result;
    if (typeof result === "number" && forceText) {
      return { state: "invalid", message: "Enter this value as text so leading zeros are preserved" };
    }
    if (result === null || result === undefined || result === "") return { state: "blank" };
    return textValue(String(result).trim());
  }
  if (typeof value === "object" && value && "text" in value && typeof value.text === "string") {
    return textValue(value.text.trim());
  }
  return textValue(String(cell.text ?? "").trim());
}

function textValue(value: string): CellInput {
  if (!value) return { state: "blank" };
  if (value.toUpperCase() === IMPORT_CLEAR) return { state: "clear" };
  return { state: "text", value };
}
