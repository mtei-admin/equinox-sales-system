import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { commitPayload, previewImport, type ExistingCustomer, type ExistingItem } from "@/lib/imports/preview";
import { parseWorkbook, workbookBuffer } from "@/lib/imports/workbook";

const fixtureDir = path.join(process.cwd(), "tests", "imports", "fixtures");
const customerId = "33333333-3333-4333-8333-333333333333";
const itemId = "44444444-4444-4444-8444-444444444444";

const storedCustomer: ExistingCustomer = {
  id: customerId,
  name: "Harbor Xlsx Fixture",
  billing_address: "Billing Old",
  delivery_address: "Site A",
  tin_number: "000111",
  contact_person: "Ana",
  payment_term: "CUSTOM",
  payment_term_custom: "NET 10",
  status: "active",
  contact_numbers: ["09170001111", "0281234567"],
};

const storedItem: ExistingItem = {
  id: itemId,
  name: "Xlsx Pipe",
  description: "Catalog text",
  brand: "Equinox",
  model: "IP-1",
  serial_no: "00045",
  barcode: "000123",
  status: "active",
};

async function workbookWith(kind: "customer" | "item", values: Record<string, string>) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load((await workbookBuffer(kind)) as unknown as ExcelJS.Buffer);
  const sheet = workbook.getWorksheet(kind === "customer" ? "Customers" : "Items");
  if (!sheet) throw new Error("missing worksheet");
  const columns = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, column) => columns.set(String(cell.value ?? "").trim(), column));
  for (const [key, value] of Object.entries(values)) {
    const column = columns.get(key);
    if (!column) throw new Error(`missing column ${key}`);
    const cell = sheet.getCell(2, column);
    cell.value = value;
    if (["id", "tin_number", "contact_numbers", "serial_no", "barcode"].includes(key)) cell.numFmt = "@";
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function writeFixture(name: string, body: Buffer) {
  mkdirSync(fixtureDir, { recursive: true });
  const file = path.join(fixtureDir, name);
  writeFileSync(file, body);
  return readFileSync(file);
}

describe("xlsx import fixtures", () => {
  it("previews a customer update that keeps blank cells and clears only CLEAR", async () => {
    const created = await workbookWith("customer", {
      name: "Harbor Xlsx Fixture",
      billing_address: "Billing Old",
      delivery_address: "Site A",
      tin_number: "000111",
      contact_person: "Ana",
      contact_numbers: "09170001111; 0281234567",
      payment_term: "CUSTOM",
      payment_term_custom: "NET 10",
      status: "active",
    });
    const parsedCreate = await parseWorkbook("customer", writeFixture("customer-create.xlsx", created));
    expect("rows" in parsedCreate).toBe(true);
    if (!("rows" in parsedCreate)) return;
    expect(parsedCreate.rows[0]?.cells.tin_number).toEqual({ state: "text", value: "000111" });
    expect(parsedCreate.rows[0]?.cells.contact_numbers).toEqual({ state: "text", value: "09170001111; 0281234567" });
    const createPreview = previewImport("customer", "upsert", parsedCreate.rows, [], []);
    expect(createPreview.rows[0]?.action).toBe("create");
    expect(commitPayload("customer", parsedCreate.rows, createPreview).rows[0]?.contacts).toEqual(["09170001111", "0281234567"]);

    const updated = await workbookWith("customer", {
      id: customerId,
      contact_person: "   ",
      billing_address: "CLEAR",
      delivery_address: "Gate 4",
      tin_number: "CLEAR",
    });
    const parsedUpdate = await parseWorkbook("customer", writeFixture("customer-update.xlsx", updated));
    if (!("rows" in parsedUpdate)) throw new Error("update workbook did not parse");
    const row = parsedUpdate.rows[0];
    expect(row?.cells.name).toEqual({ state: "blank" });
    expect(row?.cells.contact_numbers).toEqual({ state: "blank" });
    expect(row?.cells.payment_term).toEqual({ state: "blank" });
    expect(row?.cells.billing_address).toEqual({ state: "clear" });
    expect(row?.cells.tin_number).toEqual({ state: "clear" });
    const preview = previewImport("customer", "upsert", parsedUpdate.rows, [storedCustomer], []);
    expect(preview.rows[0]?.action).toBe("update");
    expect(preview.canCommit).toBe(true);
    const batch = commitPayload("customer", parsedUpdate.rows, preview);
    expect(batch.rows[0]?.fields).toEqual({
      billing_address: null,
      delivery_address: "Gate 4",
      tin_number: null,
    });
    expect(batch.rows[0]?.contacts).toBeUndefined();
  });

  it("previews an item update without stock fields", async () => {
    const updated = await workbookWith("item", {
      id: itemId,
      description: "CLEAR",
      model: "IP-2",
    });
    const parsed = await parseWorkbook("item", writeFixture("item-update.xlsx", updated));
    if (!("rows" in parsed)) throw new Error("item workbook did not parse");
    expect(parsed.rows[0]?.cells.serial_no).toEqual({ state: "blank" });
    expect(parsed.rows[0]?.cells.barcode).toEqual({ state: "blank" });
    const preview = previewImport("item", "upsert", parsed.rows, [], [storedItem]);
    expect(preview.rows[0]?.action).toBe("update");
    const batch = commitPayload("item", parsed.rows, preview);
    expect(batch.rows[0]?.fields).toEqual({ description: null, model: "IP-2" });
    expect(JSON.stringify(batch)).not.toMatch(/quantity|warehouse|serials/);
  });

  it.skipIf(!process.env.EQUINOX_PG_PORT)("saves the workbook result with blanks preserved and CLEAR removed", async () => {
    const customerCreate = await parseWorkbook("customer", writeFixture("customer-create.xlsx", await workbookWith("customer", {
      name: "Harbor Xlsx Fixture",
      billing_address: "Billing Old",
      delivery_address: "Site A",
      tin_number: "000111",
      contact_person: "Ana",
      contact_numbers: "09170001111; 0281234567",
      payment_term: "CUSTOM",
      payment_term_custom: "NET 10",
      status: "active",
    })));
    const itemCreateFile = await workbookWith("item", {
      name: "Xlsx Pipe",
      description: "Catalog text",
      brand: "Equinox",
      model: "IP-1",
      serial_no: "00045",
      barcode: "000123",
      status: "active",
    });
    const itemCreate = await parseWorkbook("item", writeFixture("item-create.xlsx", itemCreateFile));
    if (!("rows" in customerCreate) || !("rows" in itemCreate)) throw new Error("create workbook did not parse");
    const before = counts();
    const createdCustomer = commitReturning("customer", commitPayload("customer", customerCreate.rows, previewImport("customer", "upsert", customerCreate.rows, [], [])));
    const savedCustomer = readCustomer(createdCustomer);
    const customerUpdateFile = await workbookWith("customer", {
      id: createdCustomer,
      contact_person: "   ",
      billing_address: "CLEAR",
      delivery_address: "Gate 4",
      tin_number: "CLEAR",
    });
    const customerUpdate = await parseWorkbook("customer", writeFixture("customer-update-saved.xlsx", customerUpdateFile));
    if (!("rows" in customerUpdate)) throw new Error("saved customer update did not parse");
    const customerPreview = previewImport("customer", "upsert", customerUpdate.rows, [savedCustomer], []);
    expect(customerPreview.rows[0]?.action).toBe("update");
    expect(customerPreview.canCommit).toBe(true);
    const customerBatch = commitPayload("customer", customerUpdate.rows, customerPreview);
    expect(customerBatch.rows[0]?.fields).not.toHaveProperty("name");
    expect(customerBatch.rows[0]?.contacts).toBeUndefined();
    commitReturning("customer", customerBatch);
    expect(readCustomerRow(createdCustomer)).toBe(
      "Harbor Xlsx Fixture|<null>|Gate 4|<null>|Ana|CUSTOM|NET 10|active|09170001111;0281234567",
    );

    const createdItem = commitReturning("item", commitPayload("item", itemCreate.rows, previewImport("item", "upsert", itemCreate.rows, [], [])));
    const savedItem = readItem(createdItem);
    const itemUpdateFile = await workbookWith("item", {
      id: createdItem,
      description: "CLEAR",
      model: "IP-2",
    });
    const itemUpdate = await parseWorkbook("item", writeFixture("item-update-saved.xlsx", itemUpdateFile));
    if (!("rows" in itemUpdate)) throw new Error("saved item update did not parse");
    const itemPreview = previewImport("item", "upsert", itemUpdate.rows, [], [savedItem]);
    expect(itemPreview.rows[0]?.action).toBe("update");
    const itemBatch = commitPayload("item", itemUpdate.rows, itemPreview);
    expect(itemBatch.rows[0]?.fields).toEqual({ description: null, model: "IP-2" });
    commitReturning("item", itemBatch);
    expect(readItemRow(createdItem)).toBe("Xlsx Pipe|<null>|Equinox|IP-2|00045|000123|active");
    expect(counts()).toBe(before);
  }, 30000);
});

function commitReturning(kind: "customer" | "item", batch: ReturnType<typeof commitPayload>) {
  const sql = `
create temp table if not exists xlsx_out (payload text);
truncate xlsx_out;
do $body$
declare
  result jsonb;
begin
  perform set_config('request.jwt.claim.sub', (select id::text from public.users where role = 'admin' and status = 'active' limit 1), true);
  result := public.commit_master_import('${kind}', 'upsert', $eqxlsx$${JSON.stringify(batch)}$eqxlsx$);
  insert into xlsx_out(payload) values (result::text);
end
$body$;
select payload from xlsx_out;
`;
  const output = psql(sql).trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  const parsed = JSON.parse(output) as { ids: { id: string }[] };
  const id = parsed.ids[0]?.id;
  if (!id) throw new Error(`import did not return an id: ${output}`);
  return id;
}

function readCustomer(id: string): ExistingCustomer {
  const line = psql(`
select json_build_object(
  'id', c.id,
  'name', c.name,
  'billing_address', c.billing_address,
  'delivery_address', c.delivery_address,
  'tin_number', c.tin_number,
  'contact_person', c.contact_person,
  'payment_term', c.payment_term,
  'payment_term_custom', c.payment_term_custom,
  'status', c.status,
  'contact_numbers', coalesce((
    select json_agg(n.contact_number order by n.sort_order)
    from public.customer_contact_numbers n
    where n.customer_id = c.id
  ), '[]'::json)
)::text
from public.customers c
where c.id = '${id}'::uuid;
`).trim();
  return JSON.parse(line) as ExistingCustomer;
}

function readItem(id: string): ExistingItem {
  const line = psql(`
select json_build_object(
  'id', i.id,
  'name', i.name,
  'description', i.description,
  'brand', i.brand,
  'model', i.model,
  'serial_no', i.serial_no,
  'barcode', i.barcode,
  'status', i.status
)::text
from public.items i
where i.id = '${id}'::uuid;
`).trim();
  return JSON.parse(line) as ExistingItem;
}

function readCustomerRow(id: string) {
  return psql(`
select coalesce(c.name, '')
  || '|' || coalesce(c.billing_address, '<null>')
  || '|' || coalesce(c.delivery_address, '<null>')
  || '|' || coalesce(c.tin_number, '<null>')
  || '|' || coalesce(c.contact_person, '<null>')
  || '|' || coalesce(c.payment_term, '<null>')
  || '|' || coalesce(c.payment_term_custom, '<null>')
  || '|' || c.status::text
  || '|' || coalesce((
    select string_agg(n.contact_number, ';' order by n.sort_order)
    from public.customer_contact_numbers n
    where n.customer_id = c.id
  ), '<null>')
from public.customers c
where c.id = '${id}'::uuid;
`).trim();
}

function readItemRow(id: string) {
  return psql(`
select coalesce(i.name, '')
  || '|' || coalesce(i.description, '<null>')
  || '|' || coalesce(i.brand, '<null>')
  || '|' || coalesce(i.model, '<null>')
  || '|' || coalesce(i.serial_no, '<null>')
  || '|' || coalesce(i.barcode, '<null>')
  || '|' || i.status::text
from public.items i
where i.id = '${id}'::uuid;
`).trim();
}

function counts() {
  return psql(`
select (select count(*) from public.inventory_movements)::text
  || '|' || (select count(*) from public.inventory_units)::text;
`).trim();
}

function psql(sql: string) {
  const port = process.env.EQUINOX_PG_PORT;
  if (!port) throw new Error("EQUINOX_PG_PORT is not set");
  const bin = process.env.EQUINOX_PG_BIN || "C:\\Program Files\\PostgreSQL\\18\\bin";
  const file = path.join(mkdtempSync(path.join(tmpdir(), "eq-xlsx-")), "apply.sql");
  writeFileSync(file, sql, "utf8");
  return execFileSync(path.join(bin, "psql.exe"), [
    "-h", "127.0.0.1",
    "-p", port,
    "-U", "postgres",
    "-d", "equinox_phase1",
    "-v", "ON_ERROR_STOP=1",
    "-t", "-A",
    "-f", file,
  ], { encoding: "utf8" });
}
