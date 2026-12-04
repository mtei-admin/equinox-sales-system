import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { ExportDocument, ExportTable } from "@/lib/exports/document";

const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const MARGIN = 36;
const BODY = 8;
const TITLE = 14;
const LINE = 12;

export async function pdfFor(document: ExportDocument) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const tables = document.tables.length > 0 ? document.tables : [{ title: document.title, columns: [], rows: [] }];
  for (const table of tables) {
    drawTable(pdf, font, bold, document, table);
  }
  const pages = pdf.getPages();
  pages.forEach((page, index) => {
    page.drawText(`Page ${index + 1} of ${pages.length}`, {
      x: MARGIN,
      y: 18,
      size: 8,
      font,
      color: rgb(0.3, 0.35, 0.4),
    });
  });
  return Buffer.from(await pdf.save());
}

function drawTable(pdf: PDFDocument, font: PDFFont, bold: PDFFont, document: ExportDocument, table: ExportTable) {
  const widths = columnWidths(table, font, bold);
  let page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;
  y = drawHeading(page, bold, font, document, table, y, false);
  y = drawHeader(page, bold, table, widths, y);
  if (table.rows.length === 0) {
    page.drawText("No rows", { x: MARGIN, y: y - LINE, size: BODY, font });
    return;
  }
  for (const row of table.rows) {
    const height = rowHeight(row, table, widths, font);
    if (y - height < MARGIN + 24) {
      page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      y = PAGE_HEIGHT - MARGIN;
      y = drawHeading(page, bold, font, document, table, y, true);
      y = drawHeader(page, bold, table, widths, y);
    }
    y = drawDataRow(page, font, table, widths, row, y, height, false);
  }
  const totals = table.totals === false ? null : numericTotals(table);
  if (totals) {
    const height = LINE + 4;
    if (y - height < MARGIN + 24) {
      page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      y = PAGE_HEIGHT - MARGIN;
      y = drawHeading(page, bold, font, document, table, y, true);
      y = drawHeader(page, bold, table, widths, y);
    }
    drawDataRow(page, bold, table, widths, totals, y, height, true);
  }
}

function drawHeading(
  page: PDFPage,
  bold: PDFFont,
  font: PDFFont,
  document: ExportDocument,
  table: ExportTable,
  y: number,
  continued: boolean,
) {
  page.drawText(pdfText(document.title), { x: MARGIN, y, size: TITLE, font: bold, color: rgb(0.08, 0.15, 0.28) });
  y -= 18;
  page.drawText(pdfText(continued ? `${table.title} (continued)` : table.title), { x: MARGIN, y, size: 10, font: bold });
  y -= 14;
  for (const filter of document.filters) {
    page.drawText(pdfText(`${filter.label}: ${filter.value}`), { x: MARGIN, y, size: BODY, font, color: rgb(0.25, 0.3, 0.35) });
    y -= 11;
  }
  return y - 6;
}

function drawHeader(page: PDFPage, bold: PDFFont, table: ExportTable, widths: number[], y: number) {
  let x = MARGIN;
  const top = y;
  page.drawRectangle({
    x: MARGIN,
    y: top - 4,
    width: widths.reduce((sum, width) => sum + width, 0),
    height: LINE + 2,
    color: rgb(0.91, 0.94, 0.97),
  });
  table.columns.forEach((column, index) => {
    const width = widths[index] ?? 60;
    drawFitted(page, bold, column.header, x + 2, top, width - 4, false);
    x += width;
  });
  return top - LINE - 6;
}

function drawDataRow(
  page: PDFPage,
  font: PDFFont,
  table: ExportTable,
  widths: number[],
  row: Record<string, string | number | null>,
  y: number,
  height: number,
  emphasize: boolean,
) {
  let x = MARGIN;
  table.columns.forEach((column, index) => {
    const width = widths[index] ?? 60;
    const value = display(row[column.key]);
    drawFitted(page, font, value, x + 2, y, width - 4, Boolean(column.numeric));
    x += width;
  });
  if (emphasize) {
    page.drawLine({
      start: { x: MARGIN, y: y + 10 },
      end: { x: MARGIN + widths.reduce((sum, width) => sum + width, 0), y: y + 10 },
      thickness: 0.6,
      color: rgb(0.6, 0.65, 0.7),
    });
  }
  return y - height;
}

function drawFitted(page: PDFPage, font: PDFFont, text: string, x: number, y: number, width: number, numeric: boolean) {
  const lines = wrap(text, font, BODY, width).slice(0, 3);
  lines.forEach((line, index) => {
    const lineWidth = font.widthOfTextAtSize(line, BODY);
    const left = numeric ? x + Math.max(width - lineWidth, 0) : x;
    page.drawText(line, { x: left, y: y - index * 10, size: BODY, font });
  });
}

function columnWidths(table: ExportTable, font: PDFFont, bold: PDFFont) {
  const available = PAGE_WIDTH - MARGIN * 2;
  if (table.columns.length === 0) return [];
  const measured = table.columns.map((column) => {
    const header = bold.widthOfTextAtSize(column.header, BODY) + 12;
    return Math.min(180, Math.max(header, column.numeric ? 62 : 78));
  });
  const total = measured.reduce((sum, width) => sum + width, 0);
  if (total <= available) {
    const extra = (available - total) / measured.length;
    return measured.map((width) => width + extra);
  }
  const scale = available / total;
  return measured.map((width) => width * scale);
}

function rowHeight(row: Record<string, string | number | null>, table: ExportTable, widths: number[], font: PDFFont) {
  const lines = table.columns.reduce((max, column, index) => {
    const width = Math.max((widths[index] ?? 60) - 4, 20);
    return Math.max(max, wrap(display(row[column.key]), font, BODY, width).slice(0, 3).length);
  }, 1);
  return lines * 10 + 6;
}

function wrap(text: string, font: PDFFont, size: number, width: number) {
  const words = pdfText(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  return lines;
}

function display(value: string | number | null | undefined) {
  if (typeof value === "number" && Number.isFinite(value)) return value.toFixed(2);
  if (value === null || value === undefined || value === "") return "";
  return String(value);
}

function numericTotals(table: ExportTable) {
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

function pdfText(value: string) {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 63;
    if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255)) out += char;
    else out += "?";
  }
  return out;
}
