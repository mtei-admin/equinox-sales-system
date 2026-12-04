import { customerSchema, itemSchema, PAYMENT_TERMS } from "@/lib/validation/schemas";
import { CUSTOMER_COLUMNS, ITEM_COLUMNS, type CustomerColumn, type ItemColumn } from "@/lib/imports/columns";

export type ImportKind = "customer" | "item";
export type ImportMode = "create" | "upsert";
export type RowAction = "create" | "update" | "unchanged" | "error";

export type CellInput =
  | { state: "blank" }
  | { state: "clear" }
  | { state: "text"; value: string }
  | { state: "invalid"; message: string };

export type ParsedRow = {
  row: number;
  cells: Record<string, CellInput>;
};

export type FieldError = { field: string; message: string };

export type PreviewRow = {
  row: number;
  action: RowAction;
  id: string | null;
  errors: FieldError[];
  note: string | null;
};

export type ExistingCustomer = {
  id: string;
  name: string;
  billing_address: string | null;
  delivery_address: string | null;
  tin_number: string | null;
  contact_person: string | null;
  contact_numbers: string[];
  payment_term: string | null;
  payment_term_custom: string | null;
  status: "active" | "inactive";
};

export type ExistingItem = {
  id: string;
  name: string;
  description: string | null;
  brand: string | null;
  model: string | null;
  serial_no: string | null;
  barcode: string | null;
  status: "active" | "inactive";
};

export type ImportPreview = {
  rows: PreviewRow[];
  canCommit: boolean;
  message: string | null;
};

export type CommitBatch = {
  unchanged: number;
  rows: CommitRow[];
};

