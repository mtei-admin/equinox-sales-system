import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { commitPayload, previewImport, type ExistingCustomer, type ExistingItem, type ParsedRow } from "@/lib/imports/preview";
import { parseWorkbook, workbookBuffer } from "@/lib/imports/workbook";

const customerId = "11111111-1111-4111-8111-111111111111";
const itemId = "22222222-2222-4222-8222-222222222222";

const customer: ExistingCustomer = {
  id: customerId,
  name: "Northwind Trading",
  billing_address: "123 Port Area, Manila",
  delivery_address: "Site A",
  tin_number: "000123456789",
  contact_person: "Ana",
  payment_term: "COD",
  payment_term_custom: null,
  status: "active",
  contact_numbers: ["09170001111"],
};

const item: ExistingItem = {
  id: itemId,
  name: "Copper Pipe",
  description: "Catalog",
  brand: "Equinox",
  model: "CP-1",
  serial_no: "00045",
  barcode: "000123",
  status: "active",
};

function row(values: Record<string, string>, rowNumber = 2): ParsedRow {
  const cells: ParsedRow["cells"] = {};
  for (const [key, value] of Object.entries(values)) {
    cells[key] = value === "" ? { state: "blank" } : value.toUpperCase() === "CLEAR" ? { state: "clear" } : { state: "text", value };
  }
  return { row: rowNumber, cells };
}

describe("master import preview", () => {
  it("creates a customer with several contacts and a custom term", () => {
    const preview = previewImport("customer", "create", [
      row({
        name: "Harbor Supply",
        contact_numbers: "09170001111; 0281234567",
        payment_term: "CUSTOM",
        payment_term_custom: "NET 10",
      }),
    ], [], []);
    expect(preview.rows[0]?.action).toBe("create");
    expect(preview.canCommit).toBe(true);
    const batch = commitPayload("customer", [row({
      name: "Harbor Supply",
      contact_numbers: "09170001111; 0281234567",
      payment_term: "CUSTOM",
      payment_term_custom: "NET 10",
    })], preview);
    expect(batch.rows[0]?.contacts).toEqual(["09170001111", "0281234567"]);
    expect(batch.rows[0]?.fields.payment_term).toBe("CUSTOM");
    expect(batch.rows[0]?.fields.payment_term_custom).toBe("NET 10");
  });

  it("keeps omitted fields and clears only CLEAR cells", () => {
    const parsed = [row({ id: customerId, delivery_address: "Gate 4", billing_address: "CLEAR" })];
    const preview = previewImport("customer", "upsert", parsed, [customer], []);
    expect(preview.rows[0]?.action).toBe("update");
    const batch = commitPayload("customer", parsed, preview);
    expect(batch.rows[0]?.fields).toEqual({ delivery_address: "Gate 4", billing_address: null });
    expect(batch.rows[0]?.fields).not.toHaveProperty("name");
  });

  it("reports no change and blocks updates while the mode is create only", () => {
    const same = previewImport("customer", "create", [row({ id: customerId, name: "Northwind Trading" })], [customer], []);
    expect(same.rows[0]?.action).toBe("unchanged");
    expect(same.canCommit).toBe(false);
    expect(same.message).toBe("Nothing to save.");
    const blocked = previewImport("customer", "create", [row({ id: customerId, name: "Northwind Updated" })], [customer], []);
    expect(blocked.rows[0]?.action).toBe("update");
    expect(blocked.canCommit).toBe(false);
    expect(blocked.message).toMatch(/Create and Update/);
  });

  it("rejects an invalid row and a repeated identifier", () => {
    const invalid = previewImport("customer", "create", [row({ name: "A", payment_term: "CUSTOM" })], [], []);
    expect(invalid.rows[0]?.action).toBe("error");
    expect(invalid.canCommit).toBe(false);
    const duplicate = previewImport("customer", "upsert", [
      row({ id: customerId, name: "Northwind One" }, 2),
      row({ id: customerId, name: "Northwind Two" }, 3),
    ], [customer], []);
    expect(duplicate.rows.map((entry) => entry.action)).toEqual(["error", "error"]);
    expect(duplicate.rows[0]?.errors[0]?.message).toMatch(/Duplicate identifier/);
  });

  it("updates an item catalog value without adding stock fields", () => {
    const parsed = [row({ id: itemId, model: "CP-2", serial_no: "00045" })];
    const preview = previewImport("item", "upsert", parsed, [], [item]);
    expect(preview.rows[0]?.action).toBe("update");
    const batch = commitPayload("item", parsed, preview);
    expect(batch.rows[0]?.fields).toEqual({ model: "CP-2", serial_no: "00045" });
    expect(JSON.stringify(batch)).not.toMatch(/quantity|warehouse|serials/);
  });
});

describe("master import workbook", () => {
  it("keeps a leading zero in a text cell and rejects a numeric phone", async () => {
    const template = await workbookBuffer("customer");
    const parsedTemplate = await parseWorkbook("customer", template);
    expect("error" in parsedTemplate).toBe(false);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Customers");
    sheet.addRow(["id", "name", "contact_numbers", "tin_number"]);
    sheet.getCell("C2").value = "09170001111";
    sheet.getCell("C2").numFmt = "@";
    sheet.getCell("B2").value = "Harbor Supply";
    sheet.getCell("D2").value = 123;
    const accepted = await parseWorkbook("customer", await workbook.xlsx.writeBuffer());
    expect("rows" in accepted && accepted.rows[0]?.cells.contact_numbers).toEqual({ state: "text", value: "09170001111" });
    expect("rows" in accepted && accepted.rows[0]?.cells.tin_number).toEqual({
      state: "invalid",
      message: "Enter this value as text so leading zeros are preserved",
    });
  });

  it("rejects a stock column", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Items");
    sheet.addRow(["name", "quantity"]);
    sheet.addRow(["Copper Pipe", 4]);
    const parsed = await parseWorkbook("item", await workbook.xlsx.writeBuffer());
    expect("error" in parsed && parsed.error).toMatch(/quantity cannot be imported/);
  });
});
