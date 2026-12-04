import type { z } from "zod";
import { customerSchema, itemSchema } from "@/lib/validation/schemas";

export type CustomerInput = z.infer<typeof customerSchema>;
export type ItemInput = z.infer<typeof itemSchema>;

export function emptyToNull(value: string | undefined | null) {
  const trimmed = value?.trim() ?? "";
  return trimmed ? trimmed : null;
}

export function contactList(data: { contact_numbers?: string[]; contact_number?: string }) {
  const listed = (data.contact_numbers ?? []).map((value) => value.trim()).filter(Boolean);
  if (listed.length > 0) return listed;
  const single = data.contact_number?.trim();
  return single ? [single] : [];
}

export function customerRecord(data: CustomerInput, numbers: string[]) {
  const paymentTerm = data.payment_term || null;
  return {
    name: data.name,
    billing_address: emptyToNull(data.billing_address),
    delivery_address: emptyToNull(data.delivery_address),
    tin_number: emptyToNull(data.tin_number),
    contact_person: emptyToNull(data.contact_person),
    contact_number: numbers[0] ?? null,
    payment_term: paymentTerm,
    payment_term_custom: paymentTerm === "CUSTOM" ? emptyToNull(data.payment_term_custom) : null,
    status: data.status,
  };
}

export function itemRecord(data: ItemInput) {
  return {
    name: data.name,
    description: emptyToNull(data.description),
    brand: emptyToNull(data.brand),
    model: emptyToNull(data.model),
    serial_no: emptyToNull(data.serial_no),
    barcode: emptyToNull(data.barcode),
    status: data.status,
  };
}
