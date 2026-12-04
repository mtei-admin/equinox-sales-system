"use server";

import { revalidatePath } from "next/cache";
import { AuthError, assertPermission } from "@/lib/auth/guards";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { contactList, customerRecord, itemRecord } from "@/lib/master-data/records";
import { customerSchema, itemSchema } from "@/lib/validation/schemas";

export type MasterDataResult = { ok: true } | { ok: false; error: string };

function denied(err: unknown): MasterDataResult {
  if (err instanceof AuthError) return { ok: false, error: err.message };
  throw err;
}

function missingCustomerColumn(message: string) {
  return /schema cache|column .* does not exist/i.test(message);
}

function legacyCustomerFields<T extends Record<string, unknown>>(fields: T) {
  const copy = { ...fields };
  delete copy.delivery_address;
  delete copy.payment_term;
  delete copy.payment_term_custom;
  return copy;
}

async function replaceContactNumbers(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  customerId: string,
  numbers: string[],
) {
  const { error: deleteError } = await supabase.from("customer_contact_numbers").delete().eq("customer_id", customerId);
  if (deleteError) return deleteError.message;
  if (numbers.length === 0) return null;
  const { error } = await supabase.from("customer_contact_numbers").insert(
    numbers.map((contact_number, sort_order) => ({ customer_id: customerId, contact_number, sort_order })),
  );
  return error?.message ?? null;
}

export async function createCustomer(formData: FormData): Promise<MasterDataResult> {
  let profile;
  try {
    profile = await assertPermission("customers.write");
  } catch (err) {
    return denied(err);
  }
  const parsed = customerSchema.safeParse({
    name: formData.get("name"),
    billing_address: formData.get("billing_address") || "",
    delivery_address: formData.get("delivery_address") || "",
    tin_number: formData.get("tin_number") || "",
    contact_person: formData.get("contact_person") || "",
    contact_number: formData.get("contact_number") || "",
    contact_numbers: formData.getAll("contact_numbers").map(String),
    payment_term: formData.get("payment_term") || "",
    payment_term_custom: formData.get("payment_term_custom") || "",
    status: formData.get("status") || "active",
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid customer" };
  }

  const numbers = contactList(parsed.data);
  const supabase = await createServerSupabaseClient();
  const fields = {
    ...customerRecord(parsed.data, numbers),
    created_by: profile.id,
    updated_by: profile.id,
  };
  let createdResult = await supabase.from("customers").insert(fields).select("id").single();
  if (createdResult.error && missingCustomerColumn(createdResult.error.message)) {
    createdResult = await supabase.from("customers").insert(legacyCustomerFields(fields)).select("id").single();
  }
  const { data: created, error } = createdResult;
  if (error) return { ok: false, error: error.message };
  const contactError = await replaceContactNumbers(supabase, created.id, numbers);
  if (contactError) return { ok: false, error: contactError };

  revalidatePath("/customers");
  return { ok: true };
}

export async function updateCustomer(formData: FormData): Promise<MasterDataResult> {
  let profile;
  try {
    profile = await assertPermission("customers.write");
  } catch (err) {
    return denied(err);
  }
  const id = String(formData.get("id") || "");
  const parsed = customerSchema.safeParse({
    name: formData.get("name"),
    billing_address: formData.get("billing_address") || "",
    delivery_address: formData.get("delivery_address") || "",
    tin_number: formData.get("tin_number") || "",
    contact_person: formData.get("contact_person") || "",
    contact_number: formData.get("contact_number") || "",
    contact_numbers: formData.getAll("contact_numbers").map(String),
    payment_term: formData.get("payment_term") || "",
    payment_term_custom: formData.get("payment_term_custom") || "",
    status: formData.get("status") || "active",
  });
  if (!id) return { ok: false, error: "Customer is required" };
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid customer" };
  }

  const numbers = contactList(parsed.data);
  const supabase = await createServerSupabaseClient();
  const fields = {
    ...customerRecord(parsed.data, numbers),
    updated_by: profile.id,
  };
  let updated = await supabase.from("customers").update(fields).eq("id", id).select("id").maybeSingle();
  if (updated.error && missingCustomerColumn(updated.error.message)) {
    updated = await supabase.from("customers").update(legacyCustomerFields(fields)).eq("id", id).select("id").maybeSingle();
  }
  const { data, error } = updated;
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Customer not found" };
  const contactError = await replaceContactNumbers(supabase, id, numbers);
  if (contactError) return { ok: false, error: contactError };

  revalidatePath("/customers");
  revalidatePath(`/customers/${id}`);
  return { ok: true };
}

export async function createItem(formData: FormData): Promise<MasterDataResult> {
  let profile;
  try {
    profile = await assertPermission("items.write");
  } catch (err) {
    return denied(err);
  }
  const parsed = itemSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description") || "",
    brand: formData.get("brand") || "",
    model: formData.get("model") || "",
    serial_no: formData.get("serial_no") || "",
    barcode: formData.get("barcode") || "",
    status: formData.get("status") || "active",
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid item" };
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.from("items").insert({
    ...itemRecord(parsed.data),
    created_by: profile.id,
    updated_by: profile.id,
  });
  if (error) return { ok: false, error: error.message };

  revalidatePath("/items");
  return { ok: true };
}

export async function updateItem(formData: FormData): Promise<MasterDataResult> {
  let profile;
  try {
    profile = await assertPermission("items.write");
  } catch (err) {
    return denied(err);
  }
  const id = String(formData.get("id") || "");
  const parsed = itemSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description") || "",
    brand: formData.get("brand") || "",
    model: formData.get("model") || "",
    serial_no: formData.get("serial_no") || "",
    barcode: formData.get("barcode") || "",
    status: formData.get("status") || "active",
  });
  if (!id) return { ok: false, error: "Item is required" };
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid item" };
  }

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("items")
    .update({
      ...itemRecord(parsed.data),
      updated_by: profile.id,
    })
    .eq("id", id)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Item not found" };

  revalidatePath("/items");
  revalidatePath(`/items/${id}`);
  return { ok: true };
}