export type CommitRow = {
  row: number;
  action: "create" | "update";
  id: string | null;
  fields: Record<string, string | null>;
  contacts?: string[] | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CUSTOMER_TEXT: CustomerColumn[] = [
  "name",
  "billing_address",
  "delivery_address",
  "tin_number",
  "contact_person",
  "payment_term",
  "payment_term_custom",
  "status",
];

const ITEM_TEXT: ItemColumn[] = ["name", "description", "brand", "model", "serial_no", "barcode", "status"];

function sameText(left: string | null | undefined, right: string) {
  return (left ?? "") === right;
}

function readText(cell: CellInput | undefined): { omit: true } | { value: string } | { error: string } {
  if (!cell || cell.state === "blank") return { omit: true };
  if (cell.state === "invalid") return { error: cell.message };
  if (cell.state === "clear") return { value: "" };
  return { value: cell.value.trim() };
}

function splitContacts(value: string) {
  return value
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

function schemaErrors(issues: { path: PropertyKey[]; message: string }[]): FieldError[] {
  return issues.map((issue) => ({
    field: issue.path.length > 0 ? String(issue.path[0]) : "row",
    message: issue.message,
  }));
}

function paymentTerm(value: string) {
  const match = PAYMENT_TERMS.find((term) => term.toLowerCase() === value.toLowerCase());
  return match ?? value;
}

function statusValue(value: string) {
  const lowered = value.toLowerCase();
  if (lowered === "active" || lowered === "inactive") return lowered;
  return value;
}

export function previewImport(
  kind: ImportKind,
  mode: ImportMode,
  rows: ParsedRow[],
  customers: ExistingCustomer[],
  items: ExistingItem[],
): ImportPreview {
  const classified = kind === "customer" ? previewCustomers(rows, customers) : previewItems(rows, items);
  const withDuplicates = markDuplicateIdentifiers(classified, rows);
  const hasError = withDuplicates.some((row) => row.action === "error");
  const hasUpdate = withDuplicates.some((row) => row.action === "update");
  const hasWrite = withDuplicates.some((row) => row.action === "create" || row.action === "update");
  let message: string | null = null;
  if (withDuplicates.length === 0) message = "The workbook has no data rows.";
  else if (mode === "create" && hasUpdate) {
    message = "Choose Create and Update before updating matched records.";
  } else if (!hasError && !hasWrite) {
    message = "Nothing to save.";
  }
  return {
    rows: withDuplicates,
    canCommit: withDuplicates.length > 0 && !hasError && hasWrite && !(mode === "create" && hasUpdate),
    message,
  };
}

function markDuplicateIdentifiers(rows: PreviewRow[], parsed: ParsedRow[]) {
  const counts = new Map<string, number>();
  for (const row of parsed) {
    const id = identifier(row);
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return rows.map((row, index) => {
    const id = identifier(parsed[index]);
    if (!id || (counts.get(id) ?? 0) < 2) return row;
    return {
      ...row,
      action: "error" as const,
      errors: [...row.errors, { field: "id", message: "Duplicate identifier in this workbook" }],
      note: null,
    };
  });
}

function identifier(row: ParsedRow) {
  const cell = row.cells.id;
  if (!cell || cell.state !== "text") return "";
  return cell.value.trim().toLowerCase();
}

function previewCustomers(rows: ParsedRow[], existingRows: ExistingCustomer[]): PreviewRow[] {
  const existing = new Map(existingRows.map((row) => [row.id.toLowerCase(), row]));
  return rows.map((row) => classifyCustomer(row, existing));
}

function classifyCustomer(row: ParsedRow, existing: Map<string, ExistingCustomer>): PreviewRow {
  const errors: FieldError[] = [];
  const idCell = readText(row.cells.id);
  if ("error" in idCell) errors.push({ field: "id", message: idCell.error });
  const id = "value" in idCell ? idCell.value : "";
  if (id && !UUID.test(id)) errors.push({ field: "id", message: "Identifier must be the customer id" });

  const provided: Partial<Record<CustomerColumn, string>> = {};
  let contacts: string[] | undefined;
  for (const column of CUSTOMER_TEXT) {
    const read = readText(row.cells[column]);
    if ("error" in read) errors.push({ field: column, message: read.error });
    else if ("value" in read) provided[column] = column === "payment_term" ? paymentTerm(read.value) : column === "status" ? statusValue(read.value) : read.value;
  }
  const contactCell = row.cells.contact_numbers;
  if (contactCell?.state === "invalid") errors.push({ field: "contact_numbers", message: contactCell.message });
  else if (contactCell?.state === "clear") contacts = [];
  else if (contactCell?.state === "text") {
    contacts = splitContacts(contactCell.value);
    for (const number of contacts) {
      if (number.length > 40) errors.push({ field: "contact_numbers", message: "Contact number is too long" });
    }
  }
  if (provided.name === "") errors.push({ field: "name", message: "Name cannot be cleared" });
  if (provided.status === "") errors.push({ field: "status", message: "Status cannot be cleared" });

  const match = id ? existing.get(id.toLowerCase()) : undefined;
  if (id && UUID.test(id) && !match && !errors.some((error) => error.field === "id" && error.message.startsWith("Identifier"))) {
    errors.push({ field: "id", message: "No customer matches this identifier" });
  }

  if (!id) {
    const parsed = customerSchema.safeParse({
      name: provided.name ?? "",
      billing_address: provided.billing_address ?? "",
      delivery_address: provided.delivery_address ?? "",
      tin_number: provided.tin_number ?? "",
      contact_person: provided.contact_person ?? "",
      contact_numbers: contacts ?? [],
      payment_term: provided.payment_term ?? "",
      payment_term_custom: provided.payment_term_custom ?? "",
      status: provided.status || "active",
    });
    if (!parsed.success) errors.push(...schemaErrors(parsed.error.issues));
    return { row: row.row, action: errors.length > 0 ? "error" : "create", id: null, errors, note: null };
  }

  if (!match || errors.length > 0) {
    return { row: row.row, action: "error", id: id || null, errors, note: null };
  }

  const merged = customerSchema.safeParse({
    name: provided.name ?? match.name,
    billing_address: provided.billing_address ?? match.billing_address ?? "",
    delivery_address: provided.delivery_address ?? match.delivery_address ?? "",
    tin_number: provided.tin_number ?? match.tin_number ?? "",
    contact_person: provided.contact_person ?? match.contact_person ?? "",
    contact_numbers: contacts ?? match.contact_numbers,
    payment_term: provided.payment_term ?? match.payment_term ?? "",
    payment_term_custom: provided.payment_term_custom ?? match.payment_term_custom ?? "",
    status: provided.status || match.status,
  });
  if (!merged.success) {
    return { row: row.row, action: "error", id: match.id, errors: schemaErrors(merged.error.issues), note: null };
  }

  const changed = customerChanged(match, provided, contacts);
  return {
    row: row.row,
    action: changed ? "update" : "unchanged",
    id: match.id,
    errors: [],
    note: changed ? null : "Every supplied value already matches this customer",
  };
}

function customerChanged(match: ExistingCustomer, provided: Partial<Record<CustomerColumn, string>>, contacts: string[] | undefined) {
  if (provided.name !== undefined && provided.name !== match.name) return true;
  if (provided.billing_address !== undefined && !sameText(match.billing_address, provided.billing_address)) return true;
  if (provided.delivery_address !== undefined && !sameText(match.delivery_address, provided.delivery_address)) return true;
  if (provided.tin_number !== undefined && !sameText(match.tin_number, provided.tin_number)) return true;
  if (provided.contact_person !== undefined && !sameText(match.contact_person, provided.contact_person)) return true;
  if (provided.payment_term !== undefined && !sameText(match.payment_term, provided.payment_term)) return true;
  if (provided.payment_term_custom !== undefined && !sameText(match.payment_term_custom, provided.payment_term_custom)) return true;
  if (provided.status !== undefined && provided.status !== match.status) return true;
  if (contacts !== undefined && contacts.join("\n") !== match.contact_numbers.join("\n")) return true;
  return false;
}

function previewItems(rows: ParsedRow[], existingRows: ExistingItem[]): PreviewRow[] {
  const existing = new Map(existingRows.map((row) => [row.id.toLowerCase(), row]));
  return rows.map((row) => classifyItem(row, existing));
}

function classifyItem(row: ParsedRow, existing: Map<string, ExistingItem>): PreviewRow {
  const errors: FieldError[] = [];
  const idCell = readText(row.cells.id);
  if ("error" in idCell) errors.push({ field: "id", message: idCell.error });
  const id = "value" in idCell ? idCell.value : "";
  if (id && !UUID.test(id)) errors.push({ field: "id", message: "Identifier must be the item id" });

  const provided: Partial<Record<ItemColumn, string>> = {};
  for (const column of ITEM_TEXT) {
    const read = readText(row.cells[column]);
    if ("error" in read) errors.push({ field: column, message: read.error });
    else if ("value" in read) provided[column] = column === "status" ? statusValue(read.value) : read.value;
  }
  if (provided.name === "") errors.push({ field: "name", message: "Name cannot be cleared" });
  if (provided.status === "") errors.push({ field: "status", message: "Status cannot be cleared" });

  const match = id ? existing.get(id.toLowerCase()) : undefined;
  if (id && UUID.test(id) && !match && !errors.some((error) => error.field === "id" && error.message.startsWith("Identifier"))) {
    errors.push({ field: "id", message: "No item matches this identifier" });
  }

  if (!id) {
    const parsed = itemSchema.safeParse({
      name: provided.name ?? "",
      description: provided.description ?? "",
      brand: provided.brand ?? "",
      model: provided.model ?? "",
      serial_no: provided.serial_no ?? "",
      barcode: provided.barcode ?? "",
      status: provided.status || "active",
    });
    if (!parsed.success) errors.push(...schemaErrors(parsed.error.issues));
    return { row: row.row, action: errors.length > 0 ? "error" : "create", id: null, errors, note: null };
  }

  if (!match || errors.length > 0) return { row: row.row, action: "error", id: id || null, errors, note: null };

  const merged = itemSchema.safeParse({
    name: provided.name ?? match.name,
    description: provided.description ?? match.description ?? "",
    brand: provided.brand ?? match.brand ?? "",
    model: provided.model ?? match.model ?? "",
    serial_no: provided.serial_no ?? match.serial_no ?? "",
    barcode: provided.barcode ?? match.barcode ?? "",
    status: provided.status || match.status,
  });
  if (!merged.success) return { row: row.row, action: "error", id: match.id, errors: schemaErrors(merged.error.issues), note: null };

  const changed = itemChanged(match, provided);
  return {
    row: row.row,
    action: changed ? "update" : "unchanged",
    id: match.id,
    errors: [],
    note: changed ? null : "Every supplied value already matches this item",
  };
}

function itemChanged(match: ExistingItem, provided: Partial<Record<ItemColumn, string>>) {
  if (provided.name !== undefined && provided.name !== match.name) return true;
  if (provided.description !== undefined && !sameText(match.description, provided.description)) return true;
  if (provided.brand !== undefined && !sameText(match.brand, provided.brand)) return true;
  if (provided.model !== undefined && !sameText(match.model, provided.model)) return true;
  if (provided.serial_no !== undefined && !sameText(match.serial_no, provided.serial_no)) return true;
  if (provided.barcode !== undefined && !sameText(match.barcode, provided.barcode)) return true;
  if (provided.status !== undefined && provided.status !== match.status) return true;
  return false;
}

function textFields(row: ParsedRow, columns: readonly string[], canonicalize: (column: string, value: string) => string) {
  const fields: Record<string, string | null> = {};
  for (const column of columns) {
    const read = readText(row.cells[column]);
    if (!("value" in read)) continue;
    const value = canonicalize(column, read.value);
    fields[column] = value ? value : null;
  }
  return fields;
}

export function commitPayload(kind: ImportKind, parsed: ParsedRow[], preview: ImportPreview): CommitBatch {
  const rows: CommitRow[] = [];
  preview.rows.forEach((previewRow, index) => {
    if (previewRow.action !== "create" && previewRow.action !== "update") return;
    const source = parsed[index];
    if (kind === "customer") {
      const fields = textFields(source, CUSTOMER_TEXT, (column, value) =>
        column === "payment_term" ? paymentTerm(value) : column === "status" ? statusValue(value) : value,
      );
      if (previewRow.action === "create" && !fields.status) fields.status = "active";
      if (fields.payment_term && fields.payment_term !== "CUSTOM") fields.payment_term_custom = null;
      const contacts = readContacts(source);
      rows.push({
        row: previewRow.row,
        action: previewRow.action,
        id: previewRow.action === "update" ? previewRow.id : null,
        fields,
        ...(contacts === undefined ? {} : { contacts }),
      });
      return;
    }
    const fields = textFields(source, ITEM_TEXT, (column, value) => (column === "status" ? statusValue(value) : value));
    if (previewRow.action === "create" && !fields.status) fields.status = "active";
    rows.push({
      row: previewRow.row,
      action: previewRow.action,
      id: previewRow.action === "update" ? previewRow.id : null,
      fields,
    });
  });
  return {
    unchanged: preview.rows.filter((row) => row.action === "unchanged").length,
    rows,
  };
}

function readContacts(row: ParsedRow) {
  const cell = row.cells.contact_numbers;
  if (!cell || cell.state === "blank") return undefined;
  if (cell.state === "clear") return [];
  if (cell.state === "text") return splitContacts(cell.value);
  return undefined;
}

export const importColumns = { customer: CUSTOMER_COLUMNS, item: ITEM_COLUMNS };
