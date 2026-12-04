export const IMPORT_CLEAR = "CLEAR";

export const CUSTOMER_COLUMNS = [
  "id",
  "name",
  "billing_address",
  "delivery_address",
  "tin_number",
  "contact_person",
  "contact_numbers",
  "payment_term",
  "payment_term_custom",
  "status",
] as const;

export const ITEM_COLUMNS = ["id", "name", "description", "brand", "model", "serial_no", "barcode", "status"] as const;

export const FORBIDDEN_IMPORT_COLUMNS = [
  "quantity",
  "on_hand",
  "warehouse",
  "warehouse_id",
  "stock",
  "available",
  "committed",
  "incoming",
  "serials",
] as const;

export const CUSTOMER_INSTRUCTIONS = [
  "Equinox customer import. Do not rename the column headings on the Customers sheet.",
  "id is the customer identifier. Leave it blank to create a customer. Paste the existing id to update that customer.",
  "name is required for a new customer.",
  "A blank cell leaves that field unchanged on an update. Type CLEAR to remove an optional value.",
  "name and status cannot be cleared. A blank status on a new row means active.",
  "contact_numbers holds one or more phone numbers separated by semicolons, for example 09171234567; 0281234567.",
  "Keep id, tin_number, and contact_numbers as text so leading zeros are preserved.",
  "payment_term is COD, 15 DAYS, 30 DAYS, 45 DAYS, 60 DAYS, or CUSTOM.",
  "When payment_term is CUSTOM, payment_term_custom is required.",
  "The default import is Create only. Choose Create and Update before matched rows are saved.",
  "Duplicate ids in this workbook are rejected. Saving runs again at confirmation and the whole file is saved together, or not at all.",
];

export const ITEM_INSTRUCTIONS = [
  "Equinox item import. Do not rename the column headings on the Items sheet.",
  "id is the item identifier. Leave it blank to create an item. Paste the existing id to update that item.",
  "name is required for a new item.",
  "A blank cell leaves that field unchanged on an update. Type CLEAR to remove an optional value.",
  "name and status cannot be cleared. A blank status on a new row means active.",
  "serial_no and barcode are the catalog values from the item form. Keep them as text so leading zeros are preserved.",
  "This workbook cannot change stock quantities, inventory-unit serials, or warehouse balances. Do not add those columns.",
  "The default import is Create only. Choose Create and Update before matched rows are saved.",
  "Duplicate ids in this workbook are rejected. Saving runs again at confirmation and the whole file is saved together, or not at all.",
];

export type CustomerColumn = (typeof CUSTOMER_COLUMNS)[number];
export type ItemColumn = (typeof ITEM_COLUMNS)[number];
